"""Build a navigation graph from downloaded Mapillary panoramas."""

import argparse
import json
import math
from collections import defaultdict
from itertools import combinations
from pathlib import Path

WGS84_RADIUS = 6378137.0
WGS84_ECCENTRICITY_SQUARED = 6.6943799901413165e-3


def ecef(longitude, latitude, altitude):
    longitude, latitude = map(math.radians, (longitude, latitude))
    prime_vertical = WGS84_RADIUS / math.sqrt(1 - WGS84_ECCENTRICITY_SQUARED * math.sin(latitude) ** 2)
    return (
        (prime_vertical + altitude) * math.cos(latitude) * math.cos(longitude),
        (prime_vertical + altitude) * math.cos(latitude) * math.sin(longitude),
        (prime_vertical * (1 - WGS84_ECCENTRICITY_SQUARED) + altitude) * math.sin(latitude),
    )


def enu_axes(longitude, latitude):
    longitude, latitude = map(math.radians, (longitude, latitude))
    sin_lon, cos_lon = math.sin(longitude), math.cos(longitude)
    sin_lat, cos_lat = math.sin(latitude), math.cos(latitude)
    return (
        (-sin_lon, cos_lon, 0),
        (-sin_lat * cos_lon, -sin_lat * sin_lon, cos_lat),
        (cos_lat * cos_lon, cos_lat * sin_lon, sin_lat),
    )


def to_enu(lla, origin):
    offset = [point - reference for point, reference in zip(ecef(*lla), ecef(*origin))]
    return [sum(component * value for component, value in zip(axis, offset)) for axis in enu_axes(*origin[:2])]


def finite_vector(values, size):
    return (isinstance(values, (list, tuple)) and len(values) == size
            and all(type(value) in (float, int) and math.isfinite(value) for value in values))


def camera_location(pose):
    geometry = pose.get("computed_geometry")
    if not isinstance(geometry, dict) or geometry.get("type") != "Point":
        return None
    coordinates = geometry.get("coordinates")
    altitude = pose.get("computed_altitude")
    if not finite_vector(coordinates, 2) or not finite_vector((altitude,), 1):
        return None
    longitude, latitude = coordinates
    if not (-180 <= longitude <= 180 and -90 <= latitude <= 90):
        return None
    return longitude, latitude, altitude


def components(ids, edges):
    neighbors = {image_id: [] for image_id in ids}
    for edge in edges:
        neighbors[edge["from"]].append(edge["to"])
        neighbors[edge["to"]].append(edge["from"])
    unseen = set(ids)
    while unseen:
        start = min(unseen)
        unseen.remove(start)
        stack = [start]
        component = []
        while stack:
            image_id = stack.pop()
            component.append(image_id)
            for neighbor in neighbors[image_id]:
                if neighbor in unseen:
                    unseen.remove(neighbor)
                    stack.append(neighbor)
        yield sorted(component)


def build_graph(manifest, *, min_nodes=10, min_distance=5.0, max_distance=15.0):
    if min_nodes < 2 or not (0 <= min_distance < max_distance < math.inf):
        raise ValueError("require at least two nodes and 0 <= minimum distance < maximum distance")
    if manifest.get("schema_version") != 1 or not isinstance(manifest.get("images"), list):
        raise ValueError("expected a version 1 Mapillary manifest")
    by_cluster = defaultdict(dict)
    seen_ids = set()
    for pose in manifest["images"]:
        if not isinstance(pose, dict) or not isinstance(pose.get("id"), str) or not pose["id"]:
            raise ValueError("invalid panorama in Mapillary manifest")
        image_id = pose["id"]
        if image_id in seen_ids:
            raise ValueError(f"duplicate panorama ID: {image_id}")
        seen_ids.add(image_id)
        location = camera_location(pose)
        cluster_id = pose.get("cluster_id")
        if (not isinstance(cluster_id, str) or not cluster_id or not pose.get("cluster_available")
                or location is None or not finite_vector(pose.get("computed_rotation"), 3)):
            continue
        by_cluster[cluster_id][image_id] = (pose, location)

    best = None
    best_count = 0
    for cluster_id, candidates in sorted(by_cluster.items()):
        origin = candidates[min(candidates)][1]
        positions = {image_id: to_enu(location, origin) for image_id, (_, location) in candidates.items()}
        edges = []
        for first, second in combinations(sorted(candidates), 2):
            distance = math.dist(positions[first], positions[second])
            if min_distance <= distance < max_distance:
                edges.append({"from": first, "to": second, "distance_m": distance})
        for component in components(candidates, edges):
            if len(component) > best_count:
                best = cluster_id, candidates, component, edges
                best_count = len(component)
    if best is None or best_count < min_nodes:
        raise ValueError(f"largest connected SfM group has {best_count} usable panorama(s), need {min_nodes}")

    cluster_id, candidates, selected, edges = best
    selected_ids = set(selected)
    origin = candidates[selected[0]][1]
    nodes = []
    for image_id in selected:
        pose, location = candidates[image_id]
        longitude, latitude, altitude = location
        nodes.append({
            "id": image_id,
            "longitude": longitude,
            "latitude": latitude,
            "altitude": altitude,
            "enu": to_enu(location, origin),
            "rotation": pose["computed_rotation"],
            "image_path": pose["image_path"],
            "creator": pose.get("creator"),
            "source_url": pose.get("source_url"),
        })
    return {
        "schema_version": 1,
        "cluster_id": cluster_id,
        "origin": dict(zip(("longitude", "latitude", "altitude"), origin)),
        "rotation_convention": "mapillary_angle_axis_world_to_camera_radians",
        "start_id": selected[0],
        "attribution": manifest.get("attribution"),
        "license_url": manifest.get("license_url"),
        "nodes": nodes,
        "edges": [edge for edge in edges if edge["from"] in selected_ids and edge["to"] in selected_ids],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path, default=Path("data/mapillary/manifest.json"))
    parser.add_argument("--min-nodes", type=int, default=10)
    args = parser.parse_args()
    destination = args.manifest.with_name("graph.json")
    try:
        manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
        if not isinstance(manifest, dict):
            raise ValueError("manifest must be a JSON object")
        graph = build_graph(manifest, min_nodes=args.min_nodes)
        temporary = destination.with_suffix(".json.tmp")
        temporary.write_text(json.dumps(graph, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8")
        temporary.replace(destination)
    except (KeyError, ValueError, OSError) as error:
        parser.exit(1, f"{parser.prog}: {error}\n")
    print(f"Wrote {len(graph['nodes'])} panoramas and {len(graph['edges'])} edges to {destination}")


if __name__ == "__main__":
    main()
