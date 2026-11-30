"""Run DA360 or DAP offline and save float32 ERP radial depth."""

import argparse
import json
import os
import sys
import time
from pathlib import Path

import numpy as np

from .depth_io import cv2, write_depth, write_image, write_report

IMAGE_MEAN = np.array((0.485, 0.456, 0.406), dtype=np.float32)
IMAGE_STD = np.array((0.229, 0.224, 0.225), dtype=np.float32)


def load_model(kind, repository, checkpoint, device):
    import torch

    if not (repository / "networks" / "__init__.py").is_file():
        raise ValueError(f"expected the official {kind} checkout: {repository}")
    weights = torch.load(checkpoint, map_location="cpu", weights_only=True)
    previous_dir = Path.cwd()
    sys.path.insert(0, str(repository))
    os.chdir(repository)
    try:
        if kind == "da360":
            from checkpoint import state_dict_from_checkpoint
            from networks import DA360

            if weights.get("net", "DA360") != "DA360":
                raise ValueError("expected a DA360 checkpoint")
            height, width = int(weights.get("height", 518)), int(weights.get("width", 1036))
            model = DA360(height, width, dinov2_encoder=weights.get("dinov2_encoder", "vits"))
            state = state_dict_from_checkpoint(weights, model.state_dict())
        else:
            from networks.models import make

            model = make({"name": "dap", "args": {
                "midas_model_type": "vitl", "fine_tune_type": "hypersim",
                "min_depth": 0.01, "max_depth": 1.0, "train_decoder": True,
            }})
            height, width = 512, 1024
            state = {key.removeprefix("module."): value for key, value in weights.items() if key != "epoch"}
        model.load_state_dict(state)
    finally:
        os.chdir(previous_dir)
        sys.path.pop(0)
    return model.to(device).eval(), (width, height)


def read_rgb(path, size, normalize):
    flags = cv2.IMREAD_COLOR | cv2.IMREAD_IGNORE_ORIENTATION
    image = cv2.imdecode(np.fromfile(path, dtype=np.uint8), flags)
    if image is None:
        raise ValueError(f"could not read panorama: {path}")
    height, width = image.shape[:2]
    if abs(width - 2 * height) > 2:
        raise ValueError(f"expected a 2:1 equirectangular panorama: {path}")
    image = cv2.resize(image, size, interpolation=cv2.INTER_LINEAR)
    rgb = image[:, :, ::-1].astype(np.float32) / 255
    if normalize:
        rgb = (rgb - IMAGE_MEAN) / IMAGE_STD
    return np.ascontiguousarray(rgb.transpose(2, 0, 1))


def decode_output(kind, outputs):
    if kind == "da360":
        disparity = outputs["pred_disp"].detach().cpu().numpy().squeeze().astype(np.float32)
        depth = np.full_like(disparity, np.nan)
        np.divide(1, disparity, out=depth, where=disparity > 0)
        return depth, None
    depth = outputs["pred_depth"].detach().cpu().numpy().squeeze().astype(np.float32)
    sky = outputs["pred_mask"].detach().cpu().numpy().squeeze() >= 0.5
    return depth, sky


def preview_image(depth, sky):
    visible = np.isfinite(depth) & (depth > 0)
    if sky is not None:
        visible &= ~sky
    gray = np.full(depth.shape, 255, dtype=np.uint8)
    if visible.any():
        near, far = np.percentile(depth[visible], (2, 98))
        if far > near:
            levels = np.clip((depth[visible] - near) / (far - near), 0, 1)
            gray[visible] = (levels * 254).astype(np.uint8)
        else:
            gray[visible] = 128
    return cv2.applyColorMap(gray, cv2.COLORMAP_TURBO)


