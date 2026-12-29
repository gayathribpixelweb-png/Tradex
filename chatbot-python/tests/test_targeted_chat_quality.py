import unittest
from unittest.mock import patch

from backend.conversation_memory import ConversationMemoryStore, resolve_follow_up_query
from backend.crypto_answer_engine import (
    OUT_OF_SCOPE_MESSAGE,
    TRADEX_OVERVIEW_MESSAGE,
    answer_question,
    answer_question_stream,
)
from backend.crypto_retriever import (
    classify_query_intent,
    get_topic_preferences,
    retrieve_knowledge,
)
from backend.llm_service import NO_CONTEXT_MESSAGE, SYSTEM_PROMPT
from backend.query_normalizer import normalize_query


def search_result(chunk_id, source_id, title, content, similarity=0.9):
    return {
        "chunk_id": chunk_id,
        "source_id": source_id,
        "chunk_index": 0,
        "content": content,
        "title": title,
        "category": "general",
        "source_type": "document",
        "source_url": None,
        "similarity": similarity,
    }


class TestTargetedChatQuality(unittest.TestCase):
    def test_algorithm_follow_up_resolves_subject_not_old_answer(self):
        history = ConversationMemoryStore()
        history.add_turn(
            "s",
            "what is cryptocurrency",
            "what is cryptocurrency",
            "Cryptocurrency is a digital asset secured by cryptography.",
        )

        resolved, is_follow_up = resolve_follow_up_query(
            "what kind of algorithms", history.get_history("s")
        )

        self.assertTrue(is_follow_up)
        self.assertEqual(resolved, "cryptographic algorithms used in cryptocurrency")
        preferences = get_topic_preferences(resolved)
        self.assertIn("public_and_private_keys", preferences)
        self.assertIn("blockchain_fundamentals", preferences)

    def test_algorithm_retrieval_prefers_supported_algorithm_documents(self):
        results = [
            search_result(1, 1, "public_and_private_keys", "Hash functions and digital signatures."),
            search_result(2, 2, "blockchain_fundamentals", "SHA-256 and public-key cryptography."),
            search_result(3, 3, "cryptocurrency_mining", "Bitcoin mining repeatedly computes SHA-256."),
            search_result(4, 4, "introduction_to_cryptocurrency", "A general introduction."),
            search_result(5, 5, "stablecoins", "Unrelated stablecoin content."),
        ]
        with patch("backend.crypto_retriever.create_query_embedding", return_value=[0.0] * 384), patch(
            "backend.crypto_retriever.search_similar", return_value=results
        ):
            retrieved = retrieve_knowledge("cryptographic algorithms used in cryptocurrency", top_k=4)

        titles = {item["title"] for item in retrieved}
        self.assertTrue({"public_and_private_keys", "blockchain_fundamentals", "cryptocurrency_mining"}.issubset(titles))
        self.assertNotIn("introduction_to_cryptocurrency", titles)
        self.assertNotIn("stablecoins", titles)

    @patch("backend.crypto_answer_engine.retrieve_knowledge")
    @patch("backend.crypto_answer_engine.generate_answer")
    def test_algorithm_follow_up_omits_prior_answer_from_llm_history(self, mock_generate, mock_retrieve):
        from backend.crypto_answer_engine import conversation_memory

        session_id = "algorithm-repeat-regression"
        conversation_memory.clear_session(session_id)
        mock_retrieve.return_value = [{
            "title": "blockchain_fundamentals",
            "content": "SHA-256 is a one-way cryptographic hash function used by Bitcoin.",
            "similarity": 0.9,
        }]
        mock_generate.return_value = "Bitcoin uses SHA-256 hashing for Proof-of-Work."

        answer_question("What is cryptocurrency?", session_id=session_id)
        answer_question("What kind of algorithms?", session_id=session_id)

        self.assertEqual(mock_generate.call_args.kwargs["question"], "cryptographic algorithms used in cryptocurrency")
        self.assertEqual(mock_generate.call_args.kwargs["history"], "")
        conversation_memory.clear_session(session_id)

    def test_tradex_standalone_returns_concise_supported_overview_without_retrieval(self):
        with patch("backend.crypto_answer_engine.retrieve_knowledge") as retrieval:
            result = answer_question("TradeX?")
        retrieval.assert_not_called()
        self.assertEqual(result["answer"], TRADEX_OVERVIEW_MESSAGE)
        self.assertLess(len(result["answer"].split()), 40)

        events = list(answer_question_stream("TradeX?"))
        self.assertEqual(events[0]["content"], TRADEX_OVERVIEW_MESSAGE)
        self.assertEqual(events[-1]["type"], "done")

    def test_delayed_kyc_retrieval_excludes_login_and_password_documents(self):
        results = [
            search_result(
                1,
                1,
                "tradex_account_management",
                "KYC status is reviewed by an administrator. Rejected applications require correcting the submitted information.",
            ),
            search_result(
                2,
                2,
                "kyc_aml_compliance",
                "Q6. Why is my KYC verification taking so long or being rejected? Contact the provider through its official support channel. Processing times differ between providers.",
            ),
            search_result(3, 3, "tradex_security", "Login cooldown and password security instructions."),
            search_result(4, 4, "tradex_account_management", "Login requires an email and password."),
            search_result(5, 5, "kyc_aml_compliance", "General KYC definitions without delayed-application guidance."),
        ]
        with patch("backend.crypto_retriever.create_query_embedding", return_value=[0.0] * 384), patch(
            "backend.crypto_retriever.search_similar", return_value=results
        ):
            retrieved = retrieve_knowledge("what can i do if KYC is not approved for long time", top_k=4)

        titles = {item["title"] for item in retrieved}
        self.assertIn("tradex_account_management", titles)
        self.assertIn("kyc_aml_compliance", titles)
        self.assertNotIn("tradex_security", titles)
        self.assertTrue(all("login cooldown" not in item["content"].lower() for item in retrieved))
        self.assertTrue(any("processing times differ between providers" in item["content"].lower() for item in retrieved))

    def test_trusted_identity_and_targeted_answer_guidance(self):
        self.assertIn("You are TradeX AI Assistant", SYSTEM_PROMPT)
        self.assertIn('For "how to" questions, provide numbered steps', SYSTEM_PROMPT)
        self.assertIn("Never invent buttons, order types, fees, limits", SYSTEM_PROMPT)
        self.assertIn("integrated into the TradeX website", SYSTEM_PROMPT)
        self.assertIn("Keep registration, email verification, login, KYC review", SYSTEM_PROMPT)
        self.assertIn("do not infer redirects, route guards, permissions", SYSTEM_PROMPT)
        self.assertIn("Describe deposits and withdrawals as simulated", SYSTEM_PROMPT)
        self.assertIn("I don't have the specific details for that feature yet.", SYSTEM_PROMPT)
        self.assertIn(OUT_OF_SCOPE_MESSAGE, SYSTEM_PROMPT)
        history = ConversationMemoryStore()
        history.add_turn("s", "what is cryptocurrency", "what is cryptocurrency", "An answer.")
        resolved, is_follow_up = resolve_follow_up_query(
            "what kind of website i this", history.get_history("s")
        )
        self.assertFalse(is_follow_up)
        self.assertEqual(resolved, "what kind of website i this")
        self.assertIn("You are TradeX AI Assistant", SYSTEM_PROMPT)
        self.assertIn("distinguish one-way hash functions from public-key cryptography and digital signatures", SYSTEM_PROMPT)
        self.assertIn("name SHA-256 and Keccak-256 as hash examples", SYSTEM_PROMPT)
        self.assertIn("Do not call signatures hash algorithms", SYSTEM_PROMPT)
        self.assertIn("provide only steps explicitly supported by retrieved context", SYSTEM_PROMPT)
        self.assertIn("Do not assume processing times", SYSTEM_PROMPT)

    def test_trade_normalization_and_intent_specific_preferences(self):
        self.assertEqual(normalize_query("How to trade"), "how to trade")
        self.assertEqual(normalize_query("How to trdae"), "how to trade")

        expectations = {
            "how to spot trade": ("spot_trading_instructions", "tradex_spot_trading"),
            "how to trade": ("spot_trading_instructions", "tradex_spot_trading"),
            "how to buy bitcoin": ("buy_instructions", "tradex_spot_trading"),
            "how to sell BTC": ("sell_instructions", "tradex_spot_trading"),
            "how do I place a spot order": ("spot_order_instructions", "tradex_spot_trading"),
            "what is spot trading": ("spot_definition", "cryptocurrency_spot_trading"),
            "how do I withdraw funds": ("withdrawal_instructions", "tradex_withdrawals_and_history"),
            "how do I deposit funds": ("deposit_instructions", "tradex_deposits"),
            "what is KYC": ("kyc_definition", "kyc_aml_compliance"),
        }
        for question, (intent, preferred_document) in expectations.items():
            with self.subTest(question=question):
                self.assertEqual(classify_query_intent(question), intent)
                self.assertIn(preferred_document, get_topic_preferences(question))

    def test_unbranded_website_workflow_questions_prioritize_master_source(self):
        questions = [
            "What happens after registration?",
            "Where will I go after my first login?",
            "Can I access the dashboard without KYC?",
            "Can I view markets before KYC?",
            "How do I log out?",
        ]
        for question in questions:
            with self.subTest(question=question):
                self.assertNotEqual(classify_query_intent(question), "out_of_scope")
                self.assertEqual(
                    get_topic_preferences(question)[0],
                    "tradex_complete_user_workflow",
                )

        educational = "What are cryptocurrency wallets?"
        self.assertNotIn(
            "tradex_complete_user_workflow",
            get_topic_preferences(educational),
        )
        self.assertIn("cryptocurrency_wallets", get_topic_preferences(educational))

    def test_master_workflow_ranks_a_lower_similarity_result_ahead_of_legacy_source(self):
        results = [
            search_result(
                1,
                1,
                "TradeX_Account_Management.docx",
                "Registration details from an older TradeX guide.",
                0.94,
            ),
            search_result(
                2,
                2,
                "TradeX_Complete_User_Workflow.docx",
                "Master workflow section: registration and email verification.",
                0.72,
            ),
        ]
        with patch(
            "backend.crypto_retriever.create_query_embedding",
            return_value=[0.0] * 384,
        ), patch("backend.crypto_retriever.search_similar", return_value=results):
            retrieved = retrieve_knowledge("What happens after registration?", top_k=2)

        self.assertEqual(
            retrieved[0]["title"],
            "TradeX_Complete_User_Workflow.docx",
        )

    def test_generic_wallet_and_plural_key_questions_remain_in_scope(self):
        wallet_preferences = get_topic_preferences("What are cryptocurrency wallets?")
        key_question = "What is the difference between public and private keys?"

        self.assertIn("cryptocurrency_wallets", wallet_preferences)
        self.assertNotEqual(classify_query_intent(key_question), "out_of_scope")
        self.assertIn("public_and_private_keys", get_topic_preferences(key_question))

    def test_targeted_retrieval_excludes_unrelated_chunks_and_duplicate_sources(self):
        results = [
            search_result(1, 1, "tradex_account_management", "Register and verify an account.", 0.94),
            search_result(2, 2, "tradex_spot_trading.docx", "Spot instructions: select a market and choose buy or sell.", 0.70),
            search_result(3, 2, "tradex_spot_trading.docx", "Spot instructions: enter the supported price and quantity details.", 0.68),
            search_result(4, 2, "tradex_spot_trading.docx", "Spot instructions: review the entered details before submitting.", 0.66),
            search_result(5, 3, "tradex_spot_trading (1).docx", "Duplicate copied spot instructions from a second source.", 0.65),
            search_result(6, 4, "tradex_wallet_management", "Wallet balances and withdrawals.", 0.91),
        ]
        with patch("backend.crypto_retriever.create_query_embedding", return_value=[0.0] * 384), patch(
            "backend.crypto_retriever.search_similar", return_value=results
        ):
            retrieved = retrieve_knowledge("how to buy bitcoin", top_k=4)

        self.assertGreaterEqual(len(retrieved), 2)
        self.assertTrue(all("tradex_spot_trading" in item["title"].lower() for item in retrieved))
        self.assertFalse(any("(1)" in item["title"] for item in retrieved))

    def test_spot_order_query_expands_using_supported_order_terms(self):
        results = [
            search_result(1, 1, "tradex_spot_trading", "To place a sell order; confirm order type.", 0.70),
            search_result(2, 1, "tradex_spot_trading", "Buy Process: select the Buy option, enter price and quantity.", 0.60),
        ]
        with patch(
            "backend.crypto_retriever.create_query_embedding",
            return_value=[0.0] * 384,
        ) as embed, patch(
            "backend.crypto_retriever.search_similar",
            return_value=results,
        ):
            retrieved = retrieve_knowledge("how do I place a spot order", top_k=2)

        embed.assert_called_once_with(
            "how do i place a spot order buy sell trading pair price quantity submit"
        )
        self.assertIn("Buy Process", retrieved[0]["content"])

    def test_generic_trade_retrieval_includes_buy_and_sell_processes(self):
        results = [
            search_result(1, 1, "tradex_spot_trading", "Buy Process: select the Buy option and enter quantity.", 0.62),
            search_result(2, 1, "tradex_spot_trading", "Sell Process: select the Sell option and enter quantity.", 0.60),
            search_result(3, 1, "tradex_spot_trading", "Order history shows submitted orders.", 0.70),
        ]
        with patch(
            "backend.crypto_retriever.create_query_embedding",
            return_value=[0.0] * 384,
        ) as embed, patch(
            "backend.crypto_retriever.search_similar",
            return_value=results,
        ):
            retrieved = retrieve_knowledge("how to trade", top_k=2)

        embed.assert_called_once_with(
            "how to trade buy sell trading pair price quantity"
        )
        self.assertTrue(any("Buy Process" in item["content"] for item in retrieved))
        self.assertTrue(any("Sell Process" in item["content"] for item in retrieved))

    def test_definition_intent_ranks_the_definition_chunk_first(self):
        results = [
            search_result(1, 1, "kyc_aml_compliance", "KYC scams and recovery phrase safety information.", 0.70),
            search_result(2, 1, "kyc_aml_compliance", "KYC in cryptocurrency means identifying and verifying a customer.", 0.62),
        ]
        with patch(
            "backend.crypto_retriever.create_query_embedding",
            return_value=[0.0] * 384,
        ), patch("backend.crypto_retriever.search_similar", return_value=results):
            retrieved = retrieve_knowledge("what is KYC", top_k=2)

        self.assertIn("KYC in cryptocurrency means", retrieved[0]["content"])

    def test_short_standalone_query_does_not_inherit_history(self):
        history = ConversationMemoryStore()
        history.add_turn("s", "what is bitcoin", "what is bitcoin", "Bitcoin is a cryptocurrency.")

        resolved, is_follow_up = resolve_follow_up_query(
            "price today", history.get_history("s")
        )

        self.assertFalse(is_follow_up)
        self.assertEqual(resolved, "price today")

    def test_out_of_scope_and_identity_bypass_retrieval(self):
        with patch("backend.crypto_answer_engine.retrieve_knowledge") as retrieval, patch(
            "backend.crypto_answer_engine.generate_answer_stream"
        ) as generation:
            events = list(answer_question_stream("what is the weather today"))
            identity_events = list(answer_question_stream("what is your name"))

        retrieval.assert_not_called()
        generation.assert_not_called()
        self.assertEqual(events[0], {"type": "token", "content": OUT_OF_SCOPE_MESSAGE})
        self.assertEqual(events[-1], {"type": "done", "sources": []})
        self.assertIn("TradeX AI Assistant", identity_events[0]["content"])

    def test_relevant_missing_information_uses_feature_fallback(self):
        with patch("backend.crypto_answer_engine.retrieve_knowledge", return_value=[]), patch(
            "backend.crypto_answer_engine.generate_answer_stream",
            return_value=iter([NO_CONTEXT_MESSAGE]),
        ) as generation:
            events = list(answer_question_stream("what is this cryptocurrency algorithm"))

        generation.assert_called_once()
        self.assertEqual(events[0], {"type": "token", "content": NO_CONTEXT_MESSAGE})
        self.assertNotEqual(events[0]["content"], OUT_OF_SCOPE_MESSAGE)

    @patch("backend.crypto_answer_engine.retrieve_knowledge")
    @patch("backend.crypto_answer_engine.generate_answer")
    def test_fresh_question_does_not_send_old_topic_as_prompt_history(self, mock_generate, mock_retrieve):
        from backend.crypto_answer_engine import conversation_memory

        session_id = "fresh-topic-history-regression"
        conversation_memory.clear_session(session_id)
        mock_retrieve.return_value = [{
            "title": "tradex_withdrawals_and_history",
            "content": "Withdrawal steps are documented.",
            "similarity": 0.9,
        }]
        mock_generate.return_value = "Use the documented withdrawal instructions."

        answer_question("what is bitcoin", session_id=session_id)
        answer_question("how do I withdraw funds", session_id=session_id)

        self.assertEqual(mock_generate.call_args.kwargs["history"], "")
        conversation_memory.clear_session(session_id)


if __name__ == "__main__":
    unittest.main()
