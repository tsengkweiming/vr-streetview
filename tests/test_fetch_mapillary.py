import json
import tempfile
import unittest
import zlib
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from scripts.fetch_mapillary import fetch, parse_bbox


class MapillaryFixture:
    jpeg = b"\xff\xd8\xff\xe0test image\xff\xd9"
    cluster = {
        "reference_lla": {
            "latitude": 35.68,
            "longitude": 139.77,
            "altitude": 12.0,
        },
        "points": {
            "0": {"coordinates": [1.0, 2.0, 3.0], "color": [12, 34, 56]},
        },
    }
    cdn_host = "scontent.xx.fbcdn.net"

    def __init__(self, *, cluster_array=False):
        self.calls = []
        self.images = {"10": self.pano("10"), "20": self.pano("20", "equirectangular")}
        cluster = [self.cluster] if cluster_array else self.cluster
        self.cluster_payload = json.dumps(cluster, indent=2).encode("utf-8")

    def pano(self, image_id, camera_type="spherical"):
        return {
            "id": image_id,
            "camera_type": camera_type,
            "computed_geometry": {
                "type": "Point",
                "coordinates": [139.77, 35.68],
            },
            "computed_altitude": 13.0,
            "computed_rotation": [0.0, 0.0, 0.0],
            "sfm_cluster": {
                "id": "500",
                "url": f"https://{self.cdn_host}/cluster",
            },
            "thumb_original_url": f"https://{self.cdn_host}/{image_id}.jpg",
        }

    def request(self, url, token=None):
        location = urlsplit(url)
        self.calls.append((location, token))
        if location.hostname == "graph.mapillary.com":
            if token != "test-token":
                raise AssertionError("Graph request lacks its access token")
            path = location.path.rstrip("/")
            if path.endswith("/images"):
                query = parse_qs(location.query)
                if query.get("after") == ["test-cursor"]:
                    return json.dumps({"data": [self.images["10"]]}).encode()
                return json.dumps(
                    {
                        "data": [
                            {"id": "20", "camera_type": "equirectangular"},
                            {"id": "30", "camera_type": "perspective"},
                        ],
                        "paging": {
                            "cursors": {"after": "test-cursor"},
                            "next": "https://graph.mapillary.com/images?after=test-cursor",
                        },
                    }
                ).encode()
            image_id = path.rsplit("/", 1)[-1]
            if image_id in self.images:
                return json.dumps(self.images[image_id]).encode()
        if location.hostname == self.cdn_host:
            if location.path == "/cluster":
                return zlib.compress(self.cluster_payload)
            if location.path in {"/10.jpg", "/20.jpg"}:
                return self.jpeg
        raise AssertionError(f"Unexpected fixture URL {url}")

    def media_requests(self):
        return [
            (location.path, token)
            for location, token in self.calls
            if location.hostname == self.cdn_host
        ]


