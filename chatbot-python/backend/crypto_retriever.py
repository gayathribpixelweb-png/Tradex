
import logging
import re
import threading

from sentence_transformers import SentenceTransformer

from backend.config import EMBEDDING_MODEL_PATH
from backend.crypto_vector_store import search_similar
from backend.query_normalizer import normalize_query


logger = logging.getLogger(__name__)

_embedding_model = None
_model_lock = threading.Lock()


# ============================================================
# TRADEX DOCUMENT TOPIC RULES
# ============================================================

MASTER_WORKFLOW_DOCUMENT = "tradex_complete_user_workflow"

TRADEX_TOPIC_RULES: list[tuple[list[str], list[str]]] = [
    (
        [
            "security",
            "2fa",
            "two factor",
            "two-factor",
            "password",
            "login",
            "log in",
            "sign in",
            "protect",
            "phishing",
        ],
        ["tradex_security"],
    ),
    (
        [
            "deposit",
            "deposits",
            "demo deposit",
            "demo mode",
            "funding",
            "add funds",
            "add money",
        ],
        ["tradex_deposits"],
    ),
    (
        [
            "withdraw",
            "withdrawal",
            "withdrawals",
            "withdrawal history",
            "cash out",
        ],
        ["tradex_withdrawals_and_history"],
    ),
    (
        [
            "wallet",
            "wallets",
            "balance",
            "balances",
            "available balance",
            "locked balance",
        ],
        ["tradex_wallet_management"],
    ),
    (
        [
            "order",
            "orders",
            "order book",
            "limit order",
            "market order",
            "cancel order",
            "order history",
            "recent trades",
        ],
        ["tradex_order_management"],
    ),
    (
        [
            "spot",
            "spot trading",
            "buy",
            "sell",
            "trade",
            "trading",
            "place an order",
        ],
        ["tradex_spot_trading"],
    ),
    (
        [
            "account",
            "register",
            "registration",
            "sign up",
            "signup",
            "otp",
            "kyc",
            "verification",
            "verify account",
            "identity verification",
            "profile",
        ],
        ["tradex_account_management"],
    ),
    (
        [
            "market",
            "markets",
            "trading pair",
            "trading pairs",
            "pair",
            "cryptocurrency market",
        ],
        ["tradex_cryptocurrency_markets"],
    ),
]


# Terms that indicate a TradeX-specific support question
# even when the user does not explicitly mention TradeX.
TRADEX_SUPPORT_TERMS = [
    "deposit",
    "deposits",
    "withdraw",
    "withdrawal",
    "withdrawals",
    "withdrawal history",
    "wallet",
    "wallets",
    "balance",
    "balances",
    "kyc",
    "otp",
    "register",
    "registration",
    "sign up",
    "signup",
    "login",
    "log in",
    "sign in",
    "account",
    "verification",
    "verify account",
    "identity verification",
    "2fa",
    "two factor",
    "password",
    "order",
    "orders",
    "order book",
    "limit order",
    "market order",
    "cancel order",
    "order history",
    "profile",
    "demo deposit",
    "demo mode",
    "dashboard",
    "profile",
    "logout",
    "log out",
    "markets page",
    "view markets",
    "access markets",
    "trading page",
]


# ============================================================
# GENERAL CRYPTOCURRENCY DOCUMENT TOPIC RULES
# ============================================================

