"""Serve the local viewer and use the configured Mapillary token server-side."""

import argparse
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import Request, urlopen

from scripts.fetch_mapillary import GRAPH_URL, parse_bbox


def mapillary_panoramas(bbox, token):
    query = urlencode({
        "bbox": ",".join(map(str, bbox)),
        "is_pano": "true",
        "limit": 100,
        "fields": (
            "id,camera_type,geometry,computed_geometry,thumb_2048_url,creator,"
            "sequence,computed_compass_angle,compass_angle"
        ),
    })
    request = Request(f"{GRAPH_URL}/images?{query}")
    request.add_unredirected_header("Authorization", f"OAuth {token}")
    with urlopen(request, timeout=7) as response:
        result = json.load(response)
    if not isinstance(result.get("data"), list):
        raise ValueError("Invalid provider result")
    # Exclude upstream pagination links and error payloads.
    return {"data": result["data"]}


class LocalViewer(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=Path(__file__).resolve().parents[1] / "web", **kwargs)

    def send_json(self, status, result):
        body = json.dumps(result, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        address = urlsplit(self.path)
        if address.path not in ("/api/mapillary/status", "/api/mapillary/panoramas"):
            return super().do_GET()
        loopback_hosts = {f"127.0.0.1:{self.server.server_port}", f"localhost:{self.server.server_port}"}
        if (self.headers.get("Host") not in loopback_hosts or
                self.headers.get("Sec-Fetch-Site") not in (None, "same-origin", "none")):
            return self.send_json(403, {"error": "Local requests only"})
        token = os.environ.get("MAPILLARY_ACCESS_TOKEN", "").strip()
        if address.path.endswith("/status"):
            return self.send_json(200, {"available": bool(token)})
        if not token:
            return self.send_json(503, {"error": "Mapillary is not configured"})
        try:
            values, = parse_qs(address.query, strict_parsing=True)["bbox"]
            bbox = parse_bbox(values.split(","))
            west, south, east, north = bbox
            if north - south > .019 or east - west > .25:
                raise ValueError("Search area is too large")
        except (KeyError, ValueError):
            return self.send_json(400, {"error": "Invalid search area"})
        try:
            result = mapillary_panoramas(bbox, token)
        except (OSError, ValueError):
            return self.send_json(502, {"error": "Mapillary is unavailable"})
        self.send_json(200, result)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=4186)
    args = parser.parse_args()
    with ThreadingHTTPServer(("127.0.0.1", args.port), LocalViewer) as server:
        print(f"Local viewer: http://127.0.0.1:{server.server_port}/explore.html", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