def run_batch(kind, repository, checkpoint, items, report_path, size, device, previews):
    import torch

    device = torch.device(device)
    cuda = device.type == "cuda"
    if cuda and not torch.cuda.is_available():
        raise ValueError("CUDA is unavailable in this PyTorch installation. Use --device cpu or a CUDA build.")
    model, input_size = load_model(kind, repository, checkpoint, device)
    samples = []
    with torch.inference_mode():
        for image_id, source, folder in items:
            tensor = torch.from_numpy(read_rgb(source, input_size, normalize=kind == "da360")).unsqueeze(0).to(device)
            if not samples:
                model(tensor)
            if cuda:
                torch.cuda.synchronize(device)
                torch.cuda.reset_peak_memory_stats(device)
            started = time.perf_counter()
            outputs = model(tensor)
            if cuda:
                torch.cuda.synchronize(device)
            elapsed = (time.perf_counter() - started) * 1000
            sample = {"id": image_id, "forward_ms": elapsed}
            if cuda:
                sample["peak_allocated_mib"] = torch.cuda.max_memory_allocated(device) / (1024 ** 2)
                sample["peak_reserved_mib"] = torch.cuda.max_memory_reserved(device) / (1024 ** 2)
            depth, sky = decode_output(kind, outputs)
            del outputs
            if depth.ndim != 2 or not np.any(np.isfinite(depth) & (depth > 0)):
                raise ValueError(f"model returned no positive finite depth for {image_id}")
            depth = cv2.resize(depth, size, interpolation=cv2.INTER_LINEAR)
            if sky is not None:
                sky = cv2.resize(sky.astype(np.uint8), size, interpolation=cv2.INTER_NEAREST).astype(bool)
            write_depth(folder / "predicted.exr", depth)
            mask_path = folder / "predicted_sky.png"
            if sky is None:
                mask_path.unlink(missing_ok=True)
            else:
                write_image(mask_path, sky.astype(np.uint8) * 255)
            if previews:
                write_image(folder / "preview.png", preview_image(depth, sky))
            samples.append(sample)
            print(f"{image_id}: {elapsed:.1f} ms", flush=True)

    report = {
        "model": kind,
        "checkpoint": checkpoint.name,
        "device": str(device),
        "gpu": torch.cuda.get_device_name(device) if cuda else None,
        "torch": torch.__version__,
        "cuda": torch.version.cuda,
        "model_input": input_size,
        "erp_output": size,
        "samples": samples,
    }
    write_report(report_path, report)


def batch_items(graph_path, images, output):
    if images:
        if output is None:
            raise ValueError("--output is required when --images is used")
        if len({path.stem.lower() for path in images}) != len(images):
            raise ValueError("input images need distinct filenames")
        return [(path.stem, path, output / path.stem) for path in images], output / "inference.json"

    graph = json.loads(graph_path.read_text(encoding="utf-8"))
    root = graph_path.parent
    items = []
    for node in graph["nodes"]:
        location = root / node["image_path"]
        folder = location.parent if output is None else output / node["id"]
        items.append((node["id"], location, folder))
    if not items:
        raise ValueError("the graph has no panoramas")
    return items, (output if output is not None else root) / "inference.json"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", choices=("da360", "dap"), default="da360")
    parser.add_argument("--repo", type=Path, required=True, help="local checkout of the official model repository")
    parser.add_argument("--checkpoint", type=Path, required=True)
    inputs = parser.add_mutually_exclusive_group()
    inputs.add_argument("--graph", type=Path, default=Path("data/mapillary/graph.json"))
    inputs.add_argument("--images", type=Path, nargs="+")
    parser.add_argument("--output", type=Path)
    parser.add_argument("--width", type=int, default=2048)
    parser.add_argument("--device", default="cuda")
    parser.add_argument("--previews", action="store_true")
    args = parser.parse_args()
    if args.width < 4 or args.width % 2:
        parser.error("--width must be even and at least four")
    try:
        items, report = batch_items(args.graph, args.images, args.output)
        run_batch(args.model, args.repo.resolve(), args.checkpoint.resolve(), items, report,
                  (args.width, args.width // 2), args.device, args.previews)
    except (ImportError, KeyError, OSError, RuntimeError, ValueError) as error:
        parser.exit(1, f"{parser.prog}: {error}\n")


if __name__ == "__main__":
    main()
