from __future__ import annotations

import logging
import re
import sys

from app.core.config import config

_KEY_PATTERN = re.compile(r"(sk-[A-Za-z0-9_-]{8,})")


class SensitiveDataFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.msg, str):
            record.msg = _KEY_PATTERN.sub("sk-REDACTED", record.msg)
        if record.args:
            record.args = tuple(
                _KEY_PATTERN.sub("sk-REDACTED", a) if isinstance(a, str) else a
                for a in record.args
            )
        return True


def setup_logging(level: str | None = None) -> logging.Logger:
    log_level = getattr(logging, (level or config.log_level).upper(), logging.INFO)
    logger = logging.getLogger("deski")
    logger.setLevel(log_level)
    if not logger.handlers:
        handler = logging.StreamHandler(sys.stdout)
        handler.setLevel(log_level)
        handler.setFormatter(
            logging.Formatter(
                "%(asctime)s | %(levelname)-8s | %(name)s | %(message)s",
                "%Y-%m-%dT%H:%M:%SZ",
            )
        )
        handler.addFilter(SensitiveDataFilter())
        logger.addHandler(handler)
    logger.propagate = False
    return logger


def get_logger(module_name: str) -> logging.Logger:
    setup_logging()
    return logging.getLogger(f"deski.{module_name}")
