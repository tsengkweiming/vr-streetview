"""Align monocular ERP radial depth with Mapillary SfM points."""

import argparse
import heapq
import json
import math
from pathlib import Path

import numpy as np

from scripts.fetch_mapillary import decode_cluster

from .build_graph import enu_axes, to_enu
from .depth_io import read_depth, write_depth, write_image, write_report


def project_points(points, rotation, position, shape, *, max_distance=math.inf):
    offsets = np.asarray(points, dtype=np.float64).reshape(-1, 3) - position
    offsets = offsets[np.all(np.isfinite(offsets), axis=1)]
    radii = np.linalg.norm(offsets, axis=1)
    keep = (radii >= 0.25) & (radii < max_distance)
    offsets, radii = offsets[keep], radii[keep]
    rotation = np.asarray(rotation, dtype=np.float64)
    angle = np.linalg.norm(rotation)
    if angle:
        axis = rotation / angle
        offsets = (offsets * math.cos(angle) + np.cross(axis, offsets) * math.sin(angle)
                   + (offsets @ axis)[:, None] * axis * (1 - math.cos(angle)))
    x, y, z = offsets.T
    height, width = shape
    yaw = np.arctan2(x, z)
    pitch = np.arctan2(y, np.hypot(x, z))
    columns = np.floor((yaw / math.tau + 0.5) * width).astype(np.intp) % width
    rows = np.clip(np.floor((pitch / math.pi + 0.5) * height).astype(np.intp), 0, height - 1)
    order = np.argsort(radii, kind="stable")
    _, nearest = np.unique(rows[order] * width + columns[order], return_index=True)
    selected = order[nearest]
    return rows[selected], columns[selected], radii[selected]


def fit_scale(predicted, measured, *, min_inliers=12, seed=0):
    predicted = np.asarray(predicted, dtype=np.float64).ravel()
    measured = np.asarray(measured, dtype=np.float64).ravel()
    if predicted.shape != measured.shape or min_inliers < 2:
        raise ValueError("invalid scale fit samples")
    valid = np.isfinite(predicted) & np.isfinite(measured) & (predicted > 0) & (measured > 0)
    predicted, measured = predicted[valid], measured[valid]
    count = len(predicted)
    minimum = max(min_inliers, math.ceil(count * 0.35))
    if count < minimum:
        raise ValueError(f"need {minimum} valid scale fit samples, found {count}")

    tolerance = np.maximum(0.5, measured * 0.05)
    rng = np.random.default_rng(seed)
    best_mask = None
    best_score = (0, -math.inf)
    for _ in range(512):
        first, second = rng.choice(count, size=2, replace=False)
        delta = predicted[second] - predicted[first]
        if abs(delta) <= 1e-8 * max(predicted[first], predicted[second]):
            continue
        scale = (measured[second] - measured[first]) / delta
        if scale <= 0:
            continue
        shift = measured[first] - scale * predicted[first]
        residuals = abs(scale * predicted + shift - measured)
        inliers = residuals <= tolerance
        score = (int(inliers.sum()), -float(np.sum(residuals[inliers] / tolerance[inliers])))
        if score > best_score:
            best_mask, best_score = inliers, score

    if best_score[0] < minimum:
        raise ValueError(f"RANSAC found {best_score[0]} inliers, need {minimum}")

    design = np.column_stack((predicted, np.ones(count)))
    for _ in range(3):
        (scale, shift), _, rank, _ = np.linalg.lstsq(design[best_mask], measured[best_mask], rcond=None)
        if rank < 2 or scale <= 0:
            raise ValueError("scale fit is singular or its scale is nonpositive")
        residuals = scale * predicted + shift - measured
        inliers = abs(residuals) <= tolerance
        if int(inliers.sum()) < minimum:
            raise ValueError("scale refinement lost too many inliers")
        if np.array_equal(best_mask, inliers):
            break
        best_mask = inliers

    errors = residuals[inliers]
    return {
        "scale": float(scale),
        "shift": float(shift),
        "samples": count,
        "inliers": int(inliers.sum()),
        "rmse_m": float(np.sqrt(np.mean(errors ** 2))),
        "median_abs_error_m": float(np.median(abs(errors))),
        "low_confidence": False,
    }


def nearest_fits(start, neighbors, fits):
    queue = [(0.0, start)]
    visited = set()
    nearest = []
    while queue and len(nearest) < 2:
        distance, image_id = heapq.heappop(queue)
        if image_id in visited:
            continue
        visited.add(image_id)
        if image_id in fits:
            nearest.append((distance, image_id))
        for neighbor, length in neighbors[image_id]:
            if neighbor not in visited:
                heapq.heappush(queue, (distance + length, neighbor))
    return nearest


