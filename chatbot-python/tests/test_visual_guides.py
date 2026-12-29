import binascii
import json
import struct
import unittest
import zlib
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

from backend.api import MAX_GUIDE_IMAGE_BYTES, app, rate_limiter
from backend import visual_guide_repository


def _png_chunk(chunk_type: bytes, data: bytes) -> bytes:
    return (
        struct.pack(">I", len(data))
        + chunk_type
        + data
        + struct.pack(">I", binascii.crc32(chunk_type + data) & 0xFFFFFFFF)
    )


def _one_pixel_png() -> bytes:
    return (
        b"\x89PNG\r\n\x1a\n"
        + _png_chunk(
            b"IHDR",
            struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0),
        )
        + _png_chunk(b"IDAT", zlib.compress(b"\x00\xff\x00\x00"))
        + _png_chunk(b"IEND", b"")
    )


class MemoryVisualGuideRepository:
    """Isolated repository test double; no PostgreSQL records are touched."""

    def __init__(self):
        self.guides = {}
        self.versions = {}
        self.steps = {}

    def save_visual_guide_version(self, **payload):
        guide_id = payload["guide_id"]
        version_key = (guide_id, payload["version"])
        existing = self.versions.get(version_key)
        if existing:
            if existing["payload"] != payload:
                from backend.visual_guide_repository import VisualGuideVersionConflict

                raise VisualGuideVersionConflict("Different data for existing version.")
            return {"version_id": existing["version_id"], "created": False}

        self.guides[guide_id] = {
            "guide_id": guide_id,
            "title": payload["title"],
            "route": payload["route"],
        }
        for key, old in self.versions.items():
            if key[0] == guide_id:
                old["is_active"] = False

        version_id = len(self.versions) + 1
        self.versions[version_key] = {
            "version_id": version_id,
            "payload": payload,
            "is_active": True,
        }
        self.steps[version_id] = payload["steps"]
        return {"version_id": version_id, "created": True}

    def get_visual_guide(self, guide_id):
        guide = self.guides.get(guide_id)
        if guide is None:
            return None
        active = next(
            (
                item
                for (stored_guide_id, _), item in self.versions.items()
                if stored_guide_id == guide_id and item["is_active"]
            ),
            None,
        )
        if active is None:
            return {**guide, "screenshot": None, "steps": []}
        payload = active["payload"]
        return {
            **guide,
            "screenshot": {
                "version_id": active["version_id"],
                "version": payload["version"],
                "filename": payload["filename"],
                "mime_type": payload["mime_type"],
                "sha256": payload["sha256"],
                "image_data": payload["image_data"],
            },
            "steps": self.steps[active["version_id"]],
        }


