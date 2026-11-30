"""Download spherical Mapillary imagery, camera poses and sparse reconstructions."""

import argparse
import json
import math
import os
import re
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import zlib
from pathlib import Path

GRAPH_URL = "https://graph.mapillary.com"
PANORAMA_TYPES = {"spherical", "equirectangular"}
DETAIL_FIELDS = (
    "id,camera_type,thumb_original_url,computed_geometry,computed_altitude,"
    "computed_rotation,sfm_cluster,creator,captured_at,width,height"
)
ATTRIBUTION = "© Mapillary contributors, CC BY-SA 4.0"
LICENSE_URL = "https://creativecommons.org/licenses/by-sa/4.0/"


def parse_bbox(values):
    try:
        west, south, east, north = map(float, values)
    except (TypeError, ValueError) as error:
        raise ValueError("bbox requires four numbers: WEST SOUTH EAST NORTH") from error
    if not (-180 <= west < east <= 180 and -90 <= south < north <= 90):
        raise ValueError("bbox requires -180 <= WEST < EAST <= 180 and -90 <= SOUTH < NORTH <= 90")
    return west, south, east, north


def request_bytes(url, token=None):
    if urllib.parse.urlsplit(url).scheme != "https":
        raise ValueError("Mapillary URLs must use HTTPS")
    request = urllib.request.Request(url, headers={"User-Agent": "vr-streetview/1"})
    if token:
        request.add_unredirected_header("Authorization", f"OAuth {token}")
    try:
        with urllib.request.urlopen(request, timeout=45) as response:
            return response.read()
    except urllib.error.HTTPError as error:
        raise ValueError(f"Mapillary request failed with HTTP {error.code}") from None
    except (OSError, urllib.error.URLError) as error:
        raise ValueError(f"Mapillary request failed ({type(error).__name__})") from None


def decode_object(data, description):
    try:
        value = json.loads(data)
    except (ValueError, UnicodeError) as error:
        raise ValueError(f"{description} is not valid JSON") from error
    if not isinstance(value, dict):
        raise ValueError(f"{description} must be a JSON object")
    return value


def graph_page_url(url):
    if not isinstance(url, str):
        raise ValueError("invalid Mapillary pagination URL")
    parts = urllib.parse.urlsplit(urllib.parse.urljoin(f"{GRAPH_URL}/", url))
    if (parts.scheme, parts.netloc, parts.path) != ("https", "graph.mapillary.com", "/images"):
        raise ValueError("Mapillary pagination left the Graph images endpoint")
    query = urllib.parse.urlencode([
        (key, value) for key, value in urllib.parse.parse_qsl(parts.query, keep_blank_values=True)
        if key.lower() != "access_token"
    ])
    return urllib.parse.urlunsplit((parts.scheme, parts.netloc, parts.path, query, ""))


def entity_id(value):
    if type(value) is int:
        value = str(value)
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", value):
        raise ValueError("invalid Mapillary entity ID")
    if re.fullmatch(r"(?i:CON|PRN|NUL|AUX|COM[1-9]|LPT[1-9])", value):
        raise ValueError("invalid Mapillary entity ID")
    return value


def panorama_ids(bbox, token, request):
    query = urllib.parse.urlencode({
        "bbox": ",".join(map(str, bbox)),
        "fields": "id,camera_type",
        "is_pano": "true",
        "limit": 500,
    })
    url = graph_page_url(f"{GRAPH_URL}/images?{query}")
    seen_pages = set()
    ids = set()
    while url:
        if url in seen_pages:
            raise ValueError("Mapillary returned a repeated pagination URL")
        seen_pages.add(url)
        page = decode_object(request(url, token), "Mapillary images page")
        rows = page.get("data")
        if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
            raise ValueError("invalid data in Mapillary images page")
        for row in rows:
            if row.get("camera_type") in PANORAMA_TYPES:
                ids.add(entity_id(row.get("id")))
        paging = page.get("paging") or {}
        if not isinstance(paging, dict):
            raise ValueError("invalid paging in Mapillary images page")
        url = graph_page_url(paging["next"]) if paging.get("next") else None
    return sorted(ids)


