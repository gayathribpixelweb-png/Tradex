import unittest

from backend.query_normalizer import normalize_query


class TestQueryNormalizer(unittest.TestCase):
    def test_prompt_misspelled_examples(self):
        cases = {
            "wat is cryto currency": "what is cryptocurrency",
            "how bitcon works": "how bitcoin works",
            "wht is blockchian": "what is blockchain",
            "explian ethreum": "explain ethereum",
            "how to creat crypto walet": "how to create crypto wallet",
            "diffrence btwn spot and futres": "difference between spot and futures",
            "is stable coin safe": "is stablecoin safe",
        }
        for raw, expected in cases.items():
            with self.subTest(raw=raw):
                self.assertEqual(normalize_query(raw), expected)

    def test_whitespace_casing_and_repeated_chars(self):
        self.assertEqual(normalize_query("  HIII   BITCOINNN!! "), "hi bitcoin")
        self.assertEqual(normalize_query("WHT IS   KYC   &   AML???"), "what is kyc aml")

    def test_empty_and_punctuation_only(self):
        self.assertEqual(normalize_query(""), "")
        self.assertEqual(normalize_query("   "), "")
        self.assertEqual(normalize_query("???!!!"), "")

    def test_preserves_valid_crypto_acronyms(self):
        self.assertEqual(normalize_query("what is kyc and aml"), "what is kyc and aml")
        self.assertEqual(normalize_query("how does btc differ from eth"), "how does btc differ from eth")


if __name__ == "__main__":
    unittest.main()
