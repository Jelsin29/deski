from __future__ import annotations

import hmac
from typing import Literal

from app.core.config import config
from app.services.credentials import ProviderCredentials, is_bearer_credential

ProviderName = Literal["openai", "anthropic", "deepseek"]
SUPPORTED_PROVIDERS: tuple[ProviderName, ...] = ("openai", "anthropic", "deepseek")


def validate_provider(provider: str) -> bool:
    return provider in SUPPORTED_PROVIDERS


def validate_token_format(provider: str, api_key: str) -> tuple[bool, str | None]:
    if not validate_provider(provider):
        return False, f"Unsupported provider: {provider}"
    cleaned = api_key.strip()
    if not cleaned or not (1 <= len(cleaned) <= 4096):
        return False, "API key length must be between 1 and 4096 characters."
    if not is_bearer_credential(cleaned):
        return False, "API key contains invalid or whitespace characters."
    if provider == "openai" and not cleaned.startswith("sk-"):
        return False, "OpenAI API key must start with sk-."
    if provider == "anthropic" and not cleaned.startswith("sk-ant-"):
        return False, "Anthropic API key must start with sk-ant-."
    return True, None


def verify_active_credential(
    credentials: ProviderCredentials, candidate_key: str | None = None
) -> bool:
    current = credentials.current()
    if not current or not is_bearer_credential(current):
        return False
    if candidate_key is not None:
        return hmac.compare_digest(
            config.hash_secret(current), config.hash_secret(candidate_key.strip())
        )
    return True