def save_bytes(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stream:
        temporary = Path(stream.name)
        try:
            stream.write(data)
            stream.close()
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


def save_json(path, payload):
    data = json.dumps(payload, ensure_ascii=False, indent=2, allow_nan=False)
    save_bytes(path, f"{data}\n".encode("utf-8"))


def number(value):
    return type(value) in (int, float) and math.isfinite(value)


def valid_vector(value, length):
    return isinstance(value, (list, tuple)) and len(value) == length and all(map(number, value))


def decode_cluster(data):
    try:
        cluster = json.loads(data)
    except (ValueError, UnicodeError) as error:
        raise ValueError("SfM cluster is not valid JSON") from error
    if isinstance(cluster, list) and cluster:
        cluster = cluster[0]
    if not isinstance(cluster, dict):
        raise ValueError("SfM cluster contains no reconstruction object")
    return cluster


def cluster_as_ply(data):
    cluster = decode_cluster(data)
    reference = cluster.get("reference_lla")
    if not isinstance(reference, dict):
        raise ValueError("SfM cluster has no reference_lla")
    parse_bbox_reference(reference)
    points = cluster.get("points")
    if not isinstance(points, dict):
        raise ValueError("SfM cluster points must be an object")
    rows = []
    for point_id, point in points.items():
        if not isinstance(point, dict):
            raise ValueError(f"SfM point {point_id!r} must be an object")
        position, color = point.get("coordinates"), point.get("color")
        if not valid_vector(position, 3) or not valid_vector(color, 3):
            raise ValueError(f"invalid coordinates or color for SfM point {point_id!r}")
        if any(channel != int(channel) or not 0 <= channel <= 255 for channel in color):
            raise ValueError(f"invalid color for SfM point {point_id!r}")
        rows.append(" ".join([*(format(value, ".17g") for value in position), *map(str, map(int, color))]))
    header = [
        "ply", "format ascii 1.0", f"element vertex {len(rows)}",
        "property double x", "property double y", "property double z",
        "property uchar red", "property uchar green", "property uchar blue", "end_header",
    ]
    return ("\n".join(header + rows) + "\n").encode("ascii")


def parse_bbox_reference(reference):
    longitude, latitude, altitude = (reference.get(field) for field in ("longitude", "latitude", "altitude"))
    if not (valid_vector((longitude, latitude, altitude), 3)
            and -180 <= longitude <= 180 and -90 <= latitude <= 90):
        raise ValueError("invalid SfM reference longitude, latitude or altitude")


def download_cluster(output, cluster_id, url, request):
    source = output / "clusters" / f"{cluster_id}.json"
    ply = source.with_suffix(".ply")
    if source.is_file():
        data = source.read_bytes()
        try:
            vertices = cluster_as_ply(data)
        except ValueError:
            pass
        else:
            if not ply.is_file() or ply.read_bytes() != vertices:
                save_bytes(ply, vertices)
            return
    try:
        data = zlib.decompress(request(url))
    except zlib.error as error:
        raise ValueError(f"SfM cluster {cluster_id} is not valid zlib data") from error
    vertices = cluster_as_ply(data)
    save_bytes(source, data)
    save_bytes(ply, vertices)


def jpeg_bytes(data):
    return data.startswith(b"\xff\xd8\xff") and data.endswith(b"\xff\xd9")


def download_image(path, url, request):
    if path.is_file() and jpeg_bytes(path.read_bytes()):
        return
    if not isinstance(url, str) or not url:
        raise ValueError(f"panorama {path.parent.name} has no original image URL")
    data = request(url)
    if not jpeg_bytes(data):
        raise ValueError(f"panorama {path.parent.name} did not return a complete JPEG")
    save_bytes(path, data)


def fetch(bbox, output, token, *, request=request_bytes, list_only=False, image_ids=None):
    bbox = parse_bbox(bbox)
    poses = []
    downloaded_clusters = set()
    query = urllib.parse.urlencode({"fields": DETAIL_FIELDS})
    selected = (panorama_ids(bbox, token, request) if image_ids is None
                else sorted({entity_id(value) for value in image_ids}))
    for image_id in selected:
        image = decode_object(request(f"{GRAPH_URL}/{image_id}?{query}", token), "Mapillary image")
        if entity_id(image.get("id")) != image_id:
            raise ValueError(f"Mapillary image ID mismatch for {image_id}")
        if image.get("camera_type") not in PANORAMA_TYPES:
            continue
        cluster = image.get("sfm_cluster") or {}
        if not isinstance(cluster, dict):
            raise ValueError(f"invalid SfM cluster for panorama {image_id}")
        cluster_id = entity_id(cluster["id"]) if cluster.get("id") is not None else None
        creator = image.get("creator") or {}
        username = creator.get("username") if isinstance(creator, dict) else None
        directory = output / "panos" / image_id
        pose_fields = ("camera_type", "computed_geometry", "computed_altitude",
                       "computed_rotation", "captured_at", "width", "height")
        pose = {key: image.get(key) for key in pose_fields}
        pose.update({
            "id": image_id,
            "cluster_id": cluster_id,
            "cluster_available": bool(cluster_id and cluster.get("url")),
            "image_path": directory.joinpath("image.jpg").relative_to(output).as_posix(),
            "source_url": f"https://www.mapillary.com/app/?pKey={image_id}",
            "creator": username,
        })
        poses.append(pose)
        if list_only:
            continue
        if pose["cluster_available"] and cluster_id not in downloaded_clusters:
            download_cluster(output, cluster_id, cluster["url"], request)
            downloaded_clusters.add(cluster_id)
        download_image(directory / "image.jpg", image.get("thumb_original_url"), request)
        save_json(directory / "pose.json", pose)
    save_json(output / ("candidates.json" if list_only else "manifest.json"), {
        "schema_version": 1,
        "bbox": bbox,
        "attribution": ATTRIBUTION,
        "license_url": LICENSE_URL,
        "images": poses,
    })
    return poses


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bbox", nargs=4, type=float, required=True,
                        metavar=("WEST", "SOUTH", "EAST", "NORTH"))
    parser.add_argument("--output", type=Path, default=Path("data/mapillary"))
    parser.add_argument("--ids", nargs="+", help="fetch only these IDs from a previous candidate list")
    parser.add_argument("--list-only", action="store_true", help="write candidate metadata without downloading assets")
    args = parser.parse_args()
    token = os.environ.get("MAPILLARY_ACCESS_TOKEN", "").strip()
    if not token:
        parser.error("set MAPILLARY_ACCESS_TOKEN to your Mapillary client access token")
    try:
        poses = fetch(args.bbox, args.output, token, list_only=args.list_only, image_ids=args.ids)
    except (ValueError, OSError) as error:
        parser.exit(1, f"{parser.prog}: {error}\n")
    action = "Listed" if args.list_only else "Downloaded or reused"
    print(f"{action} {len(poses)} panoramas in {args.output}")


if __name__ == "__main__":
    main()
