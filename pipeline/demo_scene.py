"""Generate three analytic panoramas for local rendering tests."""

import argparse
import json
import math
from pathlib import Path

import numpy as np

from .depth_io import cv2, write_depth, write_image

CAMERA_HEIGHT = 1.65
FAR_PLANE = 120.0
ROTATION = [math.pi / 2, 0, 0]


def ray_directions(width, rows=slice(None)):
    height = width // 2
    horizontal = ((np.arange(width) + 0.5) / width - 0.5) * math.tau
    vertical = ((np.arange(height)[rows] + 0.5) / height - 0.5) * math.pi
    yaw, pitch = np.meshgrid(horizontal, vertical)
    tangent = np.cos(pitch)
    return np.stack((tangent * np.sin(yaw), tangent * np.cos(yaw), -np.sin(pitch)), axis=-1)


def street_objects():
    facades = [(189, 135, 103), (183, 174, 156), (150, 162, 163), (205, 184, 145)]
    for side in (-1, 1):
        east = (6, 13) if side > 0 else (-13, -6)
        for index, north in enumerate(range(-18, 36, 9)):
            height = 6.5 + 1.4 * ((index + side) % 3)
            yield ((east[0], north, 0), (east[1], north + 8, height),
                   facades[(index - side) % len(facades)], True)
    for north in (-4, 2, 8, 14, 20):
        yield ((2.8, north, 0), (3.0, north + 0.22, 1.0), (36, 84, 87), False)
    yield ((-3.2, 9.5, 0), (-2.3, 10.6, 1.25), (196, 91, 47), False)


def trace_street(directions, camera):
    upward = directions[:, :, 2]
    depth = np.full(upward.shape, FAR_PLANE, dtype=np.float64)
    ground = np.divide(-camera[2], upward, out=depth.copy(), where=upward < 0)
    ground_visible = ground < depth
    depth[ground_visible] = ground[ground_visible]

    rgb = np.empty((*depth.shape, 3), dtype=np.float64)
    horizon = np.array((223, 234, 238), dtype=np.float64)
    zenith = np.array((83, 149, 204), dtype=np.float64)
    rgb[:] = horizon + (zenith - horizon) * np.sqrt(np.maximum(upward, 0))[..., None]

    pavement = camera + directions * depth[..., None]
    east, north = pavement[..., 0], pavement[..., 1]
    sidewalk = np.abs(east) >= 3.7
    dashed = (abs(east) < 0.055) & (north % 3.0 < 1.25)
    curb = np.abs(np.abs(east) - 3.7) < 0.085
    ground_rgb = np.where(sidewalk[..., None], (179, 172, 157), (91, 97, 100)).astype(np.float64)
    paving = (np.floor(east * 1.5) + np.floor(north * 1.5)) % 2
    ground_rgb += (np.where(sidewalk, paving * 7, paving * 3))[..., None]
    ground_rgb[dashed | curb] = (231, 222, 175)
    rgb[ground_visible] = ground_rgb[ground_visible]

    safe_directions = np.where(np.abs(directions) < 1e-10, 1e-10, directions)
    for low, high, color, windows in street_objects():
        near_axis = np.minimum((low - camera) / safe_directions, (high - camera) / safe_directions)
        far_axis = np.maximum((low - camera) / safe_directions, (high - camera) / safe_directions)
        near = np.max(near_axis, axis=2)
        far = np.min(far_axis, axis=2)
        visible = (near > 0) & (near < depth) & (near <= far)
        if not np.any(visible):
            continue
        depth[visible] = near[visible]
        face = np.argmax(near_axis[visible], axis=1)
        hit = camera + directions[visible] * near[visible, None]
        shade = np.take((0.93, 0.79, 1.0), face)[:, None]
        painted = np.asarray(color, dtype=np.float64) * shade
        if windows:
            horizontal = np.where(face == 0, hit[:, 1] - low[1], hit[:, 0] - low[0]) % 2.1
            floor = (hit[:, 2] - 0.6) % 2.2
            glass = (face != 2) & (horizontal > 0.47) & (horizontal < 1.59) & (floor > 0.17) & (floor < 1.37)
            trim = (face != 2) & (horizontal > 0.35) & (horizontal < 1.71) & (floor > 0.08) & (floor < 1.49)
            painted[trim] = np.asarray((226, 225, 210)) * shade[trim]
            painted[glass] = np.asarray((61, 100, 119)) * shade[glass]
        rgb[visible] = painted

    haze = np.clip((depth - 12) / 110, 0, 0.72)
    haze[depth == FAR_PLANE] = 0
    rgb = rgb * (1 - haze[..., None]) + horizon * haze[..., None]
    return np.asarray(rgb[..., ::-1], dtype=np.uint8), depth.astype(np.float32)


def render_panorama(width, camera):
    height = width // 2
    image = np.empty((height, width, 3), dtype=np.uint8)
    depth = np.empty((height, width), dtype=np.float32)
    for start in range(0, height, 128):
        rows = slice(start, start + 128)
        image[rows], depth[rows] = trace_street(ray_directions(width, rows), camera)
    return image, depth


def generate(output, width):
    nodes = []
    for index, north in enumerate((0, 7, 14)):
        image_id = f"sample-{index + 1}"
        folder = output / "panos" / image_id
        camera = np.array((0, north, CAMERA_HEIGHT))
        image, depth = render_panorama(width, camera)
        write_image(folder / "image.jpg", image, [cv2.IMWRITE_JPEG_QUALITY, 88])
        write_depth(folder / "depth.exr", depth)
        write_image(folder / "sky.png", (depth >= FAR_PLANE).astype(np.uint8) * 255)
        node = {
            "id": image_id, "latitude": 0, "longitude": 0, "altitude": CAMERA_HEIGHT,
            "enu": [0, north, 0], "rotation": ROTATION,
            "image_path": f"panos/{image_id}/image.jpg",
        }
        (folder / "pose.json").write_text(json.dumps(node, indent=2) + "\n", encoding="utf-8")
        nodes.append(node)

    edges = [{"from": first["id"], "to": second["id"], "distance_m": 7}
             for first, second in zip(nodes, nodes[1:])]
    graph = {
        "schema_version": 1, "cluster_id": "synthetic",
        "origin": {"latitude": 0, "longitude": 0, "altitude": CAMERA_HEIGHT},
        "rotation_convention": "mapillary_angle_axis_world_to_camera_radians",
        "start_id": nodes[0]["id"],
        "attribution": "Synthetic test scene",
        "nodes": nodes, "edges": edges,
    }
    (output / "graph.json").write_text(json.dumps(graph, indent=2) + "\n", encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=Path("data/synthetic"))
    parser.add_argument("--width", type=int, default=1024)
    args = parser.parse_args()
    if args.width < 16 or args.width % 2:
        parser.error("--width must be even and at least sixteen")
    generate(args.output, args.width)
    print(f"Wrote three synthetic panoramas to {args.output}")


if __name__ == "__main__":
    main()
