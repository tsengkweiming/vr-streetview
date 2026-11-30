import json
import tempfile
import unittest
from pathlib import Path

import numpy as np

from pipeline.depth_io import cv2, write_image
from pipeline.infer_depth import batch_items, preview_image, read_rgb


class InferenceInputTests(unittest.TestCase):
    def test_read_rgb_preserves_top_and_bottom_in_chw_rgb_order(self):
        bgr = np.array([
            [[15, 25, 100], [30, 55, 150], [40, 65, 160], [45, 70, 175]],
            [[30, 75, 200], [75, 25, 210], [80, 20, 220], [90, 15, 230]],
        ], dtype=np.uint8)
        with tempfile.TemporaryDirectory() as directory:
            image = Path(directory) / "全景.png"
            write_image(image, bgr)

            rgb = read_rgb(image, (4, 2), normalize=False)
            normalized = read_rgb(image, (8, 4), normalize=True)

        self.assertEqual(rgb.shape, (3, 2, 4))
        self.assertEqual(rgb.dtype, np.dtype("float32"))
        self.assertTrue(rgb.flags.c_contiguous)
        np.testing.assert_allclose(rgb[:, 0, 0], np.array([100, 25, 15]) / 255)
        np.testing.assert_allclose(rgb[:, 1, 3], np.array([230, 15, 90]) / 255)
        self.assertEqual(normalized.shape, (3, 4, 8))
        np.testing.assert_allclose(
            normalized[:, 0, 0],
            (np.array([100, 25, 15]) / 255 - [0.485, 0.456, 0.406]) / [0.229, 0.224, 0.225],
            atol=1e-6,
        )

    def test_read_rgb_rejects_non_erp_and_unreadable_images(self):
        with tempfile.TemporaryDirectory() as directory:
            square = Path(directory) / "square.png"
            corrupt = Path(directory) / "corrupt.jpg"
            write_image(square, np.zeros((5, 5, 3), dtype=np.uint8))
            corrupt.write_bytes(b"invalid image")

            with self.assertRaisesRegex(ValueError, "2:1 equirectangular"):
                read_rgb(square, (8, 4), normalize=False)
            with self.assertRaisesRegex(ValueError, "could not read panorama"):
                read_rgb(corrupt, (8, 4), normalize=False)

    def test_preview_excludes_masked_and_invalid_depth_from_range(self):
        depth = np.array([[1.0, 9.0, 1000.0], [np.nan, 0.0, -1.0]])
        sky = np.array([[False, False, True], [False, False, False]])

        preview = preview_image(depth, sky)

        self.assertEqual(preview.dtype, np.dtype("uint8"))
        self.assertEqual(preview.shape, (2, 3, 3))
        expected = cv2.applyColorMap(
            np.array([[0, 254, 255], [255, 255, 255]], dtype=np.uint8),
            cv2.COLORMAP_TURBO,
        )
        np.testing.assert_array_equal(preview, expected)

    def test_batch_items_from_graph_honors_explicit_output_override(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            graph = root / "graph.json"
            graph.write_text(json.dumps({
                "nodes": [
                    {"id": "100", "image_path": "panos/100/image.jpg"},
                    {"id": "200", "image_path": "panos/200/custom.jpg"},
                ]
            }), encoding="utf-8")
            first_path = root / "panos" / "100" / "image.jpg"
            second_path = root / "panos" / "200" / "custom.jpg"

            items, report = batch_items(graph, images=None, output=None)
            self.assertEqual(items, [
                ("100", first_path, first_path.parent),
                ("200", second_path, second_path.parent),
            ])
            self.assertEqual(report, root / "inference.json")

            output = root / "override"
            items, report = batch_items(graph, images=None, output=output)
            self.assertEqual(items, [
                ("100", first_path, output / "100"),
                ("200", second_path, output / "200"),
            ])
            self.assertEqual(report, output / "inference.json")

    def test_batch_items_from_images_requires_distinct_stems_and_output(self):
        images = [Path("one/Pano01.jpg"), Path("two/second.png")]
        output = Path("comparison")

        items, report = batch_items(graph_path=None, images=images, output=output)

        self.assertEqual(items, [
            ("Pano01", images[0], output / "Pano01"),
            ("second", images[1], output / "second"),
        ])
        self.assertEqual(report, output / "inference.json")
        with self.assertRaisesRegex(ValueError, "--output is required"):
            batch_items(graph_path=None, images=images, output=None)
        with self.assertRaisesRegex(ValueError, "distinct filenames"):
            batch_items(
                graph_path=None,
                images=[images[0], Path("another/PANO01.png")],
                output=output,
            )


if __name__ == "__main__":
    unittest.main()
