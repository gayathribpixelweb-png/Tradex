import json
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient
import psycopg

from backend.api import app, rate_limiter
from backend.visual_guide_matcher import match_visual_guide


class TestVisualGuideMatching(unittest.TestCase):
    def test_maps_each_supported_topic_and_alias(self):
        cases = {
            "Where is the dashboard?": "dashboard",
            "Show the markets": "markets",
            "How do I spot trading?": "spot-trading",
            "How can I buy?": "spot-trading",
            "How can I sell?": "spot-trading",
            "Open my wallet": "wallet",
            "What is my balance?": "wallet",
            "How do I make a deposit?": "deposit",
            "How can I add funds?": "deposit",
            "How do I make a withdrawal?": "withdrawal",
            "How can I withdraw?": "withdrawal",
            "What is KYC?": "kyc",
            "How does identity verification work?": "kyc",
            "Show my orders": "orders",
            "Where is my order history?": "orders",
            "Open my profile": "profile",
            "Where are account settings?": "profile",
            "How do I register for TradeX?": "register",
            "How do I register on TradeX?": "register",
            "How do I create an account?": "register",
            "How do I sign up?": "register",
            "How do I log in to TradeX?": "login",
            "How do I sign in?": "login",
            "How do I use the login page?": "login",
        }
        for question, expected_guide_id in cases.items():
            with self.subTest(question=question):
                self.assertEqual(match_visual_guide(question), expected_guide_id)

    def test_unknown_or_ambiguous_questions_have_no_match(self):
        for question in (
            "",
            "What is Bitcoin?",
            "How do I deposit funds into my wallet?",
            "How do I withdraw from my wallet?",
        ):
            with self.subTest(question=question):
                self.assertIsNone(match_visual_guide(question))


