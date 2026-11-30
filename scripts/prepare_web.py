"""Fetch verified, pinned browser dependencies for the static viewer."""

import hashlib
import urllib.request
from pathlib import Path

ROOT = "https://cdn.jsdelivr.net/npm/"
FILES = {
    "three.module.js": (
        "three@0.180.0/build/three.module.js",
        "c8211c69345d2e9949dc7a8ac969380497aa0600a5a8ac6a459c8cd02dd9cb8a",
    ),
    "three.core.js": (
        "three@0.180.0/build/three.core.js",
        "eb077d2417f61d3e6d9264c317cabc4ea35769ed6b0ab533067292a550784c20",
    ),
    "three.LICENSE": (
        "three@0.180.0/LICENSE",
        "bfe119ea4fd413f5f7ca3fcd63adb0c4a073ed39daa2fe7d3e6b769e21272601",
    ),
    "fflate.js": (
        "fflate@0.8.2/esm/browser.js",
        "8cc1f687e0159e977addb6b85e274dbd11e622cf151f4fcb7b85d49622ea43e7",
    ),
    "fflate.LICENSE": (
        "fflate@0.8.2/LICENSE",
        "805f6cb28bb8b6d3a0badd83c93bccd9671fa01a3b4b92b7042b0743325ac243",
    ),
}


def main():
    output = Path(__file__).resolve().parents[1] / "web" / "vendor"
    output.mkdir(parents=True, exist_ok=True)
    for filename, (source, checksum) in FILES.items():
        target = output / filename
        if target.is_file() and hashlib.sha256(target.read_bytes()).hexdigest() == checksum:
            continue
        with urllib.request.urlopen(ROOT + source, timeout=25) as response:
            data = response.read()
        if hashlib.sha256(data).hexdigest() != checksum:
            raise ValueError(f"SHA-256 verification failed for {filename}")
        target.write_bytes(data)
    print(f"Verified browser dependencies in {output}")


if __name__ == "__main__":
    main()