class TestVisualGuideIngestion(unittest.TestCase):
    def setUp(self):
        rate_limiter.reset()
        self.store = MemoryVisualGuideRepository()
        self.repository_save = visual_guide_repository.save_visual_guide_version
        self.client = TestClient(app)
        self.auth_patch = patch("backend.api.GUIDE_INGEST_API_KEY", "test-only-secret")
        self.repo_patch = patch(
            "backend.api.visual_guide_repository.save_visual_guide_version",
            side_effect=self.store.save_visual_guide_version,
        )
        self.auth_patch.start()
        self.repo_mock = self.repo_patch.start()
        self.addCleanup(self.repo_patch.stop)
        self.addCleanup(self.auth_patch.stop)
        self.addCleanup(rate_limiter.reset)

    def _upload(self, image_data=None, headers=None, filename="dashboard.png", mime="image/png"):
        return self.client.post(
            "/guides/ingest",
            headers=(
                headers
                if headers is not None
                else {"X-Guide-Ingest-Key": "test-only-secret"}
            ),
            data={
                "guide_id": "dashboard",
                "title": "Dashboard guide",
                "route": "/dashboard",
                "version": "1",
                "instructions": json.dumps(
                    [
                        {
                            "instruction": "Open the dashboard overview.",
                            "highlight_x": 0.1,
                            "highlight_y": 0.2,
                            "highlight_width": 0.3,
                            "highlight_height": 0.4,
                        },
                        {"instruction": "Review the account summary."},
                    ]
                ),
            },
            files={"image": (filename, image_data or _one_pixel_png(), mime)},
        )

    def test_valid_png_upload_persists_metadata_steps_and_highlights(self):
        image_data = _one_pixel_png()
        response = self._upload(image_data=image_data)

        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json()["guide_id"], "dashboard")
        stored = self.store.get_visual_guide("dashboard")
        self.assertEqual(stored["screenshot"]["image_data"], image_data)
        self.assertEqual(stored["screenshot"]["mime_type"], "image/png")
        self.assertEqual(stored["screenshot"]["filename"], "dashboard.png")
        self.assertEqual(len(stored["steps"]), 2)
        self.assertEqual(stored["steps"][0]["highlight_x"], 0.1)
        self.assertIsNone(stored["steps"][1]["highlight_x"])

    def test_rejects_non_png_even_with_png_filename_and_mime_type(self):
        response = self._upload(image_data=b"not a PNG")
        self.assertEqual(response.status_code, 422)

    def test_rejects_missing_authentication(self):
        response = self._upload(headers={})
        self.assertEqual(response.status_code, 401)
        self.repo_mock.assert_not_called()

    def test_ingestion_is_disabled_without_configured_secret(self):
        with patch("backend.api.GUIDE_INGEST_API_KEY", ""):
            response = self._upload()
        self.assertEqual(response.status_code, 503)
        self.repo_mock.assert_not_called()

    def test_rejects_oversized_upload(self):
        with patch("backend.api.MAX_GUIDE_IMAGE_BYTES", len(_one_pixel_png()) - 1):
            response = self._upload()
        self.assertEqual(response.status_code, 413)

    def test_duplicate_upload_retry_is_idempotent(self):
        first = self._upload()
        retry = self._upload()

        self.assertEqual(first.status_code, 201)
        self.assertEqual(retry.status_code, 200)
        self.assertEqual(retry.json()["status"], "already_exists")
        self.assertEqual(len(self.store.versions), 1)

    def test_repository_retrieves_screenshot_bytes_and_mime_type(self):
        connection_context = MagicMock()
        connection = connection_context.__enter__.return_value
        cursor_context = MagicMock()
        cursor = cursor_context.__enter__.return_value
        connection.cursor.return_value = cursor_context
        image_data = _one_pixel_png()
        cursor.fetchone.return_value = (
            7,
            3,
            "dashboard.png",
            "image/png",
            "a" * 64,
            image_data,
            None,
        )

        with patch(
            "backend.visual_guide_repository.get_connection",
            return_value=connection_context,
        ):
            result = visual_guide_repository.get_active_screenshot("dashboard")

        self.assertEqual(result["image_data"], image_data)
        self.assertEqual(result["mime_type"], "image/png")
        self.assertEqual(result["version"], 3)

    def test_repository_retrieves_active_deposit_guide_and_screenshot_metadata(self):
        connection_context = MagicMock()
        connection = connection_context.__enter__.return_value
        cursor_context = MagicMock()
        cursor = cursor_context.__enter__.return_value
        connection.cursor.return_value = cursor_context
        cursor.fetchone.return_value = (
            "deposit",
            "Deposit guide",
            "/deposit",
            None,
            None,
            17,
            2,
            "deposit.png",
            "image/png",
            "a" * 64,
            _one_pixel_png(),
            None,
            [{"step_order": 1, "instruction": "Open deposits."}],
        )

        with patch(
            "backend.visual_guide_repository.get_connection",
            return_value=connection_context,
        ):
            result = visual_guide_repository.get_visual_guide("deposit")

        self.assertEqual(result["guide_id"], "deposit")
        self.assertEqual(result["screenshot"]["version"], 2)
        self.assertEqual(result["screenshot"]["mime_type"], "image/png")
        query, parameters = cursor.execute.call_args.args
        self.assertIn("v.is_active", query)
        self.assertEqual(parameters, ("deposit",))

    def test_repository_retrieves_ordered_instruction_highlights(self):
        connection_context = MagicMock()
        connection = connection_context.__enter__.return_value
        cursor_context = MagicMock()
        cursor = cursor_context.__enter__.return_value
        connection.cursor.return_value = cursor_context
        cursor.fetchall.return_value = [
            (1, "Open the dashboard.", 0.1, 0.2, 0.3, 0.4),
            (2, "Review the account summary.", None, None, None, None),
        ]

        with patch(
            "backend.visual_guide_repository.get_connection",
            return_value=connection_context,
        ):
            result = visual_guide_repository.get_guide_steps("dashboard")

        self.assertEqual([step["step_order"] for step in result], [1, 2])
        self.assertEqual(result[0]["highlight_width"], 0.3)
        self.assertIsNone(result[1]["highlight_width"])

    def test_repository_atomically_inserts_version_and_ordered_steps(self):
        connection_context = MagicMock()
        connection = connection_context.__enter__.return_value
        cursor_context = MagicMock()
        cursor = cursor_context.__enter__.return_value
        connection.cursor.return_value = cursor_context
        cursor.fetchone.side_effect = [
            ("dashboard",),
            None,
            None,
            (15,),
        ]
        step_data = [
            {
                "instruction": "Open the dashboard.",
                "highlight_x": 0.1,
                "highlight_y": 0.2,
                "highlight_width": 0.3,
                "highlight_height": 0.4,
            }
        ]

        with patch(
            "backend.visual_guide_repository.get_connection",
            return_value=connection_context,
        ):
            result = self.repository_save(
                guide_id="dashboard",
                title="Dashboard guide",
                route="/dashboard",
                version=1,
                filename="dashboard.png",
                mime_type="image/png",
                sha256="a" * 64,
                image_data=_one_pixel_png(),
                steps=step_data,
            )

        self.assertEqual(result, {"version_id": 15, "created": True})
        connection_context.__exit__.assert_called_once()
        cursor.executemany.assert_called_once()
        inserted_steps = cursor.executemany.call_args.args[1]
        self.assertEqual(inserted_steps[0][1:3], (1, "Open the dashboard."))
        self.assertEqual(inserted_steps[0][3:], (0.1, 0.2, 0.3, 0.4))

    def test_repository_treats_identical_version_retry_as_idempotent(self):
        connection_context = MagicMock()
        connection = connection_context.__enter__.return_value
        cursor_context = MagicMock()
        cursor = cursor_context.__enter__.return_value
        connection.cursor.return_value = cursor_context
        image_data = _one_pixel_png()
        cursor.fetchone.side_effect = [
            ("dashboard",),
            (15, "dashboard.png", "image/png", "a" * 64, image_data),
        ]
        cursor.fetchall.return_value = [
            (1, "Open the dashboard.", 0.1, 0.2, 0.3, 0.4)
        ]
        step_data = [
            {
                "instruction": "Open the dashboard.",
                "highlight_x": 0.1,
                "highlight_y": 0.2,
                "highlight_width": 0.3,
                "highlight_height": 0.4,
            }
        ]

        with patch(
            "backend.visual_guide_repository.get_connection",
            return_value=connection_context,
        ):
            result = self.repository_save(
                guide_id="dashboard",
                title="Dashboard guide",
                route="/dashboard",
                version=1,
                filename="dashboard.png",
                mime_type="image/png",
                sha256="a" * 64,
                image_data=image_data,
                steps=step_data,
            )

        self.assertEqual(result, {"version_id": 15, "created": False})
        cursor.executemany.assert_not_called()
        sql_statements = [call.args[0] for call in cursor.execute.call_args_list]
        self.assertFalse(any("UPDATE visual_guide_versions" in sql for sql in sql_statements))
        self.assertFalse(any("INSERT INTO visual_guide_versions" in sql for sql in sql_statements))


if __name__ == "__main__":
    unittest.main()
