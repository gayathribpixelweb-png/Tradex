
import logging
import re
import time
from typing import Iterator

from backend.crypto_retriever import classify_query_intent, retrieve_knowledge
from backend.llm_service import generate_answer, generate_answer_stream
from backend.query_normalizer import normalize_query
from backend.conversation_memory import (
    ConversationMemoryStore,
    format_history_for_prompt,
    resolve_follow_up_query,
)


CONVERSATIONAL_RESPONSES: dict[str, str] = {
    "hi": "Hello! 👋 I'm the TradeX AI Assistant. How can I help?",
    "hello": "Hello! 👋 I'm the TradeX AI Assistant. How can I help?",
    "hey": "Hey! 👋 I'm the TradeX AI Assistant. What can I help with?",
    "good morning": "Good morning! ☀️ I'm the TradeX AI Assistant. How can I help?",
    "good afternoon": "Good afternoon! I'm the TradeX AI Assistant. How can I help?",
    "good evening": "Good evening! I'm the TradeX AI Assistant. How can I help?",
    "thank you": "You're welcome! 😊",
    "thanks": "You're welcome! 😊",
    "thanks a lot": "You're welcome! 😊",
    "thank you very much": "You're welcome! 😊",
    "bye": "Goodbye! 👋 Come back whenever you need help with TradeX or cryptocurrency.",
    "goodbye": "Goodbye! 👋 Have a great day!",
    "help": (
        "I can answer questions from the cryptocurrency knowledge base on topics like "
        "Bitcoin, Ethereum, blockchain, wallets, public/private keys, stablecoins, "
        "mining, spot and futures trading, market cap, price analysis, and KYC/AML compliance. "
        "What would you like to learn about?"
    ),
    "what can you do": (
        "I'm the TradeX AI Assistant. I can help with cryptocurrency, blockchain, "
        "spot trading, wallets, deposits, withdrawals, KYC, and TradeX account guidance."
    ),
    "what is your name": "I'm the TradeX AI Assistant.",
    "who are you": "I'm the TradeX AI Assistant.",
    "who am i speaking to": "I'm the TradeX AI Assistant.",
}
logger = logging.getLogger(__name__)
conversation_memory = ConversationMemoryStore()


LIVE_DATA_MESSAGE = (
    "I don't have access to live cryptocurrency market data right now. "
    "Please check a trusted cryptocurrency exchange or market-data platform "
    "for the latest prices."
)


INVESTMENT_ADVICE_MESSAGE = (
    "I can't recommend whether you should buy, sell, or hold a cryptocurrency. "
    "Cryptocurrency investments involve significant risk. I can explain "
    "cryptocurrency concepts and the risks associated with different trading methods."
)

TRADEX_OVERVIEW_MESSAGE = (
    "TradeX is a cryptocurrency platform with accounts, KYC verification, wallets, and cryptocurrency markets. "
    "What would you like to know about it?"
)
OUT_OF_SCOPE_MESSAGE = (
    "Sorry, I can only assist with TradeX and cryptocurrency-related questions."
)


def is_tradex_overview_question(question: str) -> bool:
    """Match a standalone TradeX name request, without catching specific questions."""
    normalized = normalize_query(question).lower()
    return bool(re.fullmatch(r"(?:what is )?tradex(?: platform)?", normalized))