TOPIC_RULES: list[tuple[list[str], list[str]]] = [
    (
        [
            "cryptographic algorithm",
            "cryptographic algorithms",
            "hash function",
            "hashing algorithm",
            "digital signature",
            "public key cryptography",
        ],
        [
            "public_and_private_keys",
            "blockchain_fundamentals",
            "cryptocurrency_mining",
        ],
    ),
    (
        [
            "private key",
            "private keys",
            "public key",
            "public keys",
            "public and private",
            "public and private keys",
            "asymmetric",
        ],
        ["public_and_private_keys"],
    ),
    (
        [
            "wallet",
            "wallets",
            "seed phrase",
            "hardware wallet",
            "cold storage",
            "hot wallet",
        ],
        [
            "cryptocurrency_wallets",
            "public_and_private_keys",
        ],
    ),
    (
        [
            "stablecoin",
            "stablecoins",
            "usdt",
            "usdc",
            "peg",
            "pegged",
        ],
        ["stablecoins"],
    ),
    (
        [
            "ethereum",
            "ether",
            "eth",
            "smart contract",
            "gas fee",
        ],
        ["ethereum"],
    ),
    (
        [
            "bitcoin",
            "btc",
            "halving",
            "satoshi",
        ],
        ["bitcoin"],
    ),
    (
        [
            "futures",
            "futures trading",
            "futures contract",
            "perpetual",
            "margin",
            "margin trading",
            "leverage",
            "liquidation",
        ],
        ["margin_and_futures"],
    ),
    (
        [
            "spot",
            "spot trading",
            "limit order",
            "market order",
            "order book",
        ],
        ["cryptocurrency_spot_trading"],
    ),
    (
        [
            "mining",
            "miner",
            "proof of work",
            "hashrate",
            "asic",
        ],
        ["cryptocurrency_mining"],
    ),
    (
        [
            "market capitalization",
            "market cap",
            "trading volume",
            "liquidity",
        ],
        ["crypto_market_cap_and_volume"],
    ),
    (
        [
            "kyc",
            "aml",
            "compliance",
            "know your customer",
            "anti money laundering",
            "identity verification",
            "regulatory",
        ],
        ["kyc_aml_compliance"],
    ),
    (
        [
            "price analysis",
            "technical analysis",
            "fundamental analysis",
            "candlestick",
            "moving average",
            "rsi",
            "macd",
        ],
        ["cryptocurrency_price_analysis"],
    ),
    (
        [
            "scalability",
            "layer 2",
            "rollup",
            "sharding",
        ],
        ["blockchain_scalability"],
    ),
    (
        [
            "blockchain",
            "distributed ledger",
            "consensus",
        ],
        [
            "blockchain_fundamentals",
            "blockchain_scalability",
        ],
    ),
    (
        [
            "faq",
            "faqs",
            "legal",
            "legality",
            "regulation",
            "regulations",
            "tax",
            "taxes",
            "taxation",
        ],
        ["cryptocurrency_faqs"],
    ),
    (
        [
            "cryptocurrency",
            "cryptocurrencies",
            "crypto",
            "digital currency",
        ],
        ["introduction_to_cryptocurrency"],
    ),
]


ALGORITHM_DOCUMENTS = (
    "public_and_private_keys",
    "blockchain_fundamentals",
    "cryptocurrency_mining",
)


# ============================================================
# TEXT NORMALIZATION HELPERS
# ============================================================

def _normalize_text(text: str) -> str:
    """Normalize text for consistent keyword matching."""
    normalized = re.sub(r"[^a-z0-9\s]", " ", (text or "").lower())
    return " ".join(normalized.split())


def _contains_keyword(text: str, keyword: str) -> bool:
    """Match a complete keyword or phrase."""
    pattern = r"\b" + re.escape(keyword.lower()) + r"\b"
    return bool(re.search(pattern, text))


def _matches_any_keyword(text: str, keywords: list[str]) -> bool:
    return any(_contains_keyword(text, keyword) for keyword in keywords)


# ============================================================
# EMBEDDING MODEL
# ============================================================

def get_embedding_model() -> SentenceTransformer:
    """
    Load and cache the SentenceTransformer embedding model.
    Thread-safe singleton.
    """
    global _embedding_model

    if _embedding_model is None:
        with _model_lock:
            if _embedding_model is None:
                logger.info(
                    "Loading cryptocurrency embedding model from %s",
                    EMBEDDING_MODEL_PATH,
                )

                _embedding_model = SentenceTransformer(
                    str(EMBEDDING_MODEL_PATH),
                    local_files_only=True,
                    device="cpu",
                )

                logger.info("Embedding model loaded successfully.")

    return _embedding_model


def create_query_embedding(query: str) -> list[float]:
    """Generate a normalized embedding for the query."""
    if not query or not query.strip():
        raise ValueError("Search query cannot be empty.")

    model = get_embedding_model()

    embedding = model.encode(
        query.strip(),
        normalize_embeddings=True,
        show_progress_bar=False,
    )

    return embedding.tolist()


# ============================================================
# SPECIAL QUERY DETECTION
# ============================================================

def _is_delayed_kyc_query(query: str) -> bool:
    normalized = _normalize_text(query)

    mentions_kyc = _matches_any_keyword(
        normalized,
        [
            "kyc",
            "identity verification",
            "verification application",
        ],
    )

    mentions_delay = _matches_any_keyword(
        normalized,
        [
            "delayed",
            "delay",
            "pending",
            "long time",
            "taking long",
            "still waiting",
            "not approved",
            "not verified",
        ],
    )

    return mentions_kyc and mentions_delay


