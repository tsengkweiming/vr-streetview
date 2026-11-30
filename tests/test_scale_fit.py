import json
import math
import tempfile
import unittest
from pathlib import Path

import numpy as np

from pipeline.depth_io import read_depth, write_depth, write_image
from pipeline.scale_fit import apply_scale, calibrate, fit_scale, interpolate_fits, project_points, read_mask


def erp_ray(row, column, shape):
    azimuth = 2 * math.pi * ((column + 0.5) / shape[1] - 0.5)
    elevation = math.pi * ((row + 0.5) / shape[0] - 0.5)
    return np.array([
        math.cos(elevation) * math.sin(azimuth),
        math.sin(elevation),
        math.cos(elevation) * math.cos(azimuth),
    ])


class ScaleFitTests(unittest.TestCase):
    def test_projects_camera_pose_and_keeps_nearest_point_per_erp_pixel(self):
        shape = (8, 16)
        row, column = 2, 11
        camera_x, camera_y, camera_z = erp_ray(row, column, shape)
        # Invert the 90-degree rotation around the camera's positive Y axis.
        ray_in_enu = np.array([-camera_z, camera_y, camera_x])
        position = np.array([100.0, -40.0, 35.0])
        points = np.array([
            position + 12.0 * ray_in_enu,
            position + 4.0 * ray_in_enu,
            position + 0.1 * np.array([1.0, 0.0, 0.0]),
            position,
        ])

        rows, columns, radii = project_points(
            points, [0.0, math.pi / 2, 0.0], position, shape
        )

        np.testing.assert_array_equal(rows, [row])
        np.testing.assert_array_equal(columns, [column])
        np.testing.assert_allclose(radii, [4.0])

    def test_projects_both_sides_of_erp_seam(self):
        azimuths = np.array([-math.pi + 0.1, math.pi - 0.1])
        points = 5.0 * np.column_stack(
            [np.sin(azimuths), np.zeros(2), np.cos(azimuths)]
        )

        rows, columns, radii = project_points(
            points, [0.0, 0.0, 0.0], [0.0, 0.0, 0.0], (8, 16)
        )

        self.assertCountEqual(zip(rows, columns), [(4, 0), (4, 15)])
        np.testing.assert_allclose(radii, [5.0, 5.0])

    def test_project_points_excludes_points_at_and_beyond_range(self):
        points = [(4.0, 0.0, 0.0), (0.0, 0.0, 5.0), (0.0, 6.0, 0.0)]
        _, _, radii = project_points(
            points, [0.0, 0.0, 0.0], [0.0, 0.0, 0.0], (8, 16), max_distance=5.0
        )
        np.testing.assert_array_equal(radii, [4.0])

    def test_fits_positive_scale_and_shift_despite_outliers(self):
        predicted = np.linspace(1.0, 20.0, 40)
        measured = 2.5 * predicted + 1.2
        measured[::4] += 100.0

        result = fit_scale(predicted, measured, seed=17)

        self.assertAlmostEqual(result["scale"], 2.5, places=6)
        self.assertAlmostEqual(result["shift"], 1.2, places=6)
        self.assertEqual(result["inliers"], 30)
        self.assertEqual(result["samples"], 40)
        self.assertAlmostEqual(result["rmse_m"], 0.0, places=6)

    def test_rejects_unidentifiable_or_undersampled_scale(self):
        with self.assertRaises(ValueError):
            fit_scale(np.ones(20), np.arange(20, dtype=float) + 1.0)
        with self.assertRaises(ValueError):
            fit_scale(np.arange(8, dtype=float) + 1.0, np.arange(8, dtype=float) + 2.0)

    def test_pins_threshold_and_model_sky_pixels_to_far_plane(self):
        prediction = np.array([[0.6, 1.0, 2.0, 3.0], [5.0, np.inf, np.nan, 1.5]])
        model_sky = np.array([[False, False, True, False], [False, False, False, False]])

        metric, mask = apply_scale(
            prediction,
            {"scale": 2.0, "shift": -1.0},
            sky_distance=5.0,
            far_plane=50.0,
            model_sky=model_sky,
        )

        self.assertEqual(metric.dtype, np.dtype("float32"))
        self.assertEqual(mask.dtype, np.dtype("uint8"))
        np.testing.assert_allclose(metric, [[0.25, 1.0, 50.0, 50.0], [50.0, 50.0, 50.0, 2.0]])
        np.testing.assert_array_equal(mask, [[0, 0, 255, 255], [255, 255, 255, 0]])

    def test_interpolates_existing_fits_by_graph_distance(self):
        graph = {
            "nodes": [
                {"id": image_id}
                for image_id in ["a", "b", "c", "target", "bridge", "isolated"]
            ],
            "edges": [
                {"from": "a", "to": "target", "distance_m": 3.0},
                {"from": "target", "to": "bridge", "distance_m": 4.0},
                {"from": "b", "to": "bridge", "distance_m": 5.0},
                {"from": "c", "to": "target", "distance_m": 20.0},
            ],
        }
        fits = {
            "a": {"scale": 1.0, "shift": 2.0, "low_confidence": False},
            "b": {"scale": 3.0, "shift": 10.0, "low_confidence": False},
            "c": {"scale": 8.0, "shift": 20.0, "low_confidence": False},
        }

        result = interpolate_fits(graph, fits)

        self.assertEqual(result["a"], fits["a"])
        self.assertEqual(result["b"], fits["b"])
        self.assertEqual(result["c"], fits["c"])
        self.assertTrue(result["target"]["low_confidence"])
        self.assertEqual(result["target"]["source_ids"], ["a", "b"])
        self.assertAlmostEqual(result["target"]["scale"], 1.5)
        self.assertAlmostEqual(result["target"]["shift"], 4.0)
        self.assertNotIn("isolated", result)
        self.assertNotIn("target", fits)

    def test_calibrates_exr_bundle_and_marks_unfitted_neighbor(self):
        shape = (8, 16)
        prediction = np.linspace(1.0, 4.0, math.prod(shape), dtype=np.float32).reshape(shape)
        metric_depth = 2.5 * prediction + 1.2
        zero_lla = {"longitude": 0.0, "latitude": 0.0, "altitude": 0.0}
        points = {}
        for index, (row, column) in enumerate(np.ndindex(shape)):
            if index % 3 == 0:
                coordinates = erp_ray(row, column, shape) * float(metric_depth[row, column])
                points[str(index)] = {"coordinates": coordinates.tolist()}
        near_point_count = len(points)
        points["far"] = {"coordinates": (erp_ray(0, 1, shape) * 25.0).tolist()}

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            graph = {"cluster_id": "fixture", "nodes": [], "edges": [
                {"from": "100", "to": "200", "distance_m": 7.8},
            ]}
            for image_id, longitude in [("100", 0.0), ("200", 0.00007)]:
                image_path = Path("panos") / image_id / "image.jpg"
                folder = root / image_path.parent
                folder.mkdir(parents=True)
                write_depth(folder / "predicted.exr", prediction)
                graph["nodes"].append({
                    **zero_lla,
                    "longitude": longitude,
                    "id": image_id,
                    "rotation": [0.0, 0.0, 0.0],
                    "image_path": image_path.as_posix(),
                })
            direct_folder = root / "panos" / "100"
            fallback_folder = root / "panos" / "200"
            write_image(fallback_folder / "predicted_sky.png", np.full(shape, 255, dtype=np.uint8))
            cluster_path = root / "clusters" / "fixture.json"
            cluster_path.parent.mkdir()
            cluster_path.write_text(
                json.dumps([{"reference_lla": zero_lla, "points": points}]), encoding="utf-8"
            )
            graph_path = root / "graph.json"
            graph_path.write_text(json.dumps(graph), encoding="utf-8")

            fits = calibrate(graph_path, sky_distance=20.0)
            self.assertEqual(fits["100"]["samples"], near_point_count)

            self.assertFalse(fits["100"]["low_confidence"])
            self.assertTrue(fits["200"]["low_confidence"])
            self.assertEqual(fits["200"]["source_ids"], ["100"])
            self.assertAlmostEqual(fits["100"]["scale"], 2.5, places=6)
            self.assertAlmostEqual(fits["100"]["shift"], 1.2, places=6)
            depth = read_depth(direct_folder / "depth.exr")
            self.assertEqual(depth.dtype, np.dtype("float32"))
            np.testing.assert_allclose(depth, metric_depth, atol=1e-6, rtol=1e-7)
            np.testing.assert_array_equal(read_depth(fallback_folder / "depth.exr"), 120.0)
            np.testing.assert_array_equal(read_mask(fallback_folder / "sky.png", shape), 255)


if __name__ == "__main__":
    unittest.main()
