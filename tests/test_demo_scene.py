import unittest

import numpy as np

from pipeline.demo_scene import CAMERA_HEIGHT, ray_directions, render_panorama, trace_street


class DemoSceneTests(unittest.TestCase):
    def test_banded_render_matches_full_trace_with_partial_final_band(self):
        width = 274  # 137 ERP rows leave nine rows in the final band.
        camera = np.array((0, 7, CAMERA_HEIGHT))
        expected_image, expected_depth = trace_street(ray_directions(width), camera)

        image, depth = render_panorama(width, camera)

        np.testing.assert_array_equal(image, expected_image, strict=True)
        np.testing.assert_array_equal(depth, expected_depth, strict=True)


if __name__ == "__main__":
    unittest.main()
