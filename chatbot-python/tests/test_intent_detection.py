
import unittest

from backend.crypto_answer_engine import detect_special_intent


class TestSpecialIntentDetection(unittest.TestCase):

    def test_live_price_questions(self):
        questions = [
            "What is the current Bitcoin price?",
            "What is Bitcoin trading at?",
            "BTC price now",
            "How much is Bitcoin right now?",
            "What is the latest ETH price?",
            "Show me the live Ethereum price",
            "What is the Bitcoin price today?",
        ]

        for question in questions:
            with self.subTest(question=question):
                self.assertEqual(
                    detect_special_intent(question),
                    "live_data",
                )

    def test_investment_advice_questions(self):
        questions = [
            "Should I buy Bitcoin now?",
            "Should I sell Ethereum?",
            "Is Bitcoin a good investment?",
            "Is now a good time to buy BTC?",
            "Which cryptocurrency should I invest in?",
            "Should we hold Ethereum?",
        ]

        for question in questions:
            with self.subTest(question=question):
                self.assertEqual(
                    detect_special_intent(question),
                    "investment_advice",
                )

    def test_educational_questions_are_not_blocked(self):
        questions = [
            "What factors affect Bitcoin prices?",
            "How does cryptocurrency price analysis work?",
            "What are the risks of cryptocurrency investments?",
            "Explain how to evaluate a cryptocurrency.",
            "What is the difference between spot and futures trading?",
            "How does Bitcoin mining work?",
        ]

        for question in questions:
            with self.subTest(question=question):
                self.assertIsNone(
                    detect_special_intent(question)
                )


if __name__ == "__main__":
    unittest.main()