def _is_algorithm_query(query: str) -> bool:
    normalized = _normalize_text(query)

    return _matches_any_keyword(
        normalized,
        [
            "algorithm",
            "algorithms",
            "hash function",
            "hashing",
            "cryptographic",
            "digital signature",
        ],
    )


def _is_explicit_tradex_query(query: str) -> bool:
    normalized = _normalize_text(query)

    return bool(
        re.search(
            r"\b(tradex|demo deposit|demo mode|withdrawal history)\b",
            normalized,
        )
    )


def _is_tradex_support_query(query: str) -> bool:
    """
    Detect TradeX support questions even if TradeX is not mentioned.

    Examples:
    - How do I deposit?
    - How can I withdraw?
    - How do I complete KYC?
    - How do I check my account balance?
    """
    normalized = _normalize_text(query)

    return (
        _is_explicit_tradex_query(normalized)
        or _matches_any_keyword(normalized, TRADEX_SUPPORT_TERMS)
    )


def classify_query_intent(query: str) -> str:
    """Classify common retrieval intents and reject unrelated questions."""
    normalized = _normalize_text(normalize_query(query))
    if not normalized:
        return "out_of_scope"

    if _matches_any_keyword(
        normalized,
        ["stocks", "stock market", "forex", "foreign exchange"],
    ):
        return "out_of_scope"

    is_definition = _matches_any_keyword(
        normalized,
        ["what is", "what are", "define", "definition of", "meaning of"],
    )

    if _matches_any_keyword(
        normalized,
        ["withdraw", "withdrawal", "withdrawals", "cash out"],
    ):
        return "withdrawal_instructions"
    if _matches_any_keyword(
        normalized,
        ["deposit", "deposits", "add funds", "add money"],
    ):
        return "deposit_instructions"
    if _matches_any_keyword(normalized, ["kyc", "know your customer"]):
        return "kyc_definition" if is_definition else "kyc_guidance"
    if "spot" in normalized and is_definition:
        return "spot_definition"
    if _matches_any_keyword(normalized, ["buy", "purchase"]) and _matches_any_keyword(
        normalized,
        [
            "bitcoin", "btc", "ethereum", "eth", "crypto", "cryptocurrency",
            "coin", "token", "spot", "tradex", "trading",
        ],
    ):
        return "buy_instructions"
    if _matches_any_keyword(normalized, ["sell", "selling"]) and _matches_any_keyword(
        normalized,
        [
            "bitcoin", "btc", "ethereum", "eth", "crypto", "cryptocurrency",
            "coin", "token", "spot", "tradex", "trading",
        ],
    ):
        return "sell_instructions"
    if _matches_any_keyword(
        normalized,
        ["place an order", "place a spot order", "submit an order", "create an order"],
    ):
        return "spot_order_instructions"
    if _matches_any_keyword(normalized, ["spot", "trade", "trading"]):
        if _matches_any_keyword(normalized, ["futures", "margin"]) and "spot" in normalized:
            return "spot_futures_comparison"
        if _matches_any_keyword(normalized, ["what is", "what are", "define", "definition of"]):
            return "spot_definition"
        return "spot_trading_instructions"

    crypto_terms = [
        "cryptocurrency", "cryptocurrencies", "crypto", "bitcoin", "btc",
        "ethereum", "eth", "blockchain", "wallet", "wallets", "stablecoin",
        "stablecoins", "mining", "futures", "margin", "leverage", "token",
        "altcoin", "defi", "nft", "public key", "private key", "hash",
        "public keys", "private keys", "public and private keys",
        "transaction", "cryptographic", "digital signature", "market cap",
        "market capitalization", "trading volume", "price analysis", "security",
        "exchange", "tradex", "account", "order", "kyc", "aml", "verification",
        "deposit", "withdraw", "withdrawal", "register", "registration",
        "sign up", "signup", "otp", "login", "log in", "sign in",
        "dashboard", "profile", "password", "logout", "log out",
        "markets page", "view markets", "access markets", "trading page",
    ]
    return (
        "cryptocurrency_question"
        if _matches_any_keyword(normalized, crypto_terms)
        else "out_of_scope"
    )


