"""Package calibrated panoramas as budgeted WebGL textures."""

import argparse
import json
import math
from pathlib import Path

import numpy as np

from .depth_io import cv2, read_depth, write_bytes, write_report
from .scale_fit import read_mask

MAX_BYTES = 2_000_000
SKY_CODE = 65_535
HIGHEST_DEPTH = SKY_CODE - 1


def encode_depth(depth, sky, max_m):
    valid = np.isfinite(depth) & (depth > 0) & ~sky
    codes = np.zeros(depth.shape, dtype=np.uint16)
    unit = max_m / HIGHEST_DEPTH
    codes[valid] = np.clip(np.rint(depth[valid] / unit), 1, HIGHEST_DEPTH).astype(np.uint16)
    codes[sky] = SKY_CODE
    return codes


def encode(extension, array, parameters):
    success, data = cv2.imencode(extension, array, parameters)
    if not success:
        raise ValueError(f"could not encode {extension} texture")
    return data.tobytes()


def fit_color(image, remaining):
    width = min(image.shape[1], 4096)
    width -= width % 2
    minimum = min(512, width)
    while width >= minimum and width >= 2:
        texture = cv2.resize(image, (width, width // 2), interpolation=cv2.INTER_AREA)
        image_bytes = encode(".jpg", texture, [cv2.IMWRITE_JPEG_QUALITY, 80, cv2.IMWRITE_JPEG_OPTIMIZE, 1])
        if len(image_bytes) <= remaining:
            return image_bytes
        next_width = int(width * 0.75) // 2 * 2
        width = max(512, next_width) if width > 512 else next_width
    raise ValueError("panorama will not fit in the byte budget")


def export_bundle(graph_path, output, *, max_m=120.0, budget=MAX_BYTES):
    if graph_path.parent.resolve() == output.resolve():
        raise ValueError("use a separate output directory for the compressed web bundle")
    if not 0 < max_m < math.inf or not 0 < budget <= MAX_BYTES:
        raise ValueError(f"require positive maximum depth and budget at most {MAX_BYTES} bytes")
    graph = json.loads(graph_path.read_text(encoding="utf-8"))
    root = graph_path.parent
    for node in graph["nodes"]:
        source = root / node["image_path"]
        image = cv2.imdecode(np.fromfile(source, dtype=np.uint8), cv2.IMREAD_COLOR | cv2.IMREAD_IGNORE_ORIENTATION)
        if image is None or abs(image.shape[1] - 2 * image.shape[0]) > 2 or image.shape[0] < 1:
            raise ValueError(f"expected a 2:1 image at {source}")
        depth = read_depth(source.with_name("depth.exr"))
        if depth.shape[1] != depth.shape[0] * 2:
            raise ValueError(f"expected 2:1 ERP depth at {source.parent}")
        mask_file = source.with_name("sky.png")
        sky = read_mask(mask_file, depth.shape) > 0 if mask_file.is_file() else depth >= max_m
        codes = encode_depth(depth, sky, max_m)
        width = min(depth.shape[1], 1024)
        size = (width, width // 2)
        codes = cv2.resize(codes, size, interpolation=cv2.INTER_NEAREST)
        compressed_depth = encode(".png", codes, [cv2.IMWRITE_PNG_COMPRESSION, 7])
        folder = Path(node["image_path"]).parent
        node["depth_path"] = (folder / "depth.png").as_posix()
        node["depth_size"] = size
        node["depth_unit_m"] = max_m / HIGHEST_DEPTH
        pose = (json.dumps(node, ensure_ascii=False, allow_nan=False) + "\n").encode("utf-8")
        used = len(compressed_depth) + len(pose)
        if used >= budget:
            raise ValueError(f"depth and pose for {node['id']} exceed the byte budget")
        color = fit_color(image, budget - used)
        node["package_bytes"] = used + len(color)
        write_bytes(output / node["image_path"], color)
        write_bytes(output / node["depth_path"], compressed_depth)
        write_bytes(output / folder / "pose.json", pose)
    graph["depth_codes"] = {"invalid": 0, "sky": SKY_CODE, "max_geometry": HIGHEST_DEPTH}
    write_report(output / "graph.json", graph)
    return graph


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--graph", type=Path, default=Path("data/mapillary/graph.json"))
    parser.add_argument("--output", type=Path, default=Path("data/web"))
    parser.add_argument("--max-depth", type=float, default=120.0)
    args = parser.parse_args()
    try:
        graph = export_bundle(args.graph, args.output, max_m=args.max_depth)
    except (ValueError, KeyError, OSError) as error:
        parser.exit(1, f"{parser.prog}: {error}\n")
    count = len(graph["nodes"])
    largest = max((node["package_bytes"] for node in graph["nodes"]), default=0)
    print(f"Exported {count} panoramas to {args.output}; largest package {largest:,} bytes")


if __name__ == "__main__":
    main()