def detect_special_intent(question: str) -> str | None:
    """Identify live-data and personal investment-advice requests."""

    text = normalize_query(question).lower()

    live_patterns = [
        # Explicit requests for current or latest prices / market data
        r"\b(current|currently|right now|latest|live|today)\b.{0,40}\b(price|value|rate|quote|market cap|market capitalization|trading volume|market data)\b",
        r"\b(price|value|rate|quote|market cap|market capitalization|trading volume|market data)\b.{0,40}\b(current|currently|right now|latest|live|today)\b",

        # Asset price followed by an explicit time reference
        r"\b(bitcoin|btc|ethereum|eth|crypto|cryptocurrency)\b.{0,20}\b(price|value|rate|quote)\b.{0,15}\b(now|today|currently|latest|live)\b",

        # Questions asking what an asset is trading at
        r"\b(bitcoin|btc|ethereum|eth|crypto|cryptocurrency)\b.{0,30}\btrading at\b",

        # Direct requests for an asset's current value (e.g. "how much is 1 eth in usd today")
        r"\bhow much\b.{0,30}\b(bitcoin|btc|ethereum|eth|crypto|cryptocurrency)\b",
    ]

    investment_patterns = [
        # Direct personal recommendations
        r"\b(should i|should we)\b.{0,40}\b(buy|sell|invest|hold)\b",

        # Asking whether buying or investing is a good decision
        r"\b(is it|is now|would it be)\b.{0,30}\b(good|safe|wise|profitable)\b.{0,30}\b(buy|invest)\b",

        # Asking whether a cryptocurrency is a good investment
        r"\b(is|would)\b.{0,30}\b(bitcoin|btc|ethereum|eth|crypto|cryptocurrency)\b.{0,20}\b(good|safe|wise|profitable)\b.{0,15}\b(investment|buy)\b",

        # Requests for investment recommendations or high-return picks
        r"\b(guaranteed profit|which crypto should i buy|best crypto to invest|best coin to invest)\b",
        r"\b(which|what)\b.{0,25}\b(crypto|cryptocurrency|coin|coins)\b.{0,35}\b(10x|100x|1000x|best returns|highest return|buy|invest)\b",

        # Price predictions and forecasts
        r"\b(will|can|could)\b.{0,30}\b(bitcoin|btc|ethereum|eth|crypto|cryptocurrency)\b.{0,25}\b(reach|hit|go to|surge to|drop to|worth)\b.{0,20}\b(\d+|all time high|ath|moon)\b",
        r"\b(price prediction|price forecast|100x|10x|to the moon)\b",
    ]

    if any(re.search(pattern, text) for pattern in live_patterns):
        return "live_data"

    if any(re.search(pattern, text) for pattern in investment_patterns):
        return "investment_advice"

    return None


def handle_greeting(question: str) -> str | None:
    """Handle greetings, thanks, farewells, and help requests."""

    normalized = question.lower().strip()
    normalized = re.sub(r"[^\w\s]", "", normalized)
    normalized = re.sub(r"(.)\1{2,}", r"\1", normalized)
    normalized = " ".join(normalized.split())

    if normalized in CONVERSATIONAL_RESPONSES:
        return CONVERSATIONAL_RESPONSES[normalized]

    norm_alt = normalize_query(question)

    if norm_alt in CONVERSATIONAL_RESPONSES:
        return CONVERSATIONAL_RESPONSES[norm_alt]

    return None


def _format_sources(retrieved_chunks: list[dict]) -> list[dict]:
    """Preserve source metadata internally for debugging and evaluation."""

    return [
        {
            "title": chunk.get("title"),
            "category": chunk.get("category"),
            "source_url": chunk.get("source_url"),
            "similarity": round(float(chunk.get("similarity", 0)), 4),
        }
        for chunk in retrieved_chunks
    ]


def answer_question(
    question: str,
    top_k: int = 5,
    category: str | None = None,
    session_id: str | None = None,
) -> dict:
    """Retrieve cryptocurrency knowledge and generate an answer."""

    if not question or not question.strip():
        raise ValueError("Question cannot be empty.")

    cleaned_question = question.strip()
    history = conversation_memory.get_history(session_id)
    resolved_question, is_follow_up = resolve_follow_up_query(cleaned_question, history)
    prompt_history = (
        ""
        if not is_follow_up or re.search(
            r"\b(algorithm|algorithms|cryptographic|hash function|hashing|digital signature)\b",
            normalize_query(resolved_question),
        )
        else format_history_for_prompt(history)
    )

    # Step 1: Handle greetings
    greeting_response = handle_greeting(cleaned_question)

    if greeting_response:
        conversation_memory.add_turn(session_id, cleaned_question, cleaned_question, greeting_response)
        return {
            "question": cleaned_question,
            "answer": greeting_response,
            "sources": [],
        }

    if is_tradex_overview_question(cleaned_question):
        conversation_memory.add_turn(session_id, cleaned_question, "tradex overview", TRADEX_OVERVIEW_MESSAGE)
        return {
            "question": cleaned_question,
            "answer": TRADEX_OVERVIEW_MESSAGE,
            "sources": [],
        }

    # Step 2: Detect special requests before retrieval
    special_intent = detect_special_intent(resolved_question)

    if special_intent == "live_data":
        return {
            "question": cleaned_question,
            "answer": LIVE_DATA_MESSAGE,
            "sources": [],
        }

    if special_intent == "investment_advice":
        return {
            "question": cleaned_question,
            "answer": INVESTMENT_ADVICE_MESSAGE,
            "sources": [],
        }

    if classify_query_intent(resolved_question) == "out_of_scope":
        return {
            "question": cleaned_question,
            "answer": OUT_OF_SCOPE_MESSAGE,
            "sources": [],
        }

    # Step 3: Normalize the question
    normalized_question = normalize_query(resolved_question) or resolved_question

      # Step 4: Retrieve relevant knowledge
    retrieval_start = time.perf_counter()

    retrieved_chunks = retrieve_knowledge(
        query=normalized_question,
        top_k=top_k,
        category=category,
    )

    retrieval_ms = (time.perf_counter() - retrieval_start) * 1000

    # Step 5: Generate the answer
    generation_start = time.perf_counter()

    answer = generate_answer(
        question=normalized_question,
        retrieved_chunks=retrieved_chunks,
        history=prompt_history,
    )

    generation_ms = (time.perf_counter() - generation_start) * 1000

    logger.info(
        "answer_timing | retrieval_ms=%.1f | generation_ms=%.1f | total_ms=%.1f",
        retrieval_ms,
        generation_ms,
        retrieval_ms + generation_ms,
    )
    result = {
        "question": cleaned_question,
        "answer": answer,
        "sources": _format_sources(retrieved_chunks),
    }
    conversation_memory.add_turn(session_id, cleaned_question, normalized_question, answer)
    return result


