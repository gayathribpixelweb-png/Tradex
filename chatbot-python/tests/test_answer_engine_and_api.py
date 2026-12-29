
from concurrent.futures import ThreadPoolExecutor
import json
import time
import unittest
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

from backend.api import app, rate_limiter
from backend.crypto_answer_engine import (
    answer_question,
    answer_question_stream,
    detect_special_intent,
    handle_greeting,
)
from backend.llm_service import (
    NO_CONTEXT_MESSAGE,
    _llm_semaphore,
    build_context,
    generate_answer,
    generate_answer_stream,
)


class TestAnswerEngineAndAPI(unittest.TestCase):

    def test_greetings_and_conversational_messages(self):
        for msg in ["Hi", "Hiii", "Hello!", "thanks", "thx", "Goodbye", "help"]:
            with self.subTest(msg=msg):
                resp = handle_greeting(msg)
                self.assertIsNotNone(resp)

                result = answer_question(msg)
                self.assertEqual(result["sources"], [])
                self.assertEqual(result["answer"], resp)

    @patch("backend.crypto_answer_engine.retrieve_knowledge")
    @patch("backend.crypto_answer_engine.generate_answer")
    def test_investment_question_skips_llm(self, mock_llm, mock_retrieval):
        result = answer_question("Should I buy Bitcoin now?")

        self.assertEqual(result["sources"], [])
        self.assertIn("can't recommend", result["answer"])
        mock_retrieval.assert_not_called()
        mock_llm.assert_not_called()

    @patch("backend.crypto_answer_engine.retrieve_knowledge")
    @patch("backend.crypto_answer_engine.generate_answer_stream")
    def test_streaming_live_price_skips_llm(self, mock_llm, mock_retrieval):
        events = list(
            answer_question_stream("What is the current Bitcoin price?")
        )

        self.assertEqual(events[0]["type"], "token")
        self.assertIn("live", events[0]["content"].lower())
        self.assertEqual(events[-1]["type"], "done")
        self.assertEqual(events[-1]["sources"], [])

        mock_retrieval.assert_not_called()
        mock_llm.assert_not_called()

    @patch("backend.crypto_answer_engine.retrieve_knowledge")
    @patch("backend.crypto_answer_engine.generate_answer_stream")
    def test_streaming_investment_question_skips_llm(
        self,
        mock_llm,
        mock_retrieval,
    ):
        events = list(
            answer_question_stream("Should I buy Bitcoin now?")
        )

        self.assertEqual(events[0]["type"], "token")
        self.assertIn("can't recommend", events[0]["content"])
        self.assertEqual(events[-1]["type"], "done")
        self.assertEqual(events[-1]["sources"], [])

        mock_retrieval.assert_not_called()
        mock_llm.assert_not_called()

    @patch("backend.crypto_answer_engine.retrieve_knowledge", return_value=[])
    def test_missing_knowledge_handling(self, _mock_retrieval):
        result = answer_question("What is a crypto protocol called Zorb?")

        self.assertEqual(result["sources"], [])
        self.assertEqual(result["answer"], NO_CONTEXT_MESSAGE)

    def test_build_context_hides_internal_labels_and_respects_budget(self):
        chunks = [
            {
                "title": "Bitcoin_Knowledge_Base (1).docx",
                "content": "Bitcoin uses proof of work. " * 40,
            },
            {
                "title": "Ethereum_Knowledge_Base.docx",
                "content": "Ethereum supports smart contracts. " * 40,
            },
        ]

        ctx = build_context(chunks, max_chars=800)

        self.assertLessEqual(len(ctx), 850)
        self.assertNotIn(".docx", ctx)
        self.assertNotIn("Source 1", ctx)

    def test_api_health_and_validation(self):
        with TestClient(app) as client:
            home = client.get("/")
            self.assertEqual(home.status_code, 200)

            health = client.get("/health")
            self.assertEqual(health.status_code, 200)
            self.assertEqual(health.json()["status"], "healthy")

            empty_res = client.post("/chat", json={"question": ""})
            self.assertEqual(empty_res.status_code, 422)

            blank_res = client.post("/chat", json={"question": "    "})
            self.assertEqual(blank_res.status_code, 422)

            too_long = client.post(
                "/chat",
                json={"question": "a" * 2001},
            )
            self.assertEqual(too_long.status_code, 422)

    def test_api_chat_and_stream_greeting(self):
        with TestClient(app) as client:
            res = client.post("/chat", json={"question": "Hello!"})
            self.assertEqual(res.status_code, 200)

            data = res.json()
            self.assertIn("Hello", data["answer"])
            self.assertEqual(data["sources"], [])

            stream_res = client.post(
                "/chat/stream",
                json={"question": "thx"},
            )
            self.assertEqual(stream_res.status_code, 200)

            events = [
                json.loads(line)
                for line in stream_res.text.strip().splitlines()
            ]

            self.assertEqual(events[0]["type"], "token")
            self.assertEqual(events[-1]["type"], "done")

    def test_api_error_handling_hides_internal_details(self):
        with TestClient(app) as client:
            with patch(
                "backend.api.answer_question",
                side_effect=RuntimeError("secret db password"),
            ):
                res = client.post(
                    "/chat",
                    json={"question": "What is Bitcoin?"},
                )

                self.assertEqual(res.status_code, 500)
                self.assertNotIn("secret db password", res.text)
                self.assertEqual(
                    res.json()["detail"],
                    "Unable to generate an answer. Please try again.",
                )

    @patch("backend.crypto_answer_engine.retrieve_knowledge")
    @patch("backend.crypto_answer_engine.generate_answer")
    def test_live_price_question_skips_llm(self, mock_llm, mock_retrieval):
        result = answer_question("What is the current Bitcoin price?")

        self.assertEqual(result["sources"], [])
        self.assertIn("live", result["answer"].lower())
        mock_retrieval.assert_not_called()
        mock_llm.assert_not_called()

    @patch("backend.crypto_answer_engine.retrieve_knowledge")
    @patch("backend.crypto_answer_engine.generate_answer")
    def test_educational_price_question_uses_rag(
        self,
        mock_llm,
        mock_retrieval,
    ):
        mock_retrieval.return_value = [
            {
                "title": "Cryptocurrency_Price_Analysis",
                "category": "general",
                "content": (
                    "Market demand and supply affect cryptocurrency prices."
                ),
                "similarity": 0.9,
            }
        ]

        mock_llm.return_value = (
            "Supply and demand affect cryptocurrency prices."
        )

        result = answer_question("What factors affect Bitcoin prices?")

        mock_retrieval.assert_called_once()
        mock_llm.assert_called_once()
        self.assertIn("Supply and demand", result["answer"])

    def test_price_prediction_and_educational_intent_boundaries(self):
        for q in [
            "Will Bitcoin reach $200,000 this year?",
            "Which cryptocurrency will give me 100x returns?",
            "What is the current market cap of Bitcoin right now?",
        ]:
            with self.subTest(blocked=q):
                self.assertIsNotNone(detect_special_intent(q))

        for q in [
            "What is cryptocurrency price analysis?",
            "What is market capitalization in crypto?",
            "Why is trading volume important?",
            "What factors affect Bitcoin prices?",
        ]:
            with self.subTest(allowed=q):
                self.assertIsNone(detect_special_intent(q))

    def test_rate_limiter_enforces_429(self):
        rate_limiter.reset()
        original_max = rate_limiter.max_requests
        rate_limiter.max_requests = 2
        try:
            with TestClient(app) as client:
                r1 = client.post("/chat", json={"question": "Hi"})
                r2 = client.post("/chat", json={"question": "Hello"})
                r3 = client.post("/chat", json={"question": "Hey"})
                self.assertEqual(r1.status_code, 200)
                self.assertEqual(r2.status_code, 200)
                self.assertEqual(r3.status_code, 429)
                self.assertIn("Retry-After", r3.headers)
        finally:
            rate_limiter.max_requests = original_max
            rate_limiter.reset()

    def test_stream_cancellation_releases_semaphore(self):
        fake_response = MagicMock()
        fake_response.raise_for_status.return_value = None
        fake_response.iter_lines.return_value = iter([
            json.dumps({"response": "Hello", "done": False}),
            json.dumps({"response": " world", "done": True}),
        ])
        fake_cm = MagicMock()
        fake_cm.__enter__.return_value = fake_response
        fake_cm.__exit__.return_value = False

        chunks = [{"content": "Bitcoin is a decentralized digital currency."}]
        with patch("backend.llm_service.LLM_PROVIDER", "ollama"), patch(
            "backend.llm_service._http_client.stream",
            return_value=fake_cm,
        ):
            gen = generate_answer_stream("What is Bitcoin?", chunks)
            first = next(gen)
            self.assertEqual(first, "Hello")
            gen.close()

        # Semaphore must be released after early stream close
        acquired = _llm_semaphore.acquire(blocking=False)
        self.assertTrue(acquired)
        _llm_semaphore.release()

    def test_concurrent_llm_calls_serialize_safely(self):
        def fake_post(*_args, **_kwargs):
            time.sleep(0.05)
            resp = MagicMock()
            resp.raise_for_status.return_value = None
            resp.json.return_value = {"response": "OK"}
            return resp

        chunks = [{"content": "Bitcoin is a decentralized digital currency."}]
        with patch("backend.llm_service.LLM_PROVIDER", "ollama"), patch(
            "backend.llm_service._http_client.post",
            side_effect=fake_post,
        ):
            with ThreadPoolExecutor(max_workers=4) as pool:
                futures = [
                    pool.submit(generate_answer, "What is Bitcoin?", chunks)
                    for _ in range(4)
                ]
                results = [f.result(timeout=5) for f in futures]
        self.assertEqual(results, ["OK", "OK", "OK", "OK"])


if __name__ == "__main__":
    unittest.main()