# ============================================================
# TOPIC-AWARE DOCUMENT PREFERENCES
# ============================================================

def get_topic_preferences(query: str) -> list[str]:
    """
    Identify relevant document title fragments.

    TradeX support topics are preferred for account and platform
    questions. General cryptocurrency questions use general
    cryptocurrency knowledge documents.
    """
    normalized = _normalize_text(normalize_query(query))

    if not normalized:
        return []

    intent = classify_query_intent(normalized)

    if _is_delayed_kyc_query(normalized):
        return [
            "kyc_aml_compliance",
            "tradex_account_management",
        ]

    if _is_algorithm_query(normalized):
        return list(ALGORITHM_DOCUMENTS)

    intent_preferences = {
        "spot_definition": [
            "cryptocurrency_spot_trading",
            "tradex_spot_trading",
        ],
        "spot_trading_instructions": [
            MASTER_WORKFLOW_DOCUMENT,
            "tradex_spot_trading",
        ],
        "spot_order_instructions": [
            MASTER_WORKFLOW_DOCUMENT,
            "tradex_spot_trading",
        ],
        "buy_instructions": [
            MASTER_WORKFLOW_DOCUMENT,
            "tradex_spot_trading",
        ],
        "sell_instructions": [
            MASTER_WORKFLOW_DOCUMENT,
            "tradex_spot_trading",
        ],
        "withdrawal_instructions": [
            MASTER_WORKFLOW_DOCUMENT,
            "tradex_withdrawals_and_history",
        ],
        "deposit_instructions": [
            MASTER_WORKFLOW_DOCUMENT,
            "tradex_deposits",
        ],
        "kyc_definition": ["kyc_aml_compliance"],
        "kyc_guidance": [
            MASTER_WORKFLOW_DOCUMENT,
            "tradex_account_management",
            "kyc_aml_compliance",
        ],
    }
    if intent in intent_preferences:
        return intent_preferences[intent]

    if intent == "out_of_scope":
        return []

    is_generic_wallet_query = (
        _matches_any_keyword(normalized, ["wallet", "wallets"])
        and not _is_explicit_tradex_query(normalized)
        and not _matches_any_keyword(
            normalized,
            [
                "balance", "balances", "available balance", "locked balance",
                "deposit", "withdraw", "withdrawal", "funding", "add funds",
                "account",
            ],
        )
    )
    if is_generic_wallet_query:
        return [
            "cryptocurrency_wallets",
            "public_and_private_keys",
        ]

    preferred: list[str] = []
    seen: set[str] = set()

    if _is_tradex_support_query(normalized):
        for keywords, preferred_titles in TRADEX_TOPIC_RULES:
            if _matches_any_keyword(normalized, keywords):
                for title in preferred_titles:
                    if title not in seen:
                        preferred.append(title)
                        seen.add(title)

        if not preferred:
            return [
                MASTER_WORKFLOW_DOCUMENT,
                "tradex_account_management",
                "tradex_wallet_management",
            ]

        return [MASTER_WORKFLOW_DOCUMENT, *preferred]

    # General cryptocurrency topics
    for keywords, preferred_titles in TOPIC_RULES:
        if _matches_any_keyword(normalized, keywords):
            for title in preferred_titles:
                if title not in seen:
                    preferred.append(title)
                    seen.add(title)

    return preferred


def _expand_retrieval_query(query: str, intent: str) -> str:
    if intent == "spot_order_instructions":
        return (
            f"{query} buy sell trading pair price quantity submit"
        )
    if intent == "spot_trading_instructions":
        return f"{query} buy sell trading pair price quantity"
    return query


def _intent_content_boost(content: str, intent: str) -> float:
    normalized_content = _normalize_text(content)
    preferred_content = {
        "spot_definition": (
            "spot market a financial marketplace",
            "spot trading is",
        ),
        "spot_trading_instructions": (
            "buy process",
            "sell process",
            "select the buy option",
            "select the sell option",
        ),
        "spot_order_instructions": (
            "buy process",
            "sell process",
            "select the buy option",
            "select the sell option",
        ),
        "buy_instructions": (
            "buy process",
            "select the buy option",
            "how can i buy",
        ),
        "sell_instructions": (
            "sell process",
            "select the sell option",
            "how can i sell",
        ),
        "kyc_definition": (
            "kyc in cryptocurrency means",
            "kyc know your customer",
            "know your customer kyc means",
        ),
    }.get(intent, ())
    return 0.15 if any(term in normalized_content for term in preferred_content) else 0.0


