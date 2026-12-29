"""
Lightweight, deterministic query normalization for cryptocurrency chatbot.

Handles:
- Extra whitespace, casing, and punctuation noise
- Repeated characters (e.g., "hiii" -> "hi", "bitcoinnn" -> "bitcoin")
- Common SMS/chat abbreviations ("wat" -> "what", "btwn" -> "between")
- Compound term normalization ("crypto currency" -> "cryptocurrency")
- Domain-specific typo correction and bounded fuzzy matching
"""

import difflib
import re


# Abbreviations and informal shorthand -> standard words
ABBREVIATIONS: dict[str, str] = {
    "wat": "what",
    "wht": "what",
    "wh": "what",
    "hw": "how",
    "y": "why",
    "btwn": "between",
    "btw": "between",
    "diff": "difference",
    "diffrence": "difference",
    "diference": "difference",
    "differnce": "difference",
    "difrence": "difference",
    "explian": "explain",
    "explan": "explain",
    "xplain": "explain",
    "pls": "please",
    "plz": "please",
    "abt": "about",
    "info": "information",
    "u": "you",
    "r": "are",
    "ur": "your",
    "creat": "create",
    "crate": "create",
    "mak": "make",
    "thx": "thanks",
    "ty": "thank you",
    "thnx": "thanks",
    "tnx": "thanks",
    "gn": "good night",
    "gm": "good morning",
}

# Explicit high-frequency crypto & question typos -> canonical forms
TYPO_MAP: dict[str, str] = {
    "cryto": "crypto",
    "cypto": "crypto",
    "cripto": "crypto",
    "crpto": "crypto",
    "cryptocurrncy": "cryptocurrency",
    "cryptocurreny": "cryptocurrency",
    "cryptocurency": "cryptocurrency",
    "criptocurrency": "cryptocurrency",
    "cryptocurrecy": "cryptocurrency",
    "currecy": "currency",
    "curency": "currency",
    "currncy": "currency",
    "bitcon": "bitcoin",
    "btcoin": "bitcoin",
    "bitcion": "bitcoin",
    "bitocin": "bitcoin",
    "bitcoinn": "bitcoin",
    "ethreum": "ethereum",
    "etherum": "ethereum",
    "etheream": "ethereum",
    "etherium": "ethereum",
    "ethereun": "ethereum",
    "blockchian": "blockchain",
    "blokchain": "blockchain",
    "blockcain": "blockchain",
    "blochain": "blockchain",
    "blockchin": "blockchain",
    "walet": "wallet",
    "wallett": "wallet",
    "walets": "wallets",
    "futres": "futures",
    "futurs": "futures",
    "futuers": "futures",
    "future": "futures",
    "stablcoin": "stablecoin",
    "stablecion": "stablecoin",
    "stabelcoin": "stablecoin",
    "stablcoins": "stablecoins",
    "stablecions": "stablecoins",
    "minning": "mining",
    "minig": "mining",
    "mning": "mining",
    "tradng": "trading",
    "tarding": "trading",
    "trding": "trading",
    "trdae": "trade",
    "mragin": "margin",
    "margn": "margin",
    "levarage": "leverage",
    "leverege": "leverage",
    "privte": "private",
    "privat": "private",
    "pubic": "public",
    "publc": "public",
    "pubilc": "public",
    "keeys": "keys",
    "kys": "keys",
    "complince": "compliance",
    "complaince": "compliance",
    "scalabilty": "scalability",
    "scalibility": "scalability",
    "decentralisd": "decentralized",
    "decentralizd": "decentralized",
    "transacion": "transaction",
    "transacton": "transaction",
    "trnsaction": "transaction",
    "exchnge": "exchange",
    "exchage": "exchange",
    "volum": "volume",
    "volme": "volume",
    "captalization": "capitalization",
    "capitalisation": "capitalization",
    "anlysis": "analysis",
    "analisis": "analysis",
    "analys": "analysis",
    "safty": "safety",
    "securty": "security",
    "securtiy": "security",
    "workss": "works",
    "wrk": "work",
    "wrks": "works",
    "tradx": "tradex",
    "tradexx": "tradex",
}