class TestVisualGuideAPI(unittest.TestCase):
    def setUp(self):
        rate_limiter.reset()
        self.client = TestClient(app)
        self.addCleanup(rate_limiter.reset)

    def test_screenshot_endpoint_returns_stored_bytes_and_mime_type(self):
        image_data = b"\x89PNG\r\n\x1a\nstored screenshot"
        with patch(
            "backend.api.visual_guide_repository.get_active_screenshot",
            return_value={"image_data": image_data, "mime_type": "image/png"},
        ) as get_screenshot:
            response = self.client.get("/guides/dashboard/screenshot")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.content, image_data)
        self.assertEqual(response.headers["content-type"], "image/png")
        get_screenshot.assert_called_once_with("dashboard")

    def test_screenshot_endpoint_returns_404_for_missing_guide(self):
        with patch(
            "backend.api.visual_guide_repository.get_active_screenshot",
            return_value=None,
        ):
            response = self.client.get("/guides/not-a-guide/screenshot")

        self.assertEqual(response.status_code, 404)

    def test_chat_adds_guide_metadata_only_when_active_screenshot_exists(self):
        guide = {
            "guide_id": "wallet",
            "title": "Wallet",
            "route": "/wallet",
            "screenshot": {"mime_type": "image/png", "image_data": b"not in JSON"},
            "steps": [{"step_order": 1, "instruction": "Open the wallet."}],
        }
        with patch(
            "backend.api.answer_question",
            return_value={
                "question": "Show my wallet",
                "answer": "Your wallet is available in the app.",
                "sources": [],
            },
        ), patch(
            "backend.api.visual_guide_repository.get_visual_guide",
            return_value=guide,
        ):
            response = self.client.post("/chat", json={"question": "Show my wallet"})

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["visual_guide"]["guide_id"], "wallet")
        self.assertEqual(
            payload["visual_guide"]["screenshot_url"],
            "/guides/wallet/screenshot",
        )
        self.assertEqual(payload["visual_guide"]["mime_type"], "image/png")
        self.assertEqual(payload["visual_guide"]["instructions"], ["Open the wallet."])
        self.assertNotIn("image_data", json.dumps(payload))

    def test_chat_without_guide_preserves_existing_response_shape(self):
        with patch(
            "backend.api.answer_question",
            return_value={
                "question": "Hello!",
                "answer": "Hello!",
                "sources": [],
            },
        ):
            response = self.client.post("/chat", json={"question": "Hello!"})

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.json(),
            {"question": "Hello!", "answer": "Hello!", "sources": []},
        )

    def test_chat_continues_if_optional_guide_lookup_fails(self):
        with patch(
            "backend.api.answer_question",
            return_value={
                "question": "Should I buy Bitcoin?",
                "answer": "I can't recommend whether you should buy or sell.",
                "sources": [],
            },
        ), patch(
            "backend.api.visual_guide_repository.get_visual_guide",
            side_effect=psycopg.OperationalError("database unavailable"),
        ):
            response = self.client.post(
                "/chat",
                json={"question": "Should I buy Bitcoin?"},
            )

        self.assertEqual(response.status_code, 200)
        self.assertNotIn("visual_guide", response.json())
        self.assertIn("can't recommend", response.json()["answer"])

    def test_stream_emits_metadata_event_without_image_bytes(self):
        guide = {
            "guide_id": "dashboard",
            "title": "Dashboard",
            "route": "/dashboard",
            "screenshot": {"mime_type": "image/png", "image_data": b"not in stream"},
            "steps": [{"step_order": 1, "instruction": "Review the dashboard."}],
        }
        with patch(
            "backend.api.answer_question_stream",
            return_value=iter(
                [
                    {"type": "token", "content": "Here is the dashboard."},
                    {"type": "done", "sources": []},
                ]
            ),
        ), patch(
            "backend.api.visual_guide_repository.get_visual_guide",
            return_value=guide,
        ):
            response = self.client.post(
                "/chat/stream",
                json={"question": "Show the dashboard"},
            )

        events = [json.loads(line) for line in response.text.splitlines()]
        self.assertEqual(response.status_code, 200)
        self.assertEqual([event["type"] for event in events], ["guide", "token", "done"])
        self.assertEqual(
            events[0]["guide"]["screenshot_url"],
            "/guides/dashboard/screenshot",
        )
        self.assertNotIn("image_data", response.text)

    def test_deposit_question_matches_and_streams_guide_as_ndjson(self):
        question = "How can I deposit USDT?"
        guide = {
            "guide_id": "deposit",
            "title": "Deposit guide",
            "route": "/deposit",
            "screenshot": {"mime_type": "image/png", "image_data": b"not in stream"},
            "steps": [{"step_order": 1, "instruction": "Open deposits."}],
        }
        self.assertEqual(match_visual_guide(question), "deposit")

        with patch(
            "backend.api.answer_question_stream",
            return_value=iter(
                [
                    {"type": "token", "content": "Open the deposit page."},
                    {"type": "done", "sources": [{"title": "Deposit help"}]},
                ]
            ),
        ), patch(
            "backend.api.visual_guide_repository.get_visual_guide",
            return_value=guide,
        ) as get_guide:
            response = self.client.post("/chat/stream", json={"question": question})

        events = [json.loads(line) for line in response.text.splitlines()]
        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            [event["type"] for event in events],
            ["guide", "token", "done"],
        )
        self.assertEqual(events[0]["guide"]["guide_id"], "deposit")
        self.assertEqual(
            events[0]["guide"]["screenshot_url"],
            "/guides/deposit/screenshot",
        )
        self.assertEqual(events[-1]["sources"], [{"title": "Deposit help"}])
        get_guide.assert_called_once_with("deposit")
        self.assertNotIn("image_data", response.text)

    def test_stream_continues_when_optional_guide_lookup_fails(self):
        with patch(
            "backend.api.answer_question_stream",
            return_value=iter(
                [
                    {"type": "token", "content": "Deposits are available in your account."},
                    {"type": "done", "sources": []},
                ]
            ),
        ), patch(
            "backend.api.visual_guide_repository.get_visual_guide",
            side_effect=RuntimeError("repository unavailable"),
        ), self.assertLogs("crypto_chatbot.api", level="ERROR") as captured:
            response = self.client.post(
                "/chat/stream",
                json={"question": "How can I deposit USDT?"},
            )

        events = [json.loads(line) for line in response.text.splitlines()]
        self.assertEqual([event["type"] for event in events], ["token", "done"])
        self.assertIn("repository unavailable", "\n".join(captured.output))

    def test_registration_and_login_questions_stream_their_guides(self):
        cases = (
            ("How do I register on TradeX?", "register", "/register"),
            ("How do I log in to TradeX?", "login", "/login"),
        )
        screenshots = {}
        repository_rows = []
        for index, (_, guide_id, route) in enumerate(cases, start=1):
            image_data = (
                Path(__file__).resolve().parents[1]
                / "assets"
                / "tradex-guides"
                / "screenshots"
                / f"{guide_id}.png"
            ).read_bytes()
            screenshots[guide_id] = image_data
            sha256 = "a" * 64
            repository_rows.extend(
                [
                    (
                        guide_id,
                        guide_id.title(),
                        route,
                        None,
                        None,
                        index,
                        1,
                        f"{guide_id}.png",
                        "image/png",
                        sha256,
                        image_data,
                        None,
                        [
                            {
                                "step_order": 1,
                                "instruction": f"Open {guide_id}.",
                            }
                        ],
                    ),
                    (
                        index,
                        1,
                        f"{guide_id}.png",
                        "image/png",
                        sha256,
                        image_data,
                        None,
                    ),
                ]
            )

        connection_context = MagicMock()
        connection = connection_context.__enter__.return_value
        cursor_context = MagicMock()
        cursor = cursor_context.__enter__.return_value
        connection.cursor.return_value = cursor_context
        cursor.fetchone.side_effect = repository_rows

        with patch(
            "backend.visual_guide_repository.get_connection",
            return_value=connection_context,
        ):
            for question, guide_id, route in cases:
                with self.subTest(guide_id=guide_id), patch(
                    "backend.api.answer_question_stream",
                    return_value=iter(
                        [
                            {"type": "token", "content": "Here are the steps."},
                            {
                                "type": "done",
                                "sources": [{"title": "TradeX account help"}],
                            },
                        ]
                    ),
                ):
                    response = self.client.post(
                        "/chat/stream",
                        json={"question": question},
                    )

                events = [json.loads(line) for line in response.text.splitlines()]
                self.assertEqual(response.status_code, 200)
                self.assertEqual(
                    [event["type"] for event in events],
                    ["guide", "token", "done"],
                )
                self.assertEqual(events[0]["guide"]["guide_id"], guide_id)
                screenshot_url = events[0]["guide"]["screenshot_url"]
                self.assertEqual(
                    screenshot_url,
                    f"/guides/{guide_id}/screenshot",
                )
                self.assertEqual(
                    events[-1]["sources"],
                    [{"title": "TradeX account help"}],
                )
                self.assertNotIn("image_data", response.text)

                screenshot_response = self.client.get(screenshot_url)
                self.assertEqual(screenshot_response.status_code, 200)
                self.assertEqual(
                    screenshot_response.headers["content-type"],
                    "image/png",
                )
                self.assertEqual(
                    screenshot_response.content,
                    screenshots[guide_id],
                )


if __name__ == "__main__":
    unittest.main()
