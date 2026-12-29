"""Match TradeX UI questions to a known visual guide."""

import re


_GUIDE_TERMS = {
    "dashboard": ("dashboard",),
    "markets": ("markets",),
    "spot-trading": ("spot trading", "buy", "sell"),
    "wallet": ("wallet", "balance"),
    "deposit": ("deposit", "add funds"),
    "withdrawal": ("withdrawal", "withdraw"),
    "kyc": ("kyc", "identity verification"),
    "orders": ("orders", "order history"),
    "profile": ("profile", "account settings"),
    "register": (
        "register",
        "registration",
        "sign up",
        "signup",
        "create account",
        "create an account",
    ),
    "login": ("login", "log in", "sign in"),
}


def match_visual_guide(question: str) -> str | None:
    """Return a guide ID only when terms identify exactly one guide."""
    if not question or not question.strip():
        return None

    normalized = " ".join(re.findall(r"[a-z0-9]+", question.casefold()))
    padded_question = f" {normalized} "
    matches = {
        guide_id
        for guide_id, terms in _GUIDE_TERMS.items()
        if any(f" {term} " in padded_question for term in terms)
    }
    return next(iter(matches)) if len(matches) == 1 else None
