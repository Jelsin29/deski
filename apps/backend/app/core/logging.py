from __future__ import annotations

import functools
import logging
import os
import re
import sys
from collections.abc import Mapping

_REDACTION_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"sk-[A-Za-z0-9_-]{8,}"), "sk-REDACTED"),
    (re.compile(r"(?i)(Bearer\s+)[^\s\"',;]+"), r"\1REDACTED"),
    (re.compile(r"(?i)(x-api-key\s*[:=]\s*['\"]?)[^\s\"',;}\]]+"), r"\1REDACTED"),
)


def _redact_text(text: str) -> str:
    for pattern, replacement in _REDACTION_PATTERNS:
        text = pattern.sub(replacement, text)
    return text


class RedactingFormatter(logging.Formatter):
    """Formatter that redacts credentials across messages, args, and tracebacks."""

    def format(self, record: logging.LogRecord) -> str:
        return _redact_text(super().format(record))


def resolve_level(env: Mapping[str, str]) -> int:
    """Log level named by DESKI_LOG_LEVEL; unknown or missing names mean INFO."""
    name = env.get("DESKI_LOG_LEVEL", "INFO").upper()
    return getattr(logging, name, logging.INFO)


@functools.cache
def _configure_deski_logger() -> None:
    level = resolve_level(os.environ)
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(
        RedactingFormatter(
            "%(asctime)s | %(levelname)-8s | %(name)s | %(message)s",
            "%Y-%m-%dT%H:%M:%SZ",
        )
    )
    logger = logging.getLogger("deski")
    logger.setLevel(level)
    logger.addHandler(handler)
    logger.propagate = False


def get_logger(module_name: str) -> logging.Logger:
    _configure_deski_logger()
    return logging.getLogger(f"deski.{module_name}")
