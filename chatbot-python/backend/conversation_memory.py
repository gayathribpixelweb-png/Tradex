"""
Thread-safe, session-isolated conversation memory and deterministic
follow-up query resolution for multi-turn RAG conversations.
"""

from collections import OrderedDict
from dataclasses import dataclass, field
import re
import threading
import time

from backend.query_normalizer import normalize_query


# Pronouns and elliptical phrases that indicate a follow-up to prior context
FOLLOW_UP_PATTERN = re.compile(
    r"\b("
    r"it|its|it's|this|that|these|those|they|them|their|"
    r"which one|which is|how about|what about|"
    r"tell me more|more details|explain more|elaborate|"
    r"why is that|how does that work|what are the types|what are its types|"
    r"is it safe|are they safe|how to use it"
    r")\b",
    re.IGNORECASE,
)

# Standalone domain entities that indicate the user is naming a topic directly
STANDALONE_TOPIC_TERMS: tuple[str, ...] = (
    "cryptocurrency",
    "cryptocurrencies",
    "bitcoin",
    "btc",
    "ethereum",
    "eth",
    "blockchain",
    "wallet",
    "wallets",
    "stablecoin",
    "stablecoins",
    "mining",
    "spot trading",
    "futures",
    "margin",
    "public key",
    "private key",
    "market cap",
    "market capitalization",
    "trading volume",
    "price analysis",
    "kyc",
    "aml",
    "tradex",
    "trade",
    "trading",
    "spot",
    "order",
    "deposit",
    "withdraw",
    "withdrawal",
    "registration",
    "scalability",
)

# These nouns are meaningful new subjects even when a demonstrative such as
# "this" appears in the same sentence. Do not replace them with the old topic.
CLEAR_SUBJECT_TERMS: tuple[str, ...] = (
    "algorithm", "algorithms", "website", "web site", "platform",
)


@dataclass
class ConversationTurn:
    user_query: str
    resolved_query: str
    assistant_answer: str
    topic_hint: str = ""
    timestamp: float = field(default_factory=time.monotonic)


class ConversationMemoryStore:
    """Bounded, TTL-expiring, thread-safe conversation store isolated by session_id."""

    def __init__(
        self,
        max_turns_per_session: int = 6,
        max_sessions: int = 1000,
        ttl_seconds: float = 1800.0,
    ) -> None:
        self.max_turns_per_session = max_turns_per_session
        self.max_sessions = max_sessions
        self.ttl_seconds = ttl_seconds
        self._sessions: OrderedDict[str, tuple[float, list[ConversationTurn]]] = OrderedDict()
        self._lock = threading.Lock()

    def _evict_expired_locked(self, now: float) -> None:
        expired = [
            sid
            for sid, (last_active, _) in self._sessions.items()
            if (now - last_active) > self.ttl_seconds
        ]
        for sid in expired:
            del self._sessions[sid]

    def get_history(self, session_id: str | None) -> list[ConversationTurn]:
        if not session_id or not session_id.strip():
            return []

        now = time.monotonic()
        with self._lock:
            self._evict_expired_locked(now)
            entry = self._sessions.get(session_id)
            if not entry:
                return []
            _, turns = entry
            self._sessions.move_to_end(session_id)
            return list(turns)

    def add_turn(
        self,
        session_id: str | None,
        user_query: str,
        resolved_query: str,
        assistant_answer: str,
        topic_hint: str = "",
    ) -> None:
        if not session_id or not session_id.strip():
            return

        now = time.monotonic()
        turn = ConversationTurn(
            user_query=user_query,
            resolved_query=resolved_query,
            assistant_answer=assistant_answer,
            topic_hint=topic_hint,
            timestamp=now,
        )

        with self._lock:
            self._evict_expired_locked(now)
            if session_id in self._sessions:
                _, turns = self._sessions[session_id]
                turns.append(turn)
                if len(turns) > self.max_turns_per_session:
                    del turns[: len(turns) - self.max_turns_per_session]
                self._sessions[session_id] = (now, turns)
                self._sessions.move_to_end(session_id)
            else:
                while len(self._sessions) >= self.max_sessions:
                    self._sessions.popitem(last=False)
                self._sessions[session_id] = (now, [turn])

    def clear_session(self, session_id: str | None) -> None:
        if not session_id:
            return
        with self._lock:
            self._sessions.pop(session_id, None)

    def clear_all(self) -> None:
        with self._lock:
            self._sessions.clear()


