from __future__ import annotations

import functools
import logging
import os
import re
import sys
from collections.abc import Mapping

_KEY_PATTERN = re.compile(r"(sk-[A-Za-z0-9_-]{8,})")


def _redact(value: object) -> object:
    return _KEY_PATTERN.sub("sk-REDACTED", value) if isinstance(value, str) else value


class SensitiveDataFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        record.msg = _redact(record.msg)
        if isinstance(record.args, Mapping):
            record.args = {name: _redact(value) for name, value in record.args.items()}
        elif record.args:
            record.args = tuple(_redact(value) for value in record.args)
        return True


def resolve_level(env: Mapping[str, str]) -> int:
    """Log level named by DESKI_LOG_LEVEL; unknown or missing names mean INFO."""
    name = env.get("DESKI_LOG_LEVEL", "INFO").upper()
    return getattr(logging, name, logging.INFO)


@functools.cache
def _configure_deski_logger() -> None:
    level = resolve_level(os.environ)
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(
        logging.Formatter(
            "%(asctime)s | %(levelname)-8s | %(name)s | %(message)s",
            "%Y-%m-%dT%H:%M:%SZ",
        )
    )
    handler.addFilter(SensitiveDataFilter())
    logger = logging.getLogger("deski")
    logger.setLevel(level)
    logger.addHandler(handler)
    logger.propagate = False


def get_logger(module_name: str) -> logging.Logger:
    _configure_deski_logger()
    return logging.getLogger(f"deski.{module_name}")
