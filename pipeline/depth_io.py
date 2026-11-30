"""Read and write the pipeline's uncompressed, single-channel float EXR."""

import json
import os
import tempfile
from pathlib import Path

os.environ.setdefault("OPENCV_IO_ENABLE_OPENEXR", "1")

import cv2
import numpy as np


def read_depth(path):
    depth = cv2.imdecode(np.fromfile(path, dtype=np.uint8), cv2.IMREAD_UNCHANGED)
    if depth is None or depth.ndim != 2 or depth.dtype != np.float32:
        raise ValueError(f"expected a single-channel float32 EXR: {path}")
    return depth


def write_bytes(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stream:
        temporary = Path(stream.name)
        try:
            stream.write(data)
            stream.close()
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


def write_report(path, payload):
    report = json.dumps(payload, indent=2, allow_nan=False)
    write_bytes(path, f"{report}\n".encode("utf-8"))


def write_image(path, pixels, parameters=()):
    encoded, data = cv2.imencode(path.suffix, pixels, parameters)
    if not encoded:
        raise ValueError(f"could not encode {path.name}")
    write_bytes(path, data.tobytes())


def write_depth(path, depth):
    write_image(path, np.asarray(depth, dtype=np.float32), [
        cv2.IMWRITE_EXR_TYPE, cv2.IMWRITE_EXR_TYPE_FLOAT,
        cv2.IMWRITE_EXR_COMPRESSION, cv2.IMWRITE_EXR_COMPRESSION_NO,
    ])