def _extract_topic_phrase(turns: list[ConversationTurn]) -> str:
    """Extract a concise topic phrase from the most recent conversation turns."""
    if not turns:
        return ""

    latest = turns[-1]
    # Prefer explicit topic_hint if available, else look at resolved_query
    candidate_text = latest.resolved_query or latest.user_query
    norm_text = normalize_query(candidate_text)

    if "cryptocurrency" in norm_text and "wallet" in norm_text:
        return "cryptocurrency wallet"

    # Check if the latest assistant answer introduced key sub-options (e.g. hot and cold wallets)
    answer_lower = (latest.assistant_answer or "").lower()
    sub_hints: list[str] = []
    if "hot wallet" in answer_lower and "cold wallet" in answer_lower:
        sub_hints.append("hot and cold wallets")
    elif "spot trading" in answer_lower and "futures trading" in answer_lower:
        sub_hints.append("spot and futures trading")
    elif "public key" in answer_lower and "private key" in answer_lower:
        sub_hints.append("public and private keys")

    if sub_hints and any(
        term in normalize_query(latest.user_query)
        for term in ("type", "types", "kind", "kinds", "difference", "compare", "option")
    ):
        return sub_hints[0]

    for term in sorted(STANDALONE_TOPIC_TERMS, key=len, reverse=True):
        if re.search(r"\b" + re.escape(term) + r"\b", norm_text):
            if "tradex" in norm_text and term != "tradex":
                return f"tradex {term}"
            return term

    if latest.topic_hint:
        return latest.topic_hint

    # Fallback: strip common question words from the previous resolved query
    cleaned = re.sub(
        r"\b(what|is|are|how|does|do|can|could|explain|tell|me|about|the|a|an|on|in|for|of|to)\b",
        " ",
        norm_text,
    )
    cleaned = " ".join(cleaned.split())
    return cleaned[:60]


def resolve_follow_up_query(
    question: str,
    history: list[ConversationTurn],
) -> tuple[str, bool]:
    """
    Resolve anaphoric or elliptical follow-up questions using session history.

    Returns (resolved_query, is_follow_up).
    Does NOT rewrite if the current question already names a standalone topic.
    """
    cleaned = question.strip()
    if not cleaned or not history:
        return cleaned, False

    norm_current = normalize_query(cleaned)
    if any(re.search(r"\b" + re.escape(term) + r"\b", norm_current) for term in CLEAR_SUBJECT_TERMS):
        # The prior cryptocurrency topic can clarify the domain of an algorithm
        # question, but it must not replace the question's actual subject.
        if re.search(r"\balgorithms?\b", norm_current) and "cryptocurrency" in normalize_query(history[-1].resolved_query):
            return "cryptographic algorithms used in cryptocurrency", True
        return cleaned, False

    has_standalone_topic = any(
        re.search(r"\b" + re.escape(term) + r"\b", norm_current)
        for term in STANDALONE_TOPIC_TERMS
    )

    if has_standalone_topic:
        return cleaned, False

    is_follow_up = bool(FOLLOW_UP_PATTERN.search(norm_current))
    if not is_follow_up:
        return cleaned, False

    topic_phrase = _extract_topic_phrase(history)
    if not topic_phrase:
        return cleaned, False

    # Replace pronoun references when possible, otherwise append topic context
    rewritten = norm_current
    if re.search(r"\b(its|their)\b", rewritten):
        rewritten = re.sub(r"\b(its|their)\b", topic_phrase, rewritten, count=1)
    elif re.search(r"\b(it|this|that|they|them)\b", rewritten):
        rewritten = re.sub(r"\b(it|this|that|they|them)\b", topic_phrase, rewritten, count=1)
    else:
        rewritten = f"{rewritten} regarding {topic_phrase}"

    return " ".join(rewritten.split()), True


def format_history_for_prompt(
    history: list[ConversationTurn],
    max_turns: int = 2,
    max_chars: int = 420,
) -> str:
    """Format the most recent turns compactly for LLM continuity."""
    if not history:
        return ""

    recent = history[-max_turns:]
    lines: list[str] = []
    total = 0

    for turn in recent:
        ans_preview = " ".join((turn.assistant_answer or "").split())
        if len(ans_preview) > 150:
            ans_preview = ans_preview[:150].rsplit(" ", 1)[0] + "..."
        entry = f"User: {turn.user_query}\nAssistant: {ans_preview}"
        if total + len(entry) > max_chars and lines:
            break
        lines.append(entry)
        total += len(entry) + 1

    return "\n".join(lines)
