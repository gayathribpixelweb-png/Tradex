import unittest

from backend.crypto_retriever import (
    get_embedding_model,
    get_topic_preferences,
    retrieve_knowledge,
)
from backend.crypto_vector_store import close_pool, init_pool


class TestRetrieval(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        init_pool()
        get_embedding_model()

    @classmethod
    def tearDownClass(cls):
        close_pool()

    def test_topic_aware_single_and_multi_topic(self):
        self.assertIn("bitcoin", get_topic_preferences("How does Bitcoin work?"))
        prefs = get_topic_preferences("difference between spot and futures")
        self.assertIn("cryptocurrency_spot_trading", prefs)
        self.assertIn("margin_and_futures", prefs)

    def test_core_topics_retrieve_dedicated_documents(self):
        expected_top = {
            "What is cryptocurrency?": "introduction_to_cryptocurrency",
            "How does Bitcoin work?": "bitcoin",
            "What is Ethereum?": "ethereum",
            "What are cryptocurrency wallets?": "cryptocurrency_wallets",
            "What are stablecoins?": "stablecoins",
            "What is cryptocurrency mining?": "cryptocurrency_mining",
            "What is spot trading?": "cryptocurrency_spot_trading",
            "What is futures trading?": "margin_and_futures",
            "What is the difference between public and private keys?": "public_and_private_keys",
            "How to spot trade": "tradex_spot_trading",
            "How to trade": "tradex_spot_trading",
            "How to buy Bitcoin": "tradex_spot_trading",
            "How to sell BTC": "tradex_spot_trading",
            "How do I place a spot order?": "tradex_spot_trading",
            "How do I withdraw funds?": "tradex_withdrawals_and_history",
            "How do I deposit funds?": "tradex_deposits",
            "What is KYC?": "kyc_aml_compliance",
        }
        for question, expected_fragment in expected_top.items():
            with self.subTest(question=question):
                results = retrieve_knowledge(question, top_k=4)
                self.assertGreater(len(results), 0)
                titles = [r["title"].lower() for r in results]
                self.assertTrue(
                    any(expected_fragment in t for t in titles[:2]),
                    f"Expected {expected_fragment} in top 2 for {question!r}, got {titles}",
                )

    def test_generic_trade_retrieves_buy_and_sell_steps(self):
        results = retrieve_knowledge("How to trade", top_k=4)
        combined_content = " ".join(result["content"].lower() for result in results)

        self.assertIn("buy process", combined_content)
        self.assertIn("sell process", combined_content)
        self.assertFalse(any("order history displays" in result["content"].lower() for result in results))

    def test_typo_tolerant_retrieval(self):
        misspelled = {
            "wat is cryto currency": "introduction_to_cryptocurrency",
            "how bitcon works": "bitcoin",
            "explian ethreum": "ethereum",
            "wht is blockchian": "blockchain_fundamentals",
            "how to creat crypto walet": "cryptocurrency_wallets",
            "is stable coin safe": "stablecoins",
        }
        for question, expected_fragment in misspelled.items():
            with self.subTest(question=question):
                results = retrieve_knowledge(question, top_k=4)
                self.assertGreater(len(results), 0)
                self.assertIn(expected_fragment, results[0]["title"].lower())

        spot_futures = retrieve_knowledge("diffrence btwn spot and futres", top_k=4)
        titles = [r["title"].lower() for r in spot_futures]
        self.assertTrue(any("spot_trading" in t for t in titles))
        self.assertTrue(any("margin_and_futures" in t for t in titles))

    def test_no_duplicate_chunks(self):
        results = retrieve_knowledge("What is Bitcoin and how does it work?", top_k=5)
        chunk_ids = [r["chunk_id"] for r in results]
        self.assertEqual(len(chunk_ids), len(set(chunk_ids)))

    def test_out_of_domain_filtered_out(self):
        self.assertEqual(retrieve_knowledge("What is the capital of France?", top_k=4), [])
        self.assertEqual(retrieve_knowledge("How to bake a chocolate cake?", top_k=4), [])


if __name__ == "__main__":
    unittest.main()
