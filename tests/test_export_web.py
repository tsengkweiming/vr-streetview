import json
import tempfile
import unittest
from pathlib import Path

import numpy as np

from pipeline.depth_io import cv2, write_depth, write_image
from pipeline.export_web import encode_depth, export_bundle


def write_panorama(root, image_id, depth, sky=None):
    relative = Path("panos") / image_id / "image.jpg"
    source = root / relative
    height, width = depth.shape
    color = np.arange(height * width * 3, dtype=np.uint8).reshape(height, width, 3)
    write_image(source, color)
    write_depth(source.with_name("depth.exr"), depth)
    if sky is not None:
        write_image(source.with_name("sky.png"), sky.astype(np.uint8) * 255)
    return {"id": image_id, "image_path": relative.as_posix()}


class ExportWebTests(unittest.TestCase):
    def test_reserves_sentinel_codes_and_bounds_metric_rounding(self):
        depth = np.array([
            [0.0, -1.0, np.inf, np.nan, 1.0],
            [1e-6, 1.2345, 42.0, 120.0, 130.0],
        ])
        sky = np.zeros(depth.shape, dtype=bool)
        sky[0, 4] = True
        sky[0, 3] = True

        codes = encode_depth(depth, sky, max_m=120.0)

        self.assertEqual(codes.dtype, np.dtype("uint16"))
        np.testing.assert_array_equal(codes[0], [0, 0, 0, 65_535, 65_535])
        self.assertEqual(int(codes[1, 0]), 1)
        np.testing.assert_array_equal(codes[1, 3:], [65_534, 65_534])
        unit = 120.0 / 65_534
        np.testing.assert_allclose(
            codes[1, 1:3] * unit, depth[1, 1:3], atol=unit / 2, rtol=0.0
        )

    def test_exports_uint16_depth_pose_and_jpeg_with_actual_byte_counts(self):
        depth = np.full((4, 8), 12.3456, dtype=np.float32)
        depth[0, :4] = [np.nan, 1.0, 120.0, 0.0]
        sky = np.zeros(depth.shape, dtype=bool)
        sky[0, 1] = True
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            first = write_panorama(root, "explicit", depth, sky)
            second = write_panorama(root, "implicit", depth)
            graph_path = root / "graph.json"
            graph_path.write_text(json.dumps({
                "nodes": [first, second],
                "start_id": "explicit",
                "attribution": "© Mapillary contributors, CC BY-SA 4.0",
            }), encoding="utf-8")
            output = root / "web"
            budget = 4096

            exported = export_bundle(graph_path, output, budget=budget)

            metadata = json.loads((output / "graph.json").read_text(encoding="utf-8"))
            self.assertEqual(metadata["depth_codes"], {
                "invalid": 0, "sky": 65_535, "max_geometry": 65_534,
            })
            self.assertEqual(metadata["start_id"], "explicit")
            self.assertEqual(metadata["attribution"], "© Mapillary contributors, CC BY-SA 4.0")
            for node, returned_node in zip(metadata["nodes"], exported["nodes"]):
                with self.subTest(node=node["id"]):
                    image_path = output / node["image_path"]
                    pose_path = image_path.with_name("pose.json")
                    depth_path = output / node["depth_path"]
                    png = cv2.imdecode(np.fromfile(depth_path, dtype=np.uint8), cv2.IMREAD_UNCHANGED)

                    self.assertEqual(png.dtype, np.dtype("uint16"))
                    self.assertEqual(png.shape, depth.shape)
                    self.assertEqual(node["depth_size"], [8, 4])
                    self.assertAlmostEqual(
                        png[1, 0] * node["depth_unit_m"], float(depth[1, 0]),
                        delta=node["depth_unit_m"] / 2,
                    )
                    expected = [0, 65_535, 65_534, 0] if node["id"] == "explicit" else [0, 546, 65_535, 0]
                    np.testing.assert_array_equal(png[0, :4], expected)
                    self.assertEqual(image_path.read_bytes()[:2], b"\xff\xd8")
                    pose = json.loads(pose_path.read_text(encoding="utf-8"))
                    self.assertEqual(pose["depth_path"], node["depth_path"])
                    package_bytes = sum(path.stat().st_size for path in (image_path, pose_path, depth_path))
                    self.assertEqual(node["package_bytes"], package_bytes)
                    self.assertEqual(returned_node["package_bytes"], package_bytes)
                    self.assertLessEqual(package_bytes, budget)

    def test_rejects_a_bundle_over_budget(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            node = write_panorama(root, "budget", np.full((4, 8), 12.0, dtype=np.float32))
            graph_path = root / "graph.json"
            graph_path.write_text(json.dumps({"nodes": [node]}), encoding="utf-8")
            output = root / "web"

            with self.assertRaisesRegex(ValueError, "exceed the byte budget"):
                export_bundle(graph_path, output, budget=64)

            self.assertFalse((output / "graph.json").exists())
            self.assertFalse((output / node["image_path"]).exists())


if __name__ == "__main__":
    unittest.main()
