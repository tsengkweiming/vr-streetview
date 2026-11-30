import unittest

from pipeline.build_graph import build_graph, to_enu


def panorama(image_id, cluster_id, longitude, latitude, altitude=35.0, **overrides):
    pose = {
        "id": image_id,
        "camera_type": "spherical",
        "cluster_id": cluster_id,
        "cluster_available": True,
        "computed_geometry": {
            "type": "Point",
            "coordinates": [longitude, latitude],
        },
        "computed_altitude": altitude,
        "computed_rotation": [0.01, -0.02, 0.03],
        "image_path": f"panos/{image_id}/image.jpg",
        "creator": "fixture-user",
        "source_url": f"https://www.mapillary.com/app/?pKey={image_id}",
    }
    pose.update(overrides)
    return pose


def manifest(images):
    return {
        "schema_version": 1,
        "attribution": "© Mapillary contributors, CC BY-SA 4.0",
        "license_url": "https://creativecommons.org/licenses/by-sa/4.0/",
        "images": images,
    }


class BuildGraphTests(unittest.TestCase):
    def test_selects_largest_connected_group_and_preserves_pose(self):
        longitude, latitude = 139.767, 35.681
        street = [
            panorama(str(100 + index), "chosen", longitude + index * 0.00009, latitude)
            for index in range(10)
        ]
        competing = [
            panorama(
                str(200 + index),
                "competing",
                longitude + (index % 6) * 0.00009,
                latitude + (index // 6) * 0.003,
            )
            for index in range(12)
        ]
        disconnected = panorama("001", "chosen", longitude + 0.005, latitude)
        dataset = manifest([*competing, disconnected, *reversed(street)])

        graph = build_graph(dataset)

        self.assertEqual(graph["cluster_id"], "chosen")
        self.assertEqual(graph["start_id"], "100")
        self.assertEqual(graph["origin"], {
            "longitude": longitude, "latitude": latitude, "altitude": 35.0,
        })
        self.assertEqual([node["id"] for node in graph["nodes"]], [p["id"] for p in street])
        self.assertEqual(graph["nodes"][0]["enu"], [0.0, 0.0, 0.0])
        self.assertEqual(graph["nodes"][0]["rotation"], street[0]["computed_rotation"])
        self.assertEqual(graph["nodes"][0]["image_path"], street[0]["image_path"])
        self.assertEqual(graph["nodes"][0]["creator"], street[0]["creator"])
        self.assertEqual(graph["attribution"], dataset["attribution"])
        self.assertEqual(graph["rotation_convention"], "mapillary_angle_axis_world_to_camera_radians")
        self.assertEqual(
            [(edge["from"], edge["to"]) for edge in graph["edges"]],
            [(street[index]["id"], street[index + 1]["id"]) for index in range(9)],
        )
        for edge in graph["edges"]:
            self.assertAlmostEqual(edge["distance_m"], 8.15, delta=0.05)

    def test_edges_use_inclusive_minimum_and_exclusive_maximum(self):
        images = [
            panorama(str(100 + height), "vertical", 0.0, 0.0, height)
            for height in [0, 4, 5, 15]
        ]

        graph = build_graph(manifest(images), min_nodes=4)

        self.assertEqual(graph["edges"], [
            {"from": "100", "to": "105", "distance_m": 5.0},
            {"from": "104", "to": "115", "distance_m": 11.0},
            {"from": "105", "to": "115", "distance_m": 10.0},
        ])

    def test_incomplete_poses_do_not_count_toward_minimum(self):
        images = [
            panorama(str(100 + index), "chosen", 139.767 + index * 0.00009, 35.681)
            for index in range(9)
        ]
        images.extend([
            panorama("110", "chosen", 139.768, 35.681, computed_altitude=None),
            panorama("111", "chosen", 139.768, 35.681, computed_rotation=[0, 0]),
            panorama("112", "chosen", 139.768, 35.681, cluster_available=False),
            panorama("113", "another", 139.768, 35.681),
        ])

        with self.assertRaisesRegex(ValueError, "9 usable panorama"):
            build_graph(manifest(images))

    def test_to_enu_orders_east_north_and_up_in_metres(self):
        origin = (0.0, 0.0, 0.0)
        east = to_enu((0.0001, 0.0, 0.0), origin)
        north = to_enu((0.0, 0.0001, 0.0), origin)
        up = to_enu((0.0, 0.0, 7.0), origin)

        self.assertAlmostEqual(east[0], 11.131949, places=5)
        self.assertAlmostEqual(east[1], 0.0)
        self.assertAlmostEqual(east[2], 0.0, delta=0.0001)
        self.assertAlmostEqual(north[0], 0.0)
        self.assertAlmostEqual(north[1], 11.057428, places=5)
        self.assertAlmostEqual(north[2], 0.0, delta=0.0001)
        self.assertEqual(up, [0.0, 0.0, 7.0])


if __name__ == "__main__":
    unittest.main()