class FetchMapillaryTests(unittest.TestCase):
    bbox = (139.76, 35.67, 139.78, 35.69)

    def test_paginates_filters_and_downloads_shared_cluster_once(self):
        fixture = MapillaryFixture(cluster_array=True)
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            images = fetch(self.bbox, output, "test-token", request=fixture.request)

            self.assertEqual([item["id"] for item in images], ["10", "20"])
            for image in images:
                self.assertEqual(image["cluster_id"], "500")
                pano = output / "panos" / image["id"]
                self.assertEqual((pano / "image.jpg").read_bytes(), fixture.jpeg)
                self.assertEqual(
                    json.loads((pano / "pose.json").read_text(encoding="utf-8"))["id"],
                    image["id"],
                )
            self.assertFalse((output / "panos" / "30").exists())
            self.assertEqual(
                json.loads((output / "manifest.json").read_text(encoding="utf-8"))[
                    "images"
                ],
                images,
            )
            self.assertEqual((output / "clusters" / "500.json").read_bytes(), fixture.cluster_payload)
            ply = (output / "clusters" / "500.ply").read_bytes()
            self.assertTrue(ply.startswith(b"ply"))
            self.assertIn(b"element vertex 1", ply)
            vertex = ply.splitlines()[-1].split()
            self.assertEqual([float(value) for value in vertex[:3]], [1.0, 2.0, 3.0])
            self.assertEqual([int(value) for value in vertex[3:]], [12, 34, 56])
            self.assertEqual(parse_qs(fixture.calls[0][0].query)["is_pano"], ["true"])
            self.assertCountEqual(
                fixture.media_requests(),
                [("/10.jpg", None), ("/20.jpg", None), ("/cluster", None)],
            )

    def test_explicit_ids_query_each_image_once_without_enumerating_bbox(self):
        fixture = MapillaryFixture()
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            images = fetch(
                self.bbox,
                output,
                "test-token",
                request=fixture.request,
                image_ids=["20", 10, "10", "20"],
            )

            graph_paths = [
                location.path.rsplit("/", 1)[-1]
                for location, _ in fixture.calls
                if location.hostname == "graph.mapillary.com"
            ]
            self.assertCountEqual(graph_paths, ["10", "20"])
            self.assertEqual([image["id"] for image in images], ["10", "20"])
            manifest = json.loads((output / "manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(manifest["bbox"], list(self.bbox))
            self.assertEqual(manifest["images"], images)
            for image in images:
                pano = output / "panos" / image["id"]
                self.assertEqual((pano / "image.jpg").read_bytes(), fixture.jpeg)
                self.assertEqual(
                    json.loads((pano / "pose.json").read_text(encoding="utf-8")), image
                )
            self.assertTrue((output / "clusters" / "500.ply").is_file())
            self.assertEqual((output / "clusters" / "500.json").read_bytes(), fixture.cluster_payload)

    def test_list_only_emits_candidates_without_downloading_media(self):
        fixture = MapillaryFixture()
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            images = fetch(
                self.bbox,
                output,
                "test-token",
                request=fixture.request,
                list_only=True,
            )

            self.assertEqual([item["id"] for item in images], ["10", "20"])
            self.assertEqual(
                json.loads((output / "candidates.json").read_text(encoding="utf-8"))[
                    "images"
                ],
                images,
            )
            self.assertEqual(fixture.media_requests(), [])
            self.assertFalse((output / "manifest.json").exists())

    def test_resumes_from_cached_media_and_rebuilds_missing_ply(self):
        fixture = MapillaryFixture()
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            images = fetch(self.bbox, output, "test-token", request=fixture.request)
            ply = output / "clusters" / "500.ply"
            expected_ply = ply.read_bytes()
            ply.unlink()
            fixture.calls.clear()

            self.assertEqual(
                fetch(self.bbox, output, "test-token", request=fixture.request),
                images,
            )
            self.assertEqual(fixture.media_requests(), [])
            self.assertEqual(ply.read_bytes(), expected_ply)

    def test_rejects_invalid_image_without_writing_it(self):
        fixture = MapillaryFixture()
        fixture.jpeg = b"not a JPEG"
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)

            with self.assertRaises(ValueError):
                fetch(self.bbox, output, "test-token", request=fixture.request)

            self.assertFalse((output / "panos" / "10" / "image.jpg").exists())
            self.assertFalse((output / "panos" / "20" / "image.jpg").exists())

    def test_bbox_validates_geographic_limits_and_corner_order(self):
        self.assertEqual(parse_bbox(["139.76", "35.67", "139.78", "35.69"]), self.bbox)
        for values in [
            ["139.78", "35.67", "139.76", "35.69"],
            ["139.76", "35.67", "139.78", "35.67"],
            ["-181", "35.67", "139.78", "35.69"],
            ["139.76", "35.67", "139.78", "91"],
            ["nan", "35.67", "139.78", "35.69"],
        ]:
            with self.subTest(values=values), self.assertRaises(ValueError):
                parse_bbox(values)


if __name__ == "__main__":
    unittest.main()