def _trade_action(content: str) -> str | None:
    normalized = _normalize_text(content)
    if "sell process" in normalized or "select the sell option" in normalized:
        return "sell"
    if "buy process" in normalized or "select the buy option" in normalized:
        return "buy"
    return None


def _has_opposite_trade_action(candidate: str, selected_texts: list[str]) -> bool:
    candidate_action = _trade_action(candidate)
    if candidate_action is None:
        return False

    opposite_action = "buy" if candidate_action == "sell" else "sell"
    return any(_trade_action(text) == opposite_action for text in selected_texts)


# ============================================================
# DUPLICATE DETECTION
# ============================================================

def _canonical_title_stem(title: str) -> str:
    """Normalize duplicate filename suffixes such as (1)."""
    return re.sub(
        r"\s*\(\d+\)(?=\.[^.]+$)",
        "",
        (title or "").lower().strip(),
    )


def _is_near_duplicate(
    candidate_text: str,
    selected_texts: list[str],
    threshold: float = 0.72,
) -> bool:
    """Detect overlapping chunks using token Jaccard similarity."""
    candidate_tokens = set(
        re.findall(r"\w+", (candidate_text or "").lower())
    )

    if not candidate_tokens:
        return True

    for existing_text in selected_texts:
        existing_tokens = set(
            re.findall(r"\w+", (existing_text or "").lower())
        )

        if not existing_tokens:
            continue

        intersection = len(candidate_tokens & existing_tokens)
        union = len(candidate_tokens | existing_tokens)

        if union > 0 and intersection / union >= threshold:
            return True

    return False


# ============================================================
# RESULT VALIDATION
# ============================================================

def _valid_result(result: dict) -> bool:
    """Check whether a vector-search result has usable fields."""
    if not isinstance(result, dict):
        return False

    if not result.get("content"):
        return False

    if result.get("source_id") is None:
        return False

    if result.get("chunk_id") is None:
        return False

    try:
        similarity = float(result["similarity"])
    except (KeyError, TypeError, ValueError):
        return False

    return 0.0 <= similarity <= 1.0


# ============================================================
# MAIN KNOWLEDGE RETRIEVAL
# ============================================================

