import unittest
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from backend.crypto_answer_engine import answer_question_stream
from backend.llm_service import (
    SYSTEM_PROMPT,
    check_llm_health,
    generate_answer,
    generate_answer_stream,
)


class TestLLMProviders(unittest.TestCase):
    def setUp(self):
        self.chunks = [
            {
                "title": "Bitcoin",
                "content": "Bitcoin is a decentralized digital currency.",
            }
        ]

    @patch("backend.llm_service._get_gemini_client")
    def test_gemini_non_streaming_uses_flash_and_existing_prompt(self, get_client):
        client = MagicMock()
        client.models.generate_content.return_value.text = "Bitcoin is digital money."
        get_client.return_value = client

        with patch("backend.llm_service.LLM_PROVIDER", "gemini"):
            result = generate_answer("What is Bitcoin?", self.chunks)

        self.assertEqual(result, "Bitcoin is digital money.")
        call = client.models.generate_content.call_args.kwargs
        self.assertEqual(call["model"], "gemini-3.5-flash-lite")
        self.assertIn("CONTEXT:", call["contents"])
        self.assertIn("QUESTION: What is Bitcoin?", call["contents"])
        self.assertEqual(call["config"].system_instruction, SYSTEM_PROMPT)

    @patch("backend.llm_service._get_gemini_client")
    def test_gemini_stream_yields_text_chunks(self, get_client):
        client = MagicMock()
        client.models.generate_content_stream.return_value = [
            SimpleNamespace(text="Bitcoin "),
            SimpleNamespace(text="is digital money."),
        ]
        get_client.return_value = client

        with patch("backend.llm_service.LLM_PROVIDER", "gemini"):
            chunks = list(generate_answer_stream("What is Bitcoin?", self.chunks))

        self.assertEqual(chunks, ["Bitcoin ", "is digital money."])
        call = client.models.generate_content_stream.call_args.kwargs
        self.assertEqual(call["config"].system_instruction, SYSTEM_PROMPT)

    @patch("backend.llm_service.check_ollama_health")
    @patch("backend.llm_service.check_gemini_health", return_value=True)
    def test_health_check_uses_selected_provider(
        self,
        gemini_health,
        ollama_health,
    ):
        with patch("backend.llm_service.LLM_PROVIDER", "gemini"):
            self.assertTrue(check_llm_health())

        gemini_health.assert_called_once()
        ollama_health.assert_not_called()

    @patch("backend.crypto_answer_engine.retrieve_knowledge")
    @patch("backend.crypto_answer_engine.generate_answer_stream")
    def test_answer_stream_event_shape_remains_unchanged(
        self,
        generate_stream,
        retrieve,
    ):
        retrieve.return_value = self.chunks
        generate_stream.return_value = iter(["Bitcoin ", "is digital money."])

        events = list(answer_question_stream("What is Bitcoin?"))

        self.assertEqual(
            events[:2],
            [
                {"type": "token", "content": "Bitcoin "},
                {"type": "token", "content": "is digital money."},
            ],
        )
        self.assertEqual(set(events[-1]), {"type", "sources", "retrieval_ms"})
        self.assertEqual(events[-1]["type"], "done")
        self.assertEqual(
            events[-1]["sources"],
            [
                {
                    "title": "Bitcoin",
                    "category": None,
                    "source_url": None,
                    "similarity": 0.0,
                }
            ],
        )
        self.assertIsInstance(events[-1]["retrieval_ms"], float)


if __name__ == "__main__":
    unittest.main()