# Multi-word compounds that should be joined for cleaner retrieval
COMPOUND_REPLACEMENTS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"\btrade\s+x\b"), "tradex"),
    (re.compile(r"\bcrypto\s+currency\b"), "cryptocurrency"),
    (re.compile(r"\bcrypto\s+currencies\b"), "cryptocurrencies"),
    (re.compile(r"\bblock\s+chain\b"), "blockchain"),
    (re.compile(r"\bbit\s+coin\b"), "bitcoin"),
    (re.compile(r"\bstable\s+coin\b"), "stablecoin"),
    (re.compile(r"\bstable\s+coins\b"), "stablecoins"),
    (re.compile(r"\bsmart\s+contract\b"), "smart contract"),
    (re.compile(r"\bmarket\s+cap\b"), "market capitalization"),
]

# Domain vocabulary for bounded fuzzy matching when a word is unknown
DOMAIN_VOCAB: tuple[str, ...] = (
    "cryptocurrency",
    "cryptocurrencies",
    "bitcoin",
    "ethereum",
    "blockchain",
    "wallet",
    "wallets",
    "stablecoin",
    "stablecoins",
    "mining",
    "trading",
    "futures",
    "margin",
    "leverage",
    "spot",
    "private",
    "public",
    "keys",
    "seed",
    "phrase",
    "transaction",
    "transactions",
    "decentralized",
    "scalability",
    "compliance",
    "verification",
    "capitalization",
    "volume",
    "analysis",
    "exchange",
    "security",
    "difference",
    "between",
    "explain",
    "create",
    "works",
    "trade",
    "tradex",
)

# Common English words that must never be fuzzy-replaced by domain terms
SAFE_STOPWORDS: set[str] = {
    "what", "when", "where", "which", "who", "whom", "whose", "why", "how",
    "is", "are", "was", "were", "be", "been", "being", "am",
    "do", "does", "did", "done", "doing",
    "can", "could", "will", "would", "shall", "should", "may", "might", "must",
    "have", "has", "had", "having",
    "the", "a", "an", "and", "or", "but", "if", "then", "else",
    "in", "on", "at", "to", "for", "of", "with", "by", "from", "as", "into",
    "about", "between", "through", "during", "before", "after",
    "it", "its", "this", "that", "these", "those", "they", "them", "their",
    "we", "our", "you", "your", "i", "me", "my",
    "safe", "good", "bad", "best", "risk", "risky", "use", "used", "using",
    "make", "makes", "get", "give", "need", "want", "know", "tell", "mean",
    "work", "works", "price", "cost", "fee", "fees", "buy", "sell", "hold",
    "trade",
    "kyc", "aml", "btc", "eth", "usdt", "usdc", "rsi", "macd", "nft", "defi",
    "pow", "pos", "dao", "dex", "cex", "faq", "faqs", "api",
}


def _collapse_repeated_chars(token: str) -> str:
    """Collapse 3+ repeated characters to 1, and reduce obvious trailing doubles."""
    return re.sub(r"(.)\1{2,}", r"\1", token)


def normalize_query(query: str) -> str:
    """
    Normalize a user query to tolerate spelling mistakes, abbreviations,
    repeated characters, extra whitespace, and missing punctuation.

    Preserves the user's intended meaning and never calls an LLM.
    """
    if not query or not query.strip():
        return ""

    # Lowercase and strip punctuation except apostrophes/hyphens inside words
    text = query.lower().strip()
    text = re.sub(r"[^\w\s'-]", " ", text)
    text = re.sub(r"['-]+", " ", text)
    text = " ".join(text.split())

    if not text:
        return ""

    tokens = text.split()
    normalized_tokens: list[str] = []

    for raw_token in tokens:
        token = _collapse_repeated_chars(raw_token)

        if token in ABBREVIATIONS:
            normalized_tokens.extend(ABBREVIATIONS[token].split())
            continue

        if token in TYPO_MAP:
            normalized_tokens.append(TYPO_MAP[token])
            continue

        if token in SAFE_STOPWORDS or token in DOMAIN_VOCAB or len(token) <= 4 or token.isdigit():
            normalized_tokens.append(token)
            continue

        # Bounded fuzzy match against domain vocabulary for longer misspelled words
        matches = difflib.get_close_matches(token, DOMAIN_VOCAB, n=1, cutoff=0.78)
        if matches:
            normalized_tokens.append(matches[0])
        else:
            normalized_tokens.append(token)

    result = " ".join(normalized_tokens)

    for pattern, replacement in COMPOUND_REPLACEMENTS:
        result = pattern.sub(replacement, result)

    return " ".join(result.split())
