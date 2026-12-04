"""Build a GitHub Pages directory from the Web viewer and a panorama graph."""

import argparse
import json
import os
from pathlib import Path
from shutil import copyfile
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

from pipeline.demo_scene import generate
from pipeline.export_web import export_bundle
from scripts import prepare_web


REPO = Path(__file__).resolve().parents[1]
VIEWER_FILES = (
    "index.html", "style.css", "viewer.js", "panorama.js", "depth-png.js", "minimap.js",
    "explore.html", "explore.css", "explore.js", "panorama-sources.js", "cardboard.js",
    "street-view.webmanifest", "basemap.js", "panorama-navigation.js",
)


def build_site(output, graph_path=None, mapillary_proxy_url=""):
    if mapillary_proxy_url:
        proxy = urlsplit(mapillary_proxy_url)
        if (
            proxy.scheme != "https" or not proxy.hostname or proxy.username is not None
            or proxy.password is not None or proxy.query or proxy.fragment
            or proxy.path != "/api/mapillary/panoramas" or any(c.isspace() for c in mapillary_proxy_url)
        ):
            raise ValueError("MAPILLARY_PROXY_URL must be an HTTPS panorama endpoint without credentials")
    output = output.resolve()
    if output.exists():
        raise FileExistsError(f"choose a new output directory: {output}")
    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix=".pages-", dir=output.parent) as temporary:
        work = Path(temporary)
        site = work / "site"
        vendor = site / "vendor"
        vendor.mkdir(parents=True)
        for name in VIEWER_FILES:
            copyfile(REPO / "web" / name, site / name)
        copyfile(REPO / "LICENSE", site / "LICENSE")
        (site / "panorama-config.json").write_text(
            json.dumps({"mapillaryEndpoint": mapillary_proxy_url or None}) + "\n", encoding="utf-8"
        )

        prepare_web.main()
        for name in prepare_web.FILES:
            copyfile(REPO / "web" / "vendor" / name, vendor / name)

        if graph_path is None:
            synthetic = work / "synthetic"
            generate(synthetic, 4096)
            graph_path = synthetic / "graph.json"
        graph = export_bundle(graph_path, site / "data")
        site.rename(output)
    return graph


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=Path("web/dist"))
    parser.add_argument("--graph", type=Path, help="calibrated input graph approved for the intended site")
    args = parser.parse_args()
    try:
        graph = build_site(args.output, args.graph, os.environ.get("MAPILLARY_PROXY_URL", ""))
    except (ValueError, KeyError, OSError) as error:
        parser.exit(1, f"{parser.prog}: {error}\n")
    print(f"Built {args.output} with {len(graph['nodes'])} panoramas")


if __name__ == "__main__":
    main()