def interpolate_fits(graph, fits):
    neighbors = {node["id"]: [] for node in graph["nodes"]}
    for edge in graph["edges"]:
        first, second = edge["from"], edge["to"]
        neighbors[first].append((second, edge["distance_m"]))
        neighbors[second].append((first, edge["distance_m"]))
    fitted = {image_id: fit for image_id, fit in fits.items() if not fit.get("low_confidence")}
    output = fitted.copy()
    for image_id in neighbors:
        if image_id in fitted:
            continue
        nearest = nearest_fits(image_id, neighbors, fitted)
        if not nearest:
            continue
        weights = [1 / max(distance, 1e-6) for distance, _ in nearest]
        output[image_id] = {
            name: sum(fitted[source][name] * weight for (_, source), weight in zip(nearest, weights)) / sum(weights)
            for name in ("scale", "shift")
        }
        output[image_id].update({"low_confidence": True, "source_ids": [source for _, source in nearest]})
    return output


def apply_scale(depth, fit, sky_distance, far_plane, model_sky=None):
    metric = depth * fit["scale"] + fit["shift"]
    sky = ~np.isfinite(metric) | (metric >= sky_distance)
    if model_sky is not None:
        if model_sky.shape != depth.shape:
            raise ValueError("model sky mask size must match the depth image")
        sky |= model_sky > 0
    return np.where(sky, far_plane, np.maximum(metric, 0.25)).astype(np.float32), sky.astype(np.uint8) * 255


def lla(location):
    return tuple(location[key] for key in ("longitude", "latitude", "altitude"))


def calibrate(graph_path, *, sky_distance=80, far_plane=120):
    if not (0.25 < sky_distance <= far_plane < math.inf):
        raise ValueError("require 0.25 m < sky distance <= far plane")
    graph = json.loads(graph_path.read_text(encoding="utf-8"))
    path = graph_path.parent
    cluster = decode_cluster((path / "clusters" / f"{graph['cluster_id']}.json").read_bytes())
    cloud_origin = lla(cluster["reference_lla"])
    points = np.array([point["coordinates"] for point in cluster["points"].values()], dtype=np.float64).reshape(-1, 3)
    cloud_axes = np.array(enu_axes(*cloud_origin[:2]))
    fits, failures = {}, {}
    for node in graph["nodes"]:
        image_id = node["id"]
        camera_lla = lla(node)
        camera_in_cloud = to_enu(camera_lla, cloud_origin)
        camera_axes = np.array(enu_axes(*camera_lla[:2]))
        camera_points = (points - camera_in_cloud) @ cloud_axes @ camera_axes.T
        folder = (path / node["image_path"]).parent
        predicted = read_depth(folder / "predicted.exr")
        rows, columns, measured = project_points(
            camera_points, node["rotation"], np.zeros(3), predicted.shape, max_distance=sky_distance,
        )
        mask_path = folder / "predicted_sky.png"
        if mask_path.is_file():
            model_sky = read_mask(mask_path, predicted.shape)
            keep = model_sky[rows, columns] == 0
            rows, columns, measured = rows[keep], columns[keep], measured[keep]
        try:
            fits[image_id] = fit_scale(predicted[rows, columns], measured)
        except ValueError as error:
            failures[image_id] = str(error)

    fits = interpolate_fits(graph, fits)
    write_report(path / "scale_fits.json", {"schema_version": 1, "fits": fits, "failures": failures})
    if missing := sorted({node["id"] for node in graph["nodes"]} - fits.keys()):
        raise ValueError(f"no reliable fit or connected fitted neighbor for {', '.join(missing)}")

    for node in graph["nodes"]:
        folder = (path / node["image_path"]).parent
        predicted = read_depth(folder / "predicted.exr")
        mask_path = folder / "predicted_sky.png"
        model_sky = read_mask(mask_path, predicted.shape) if mask_path.is_file() else None
        metric, sky = apply_scale(predicted, fits[node["id"]], sky_distance, far_plane, model_sky)
        write_depth(folder / "depth.exr", metric)
        write_image(folder / "sky.png", sky)
    return fits


def read_mask(path, shape):
    import cv2

    mask = cv2.imdecode(np.fromfile(path, dtype=np.uint8), cv2.IMREAD_GRAYSCALE)
    if mask is None or mask.shape != shape:
        raise ValueError(f"expected a mask matching the depth dimensions: {path}")
    return mask


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--graph", type=Path, default=Path("data/mapillary/graph.json"))
    parser.add_argument("--sky-distance", type=float, default=80)
    parser.add_argument("--far-plane", type=float, default=120)
    args = parser.parse_args()
    try:
        fits = calibrate(args.graph, sky_distance=args.sky_distance, far_plane=args.far_plane)
    except (KeyError, OSError, ValueError) as error:
        parser.exit(1, f"{parser.prog}: {error}\n")
    print(f"Wrote calibrated depth for {len(fits)} panoramas")


if __name__ == "__main__":
    main()