def answer_question_stream(
    question: str,
    top_k: int = 5,
    category: str | None = None,
    session_id: str | None = None,
) -> Iterator[dict]:
    """Retrieve cryptocurrency knowledge and stream answer events."""

    if not question or not question.strip():
        raise ValueError("Question cannot be empty.")

    cleaned_question = question.strip()
    history = conversation_memory.get_history(session_id)
    resolved_question, is_follow_up = resolve_follow_up_query(cleaned_question, history)
    prompt_history = (
        ""
        if not is_follow_up or re.search(
            r"\b(algorithm|algorithms|cryptographic|hash function|hashing|digital signature)\b",
            normalize_query(resolved_question),
        )
        else format_history_for_prompt(history)
    )

    # Step 1: Handle greetings
    greeting_response = handle_greeting(cleaned_question)

    if greeting_response:
        conversation_memory.add_turn(session_id, cleaned_question, cleaned_question, greeting_response)
        yield {"type": "token", "content": greeting_response}
        yield {"type": "done", "sources": []}
        return

    if is_tradex_overview_question(cleaned_question):
        conversation_memory.add_turn(session_id, cleaned_question, "tradex overview", TRADEX_OVERVIEW_MESSAGE)
        yield {"type": "token", "content": TRADEX_OVERVIEW_MESSAGE}
        yield {"type": "done", "sources": []}
        return

    # Step 2: Handle special requests without retrieval or LLM
    special_intent = detect_special_intent(resolved_question)

    if special_intent == "live_data":
        yield {"type": "token", "content": LIVE_DATA_MESSAGE}
        yield {"type": "done", "sources": []}
        return

    if special_intent == "investment_advice":
        yield {"type": "token", "content": INVESTMENT_ADVICE_MESSAGE}
        yield {"type": "done", "sources": []}
        return

    if classify_query_intent(resolved_question) == "out_of_scope":
        yield {"type": "token", "content": OUT_OF_SCOPE_MESSAGE}
        yield {"type": "done", "sources": []}
        return

    # Step 3: Normal RAG retrieval
    t0 = time.perf_counter()

    normalized_question = normalize_query(resolved_question) or resolved_question

    retrieved_chunks = retrieve_knowledge(
        query=normalized_question,
        top_k=top_k,
        category=category,
    )

    retrieval_ms = round((time.perf_counter() - t0) * 1000, 1)

    # Step 4: Stream LLM response
    answer_parts: list[str] = []
    for token in generate_answer_stream(
        question=normalized_question,
        retrieved_chunks=retrieved_chunks,
        history=prompt_history,
    ):
        answer_parts.append(token)
        yield {"type": "token", "content": token}

    conversation_memory.add_turn(session_id, cleaned_question, normalized_question, "".join(answer_parts))

    # Step 5: Send completion event
    yield {
        "type": "done",
        "sources": _format_sources(retrieved_chunks),
        "retrieval_ms": retrieval_ms,
    }


if __name__ == "__main__":

    print("\n========== CRYPTO ANSWER ENGINE TEST ==========")

    test_questions = [
        "Hi",
        "Hiii",
        "thx",
        "What is Bitcoin and how does it work?",
        "What is the current Bitcoin price?",
        "Should I buy Ethereum now?",
        "What factors affect Bitcoin prices?",
    ]

    for q in test_questions:

        print("\n" + "=" * 60)
        print("Question:", q)

        result = answer_question(q)

        print("Answer:", result["answer"])
        print("Sources found:", len(result["sources"]))