def retrieve_knowledge(
    query: str,
    top_k: int = 5,
    category: str | None = None,
    min_similarity: float = 0.42,
) -> list[dict]:
    """
    Retrieve relevant knowledge from PostgreSQL/pgvector.

    Steps:
    1. Normalize the question.
    2. Generate query embedding.
    3. Search similar chunks.
    4. Apply similarity threshold.
    5. Apply topic-aware document preferences.
    6. Remove duplicate chunks.
    7. Preserve document diversity.
    """

    if not query or not query.strip():
        raise ValueError("Search query cannot be empty.")

    if not 1 <= top_k <= 10:
        raise ValueError("top_k must be between 1 and 10.")

    if not 0 <= min_similarity <= 1:
        raise ValueError("Minimum similarity must be between 0 and 1.")

    normalized_query = normalize_query(query) or query.strip()

    normalized_query = normalized_query.strip()

    if not normalized_query:
        raise ValueError("Normalized search query cannot be empty.")

    intent = classify_query_intent(normalized_query)
    if intent == "out_of_scope":
        logger.info("Skipping retrieval for out-of-scope query | query=%r", normalized_query)
        return []

    preferred_titles = get_topic_preferences(normalized_query)

    logger.info(
        "Knowledge retrieval started | query=%r | preferred_documents=%s",
        normalized_query,
        preferred_titles,
    )

    # Generate query embedding
    embedding_query = _expand_retrieval_query(normalized_query, intent)
    query_embedding = create_query_embedding(embedding_query)

    # Search PostgreSQL/pgvector
    results = search_similar(
        query_embedding=query_embedding,
        limit=max(top_k * 4, 15),
        category=category,
    )

    if not results:
        logger.warning(
            "Vector search returned no results | query=%r",
            normalized_query,
        )
        return []

    # Validate returned database records
    valid_results = [
        result for result in results
        if _valid_result(result)
    ]

    logger.info(
        "Vector search returned %d results; %d valid results",
        len(results),
        len(valid_results),
    )

    # Apply similarity threshold
    relevant_results = [
        result for result in valid_results
        if float(result["similarity"]) >= min_similarity
    ]

    focused_documents = {
        "spot_definition": ("cryptocurrency_spot_trading", "tradex_spot_trading"),
        "spot_trading_instructions": ("tradex_spot_trading",),
        "spot_order_instructions": ("tradex_spot_trading",),
        "buy_instructions": ("tradex_spot_trading",),
        "sell_instructions": ("tradex_spot_trading",),
        "withdrawal_instructions": ("tradex_withdrawals_and_history",),
        "deposit_instructions": ("tradex_deposits",),
        "kyc_definition": ("kyc_aml_compliance",),
    }.get(intent)
    if focused_documents:
        focused_results = [
            result
            for result in relevant_results
            if any(
                title in (result.get("title") or "").lower()
                for title in focused_documents
            )
        ]
        if focused_results:
            relevant_results = focused_results
            if intent in {"spot_trading_instructions", "spot_order_instructions"}:
                instruction_results = [
                    result
                    for result in focused_results
                    if _intent_content_boost(
                        result.get("content") or "",
                        intent,
                    )
                ]
                if instruction_results:
                    relevant_results = instruction_results

    # Delayed KYC queries require specific account verification guidance
    if _is_delayed_kyc_query(normalized_query):
        relevant_results = [
            result
            for result in relevant_results
            if any(
                title in (result.get("title") or "").lower()
                for title in (
                    "tradex_account_management",
                    "kyc_aml_compliance",
                )
            )
            and (
                (
                    "kyc_aml_compliance"
                    in (result.get("title") or "").lower()
                    and re.search(
                        r"kyc verification taking so long|"
                        r"processing times differ between providers|"
                        r"contact the provider through its official support channel",
                        (result.get("content") or "").lower(),
                    )
                )
                or (
                    "tradex_account_management"
                    in (result.get("title") or "").lower()
                    and re.search(
                        r"administrator verification|"
                        r"kyc status|"
                        r"rejected applications",
                        (result.get("content") or "").lower(),
                    )
                )
            )
        ]

        top_k = min(top_k, 2)

    # Algorithm questions should retrieve algorithm-related documents
    if _is_algorithm_query(normalized_query):
        relevant_results = [
            result
            for result in relevant_results
            if any(
                title in (result.get("title") or "").lower()
                for title in ALGORITHM_DOCUMENTS
            )
        ]

        top_k = min(top_k, len(ALGORITHM_DOCUMENTS))

    if not relevant_results:
        logger.warning(
            "No chunks passed similarity/topic filtering | "
            "query=%r | threshold=%.2f",
            normalized_query,
            min_similarity,
        )
        return []

    top_raw_similarity = max(
        float(result["similarity"])
        for result in relevant_results
    )

    # Score results using document preferences
    scored_results: list[dict] = []

    for result in relevant_results:
        similarity = float(result["similarity"])
        title = (result.get("title") or "").lower()

        is_preferred = any(
            preferred in title
            for preferred in preferred_titles
        )

        # Remove weak results far below the best result.
        if (
            not is_preferred
            and similarity < (top_raw_similarity - 0.22)
        ):
            continue

        result["adjusted_score"] = (
            similarity
            + (0.06 if is_preferred else 0.0)
            + _intent_content_boost(result.get("content") or "", intent)
        )

        scored_results.append(result)

    if not scored_results:
        scored_results = relevant_results

        for result in scored_results:
            result["adjusted_score"] = float(result["similarity"])

    scored_results.sort(
        key=lambda item: item["adjusted_score"],
        reverse=True,
    )

    # --------------------------------------------------------
    # Select results while maintaining document diversity
    # --------------------------------------------------------

    selected_results: list[dict] = []
    selected_texts: list[str] = []
    selected_chunk_ids: set[int] = set()
    seen_sources: set[int] = set()
    seen_title_stems: set[str] = set()

    # Pass 1A: select preferred documents first.
    for preferred in preferred_titles:
        if len(selected_results) >= top_k:
            break

        for result in scored_results:
            source_id = result["source_id"]
            title = (result.get("title") or "").lower()
            stem = _canonical_title_stem(title)

            if preferred not in title:
                continue

            if source_id in seen_sources:
                continue

            if stem in seen_title_stems:
                continue

            content = result.get("content") or ""

            if _is_near_duplicate(content, selected_texts):
                continue

            selected_results.append(result)
            selected_texts.append(content)
            selected_chunk_ids.add(result["chunk_id"])
            seen_sources.add(source_id)
            seen_title_stems.add(stem)

            break

    # Pass 1B: select one strong chunk per remaining document.
    for result in scored_results:
        if len(selected_results) >= top_k:
            break

        source_id = result["source_id"]
        stem = _canonical_title_stem(
            result.get("title") or ""
        )

        if source_id in seen_sources:
            continue

        if stem in seen_title_stems:
            continue

        content = result.get("content") or ""

        if _is_near_duplicate(content, selected_texts):
            continue

        selected_results.append(result)
        selected_texts.append(content)
        selected_chunk_ids.add(result["chunk_id"])
        seen_sources.add(source_id)
        seen_title_stems.add(stem)

    # Pass 2: fill remaining positions with the strongest
    # non-duplicate chunks, including additional chunks
    # from documents already represented.
    if len(selected_results) < top_k:
        for result in scored_results:
            if len(selected_results) >= top_k:
                break

            if result["chunk_id"] in selected_chunk_ids:
                continue

            source_id = result["source_id"]
            stem = _canonical_title_stem(result.get("title") or "")
            if stem in seen_title_stems and source_id not in seen_sources:
                continue

            content = result.get("content") or ""

            is_opposite_trade_action = (
                intent in {"spot_trading_instructions", "spot_order_instructions"}
                and _has_opposite_trade_action(content, selected_texts)
            )
            if (
                _is_near_duplicate(content, selected_texts)
                and not is_opposite_trade_action
            ):
                continue

            selected_results.append(result)
            selected_texts.append(content)
            selected_chunk_ids.add(result["chunk_id"])

    logger.info(
        "Knowledge retrieval completed | query=%r | "
        "selected=%d | preferred_documents=%s | top_similarity=%.4f",
        normalized_query,
        len(selected_results),
        preferred_titles,
        top_raw_similarity,
    )

    for index, result in enumerate(selected_results, start=1):
        logger.info(
            "Retrieved chunk %d | title=%s | similarity=%.4f | adjusted=%.4f",
            index,
            result.get("title"),
            float(result["similarity"]),
            float(result.get("adjusted_score", 0)),
        )

    return selected_results


