from __future__ import annotations

import functools
import logging
import os
import re
import sys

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


@functools.cache
def _configure_deski_logger() -> None:
    level_name = os.getenv("DESKI_LOG_LEVEL", "INFO").upper()
    level = getattr(logging, level_name, logging.INFO)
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
