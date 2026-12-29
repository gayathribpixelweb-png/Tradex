import unittest
from unittest.mock import patch

from backend.conversation_memory import ConversationMemoryStore, resolve_follow_up_query
from backend.crypto_answer_engine import answer_question, conversation_memory


class TestConversationMemory(unittest.TestCase):
    def test_sessions_are_isolated_and_bounded(self):
        store = ConversationMemoryStore(max_turns_per_session=1)
        store.add_turn("a", "wallet", "wallet", "answer")
        store.add_turn("a", "types", "wallet types", "types answer")
        store.add_turn("b", "Bitcoin", "Bitcoin", "other answer")
        self.assertEqual(len(store.get_history("a")), 1)
        self.assertEqual(store.get_history("a")[0].user_query, "types")
        self.assertEqual(store.get_history("b")[0].user_query, "Bitcoin")

    def test_follow_up_resolves_using_recent_topic(self):
        store = ConversationMemoryStore()
        store.add_turn("a", "What is a cryptocurrency wallet?", "cryptocurrency wallet", "Hot and cold wallets have different tradeoffs.")
        resolved, is_follow_up = resolve_follow_up_query("Which one is safer?", store.get_history("a"))
        self.assertTrue(is_follow_up)
        self.assertIn("cryptocurrency wallet", resolved)

    @patch("backend.crypto_answer_engine.retrieve_knowledge")
    @patch("backend.crypto_answer_engine.generate_answer")
    def test_engine_retrieves_follow_up_with_session_context(self, mock_generate, mock_retrieve):
        conversation_memory.clear_session("follow-up-test")
        mock_retrieve.return_value = [{"content": "Wallets can be hot or cold.", "title": "wallets", "similarity": 0.9}]
        mock_generate.return_value = "Cold wallets are generally less exposed online."
        answer_question("What is a cryptocurrency wallet?", session_id="follow-up-test")
        answer_question("Which one is safer?", session_id="follow-up-test")
        self.assertIn("wallet", mock_retrieve.call_args.args[0] if mock_retrieve.call_args.args else mock_retrieve.call_args.kwargs["query"])
        self.assertTrue(mock_generate.call_args.kwargs["history"])
        conversation_memory.clear_session("follow-up-test")


if __name__ == "__main__":
    unittest.main()