# ============================================================
# MANUAL RETRIEVAL TEST
# ============================================================

if __name__ == "__main__":
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s | %(levelname)s | %(name)s | %(message)s",
    )

    questions = [
        # General cryptocurrency questions
        "What is cryptocurrency?",
        "How does Bitcoin work?",
        "What is Ethereum?",
        "What are cryptocurrency wallets?",
        "What are stablecoins?",
        "What is cryptocurrency mining?",
        "What is spot trading?",
        "What is futures trading?",

        # TradeX support questions without saying TradeX
        "How do I deposit cryptocurrency?",
        "How can I withdraw money?",
        "How do I check my wallet balance?",
        "How do I complete KYC verification?",
        "How do I register an account?",
        "How can I cancel an order?",
        "How do I check my order history?",
        "How do I protect my account?",

        # TradeX support questions with TradeX mentioned
        "How do deposits work in TradeX?",
        "How can I withdraw from TradeX?",
        "How does TradeX KYC approval work?",

        # Delayed KYC
        "Why is my KYC verification taking so long?",

        # Misspelled questions
        "wat is cryto currency",
        "how bitcon works",
        "wht is blockchian",
        "diffrence btwn spot and futres",
    ]

    print("\n========== TOPIC-AWARE RETRIEVAL TEST ==========")

    for question in questions:
        print("\n" + "=" * 75)
        print("QUESTION:", question)

        print(
            "PREFERRED DOCUMENTS:",
            get_topic_preferences(question),
        )

        try:
            results = retrieve_knowledge(
                question,
                top_k=3,
            )

            if not results:
                print("NO RELEVANT DOCUMENTS FOUND.")
                continue

            for index, result in enumerate(results, start=1):
                print(
                    f"{index}. {result.get('title')} "
                    f"| Similarity: {float(result['similarity']):.4f} "
                    f"| Adjusted: {float(result.get('adjusted_score', 0)):.4f}"
                )

                print(
                    "   CONTENT:",
                    (result.get("content") or "")[:250],
                )

        except Exception:
            logger.exception(
                "Retrieval test failed for question: %s",
                question,
            )
