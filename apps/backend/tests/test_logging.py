"""Behavior of the ``deski`` logger as seen on its output stream."""

import logging

import pytest

from app.core import logging as deski_logging
from app.core.logging import get_logger, resolve_level

KEY = "sk-abcdefgh123"
REDACTED = "sk-REDACTED"


@pytest.fixture
def fresh_logging(monkeypatch):
    """Configure ``deski`` from scratch, then restore whatever was configured."""
    deski = logging.getLogger("deski")
    saved = (list(deski.handlers), deski.level, deski.propagate)
    deski.handlers.clear()
    deski_logging._configure_deski_logger.cache_clear()
    monkeypatch.delenv("DESKI_LOG_LEVEL", raising=False)
    yield
    deski.handlers[:] = saved[0]
    deski.setLevel(saved[1])
    deski.propagate = saved[2]
    deski_logging._configure_deski_logger.cache_clear()


def emitted(capsys):
    return capsys.readouterr().out


def test_lines_carry_time_level_logger_name_and_message(fresh_logging, capsys):
    get_logger("core-test").warning("hello")

    line = emitted(capsys)

    assert line.endswith("| WARNING  | deski.core-test | hello\n")
    assert line[:4].isdigit() and line[10] == "T" and line[19] == "Z"


def test_a_key_in_the_message_is_redacted(fresh_logging, capsys):
    get_logger("core-test").info(f"key={KEY}")

    assert emitted(capsys).endswith(f"key={REDACTED}\n")


def test_a_key_in_positional_arguments_is_redacted(fresh_logging, capsys):
    get_logger("core-test").info("key=%s count=%d", KEY, 3)

    assert emitted(capsys).endswith(f"key={REDACTED} count=3\n")


def test_a_key_in_mapping_arguments_is_redacted_and_still_formatted(
    fresh_logging, capsys
):
    get_logger("core-test").info(
        "key=%(key)s count=%(count)d", {"key": KEY, "count": 3}
    )

    assert emitted(capsys).endswith(f"key={REDACTED} count=3\n")


def test_a_message_that_is_not_text_is_logged_as_is(fresh_logging, capsys):
    get_logger("core-test").info(42)

    assert emitted(capsys).endswith("| deski.core-test | 42\n")


def test_configuring_twice_never_duplicates_lines(fresh_logging, capsys):
    get_logger("first")
    get_logger("second").info("once")

    assert emitted(capsys).count("once") == 1


class RecordingHandler(logging.Handler):
    def __init__(self):
        super().__init__()
        self.records = []

    def emit(self, record):
        self.records.append(record)


def test_deski_records_do_not_reach_the_root_logger(fresh_logging):
    root = logging.getLogger()
    root_handler = RecordingHandler()
    root.addHandler(root_handler)
    try:
        get_logger("core-test").info("private")
    finally:
        root.removeHandler(root_handler)

    assert root_handler.records == []


@pytest.mark.parametrize(
    ("env", "level"),
    [
        ({"DESKI_LOG_LEVEL": "DEBUG"}, logging.DEBUG),
        ({"DESKI_LOG_LEVEL": "debug"}, logging.DEBUG),
        ({"DESKI_LOG_LEVEL": "WARNING"}, logging.WARNING),
        ({"DESKI_LOG_LEVEL": "LOUD"}, logging.INFO),
        ({}, logging.INFO),
    ],
    ids=["debug", "lowercase", "warning", "invalid-falls-back-to-info", "default"],
)
def test_log_level_comes_from_the_environment(env, level):
    assert resolve_level(env) == level


def test_the_configured_logger_applies_the_environment_level(
    fresh_logging, capsys, monkeypatch
):
    monkeypatch.setenv("DESKI_LOG_LEVEL", "WARNING")
    logger = get_logger("core-test")

    logger.info("info-line")
    logger.warning("warning-line")
    output = emitted(capsys)

    assert "warning-line" in output
    assert "info-line" not in output


def test_a_key_inside_an_exception_arg_is_redacted(fresh_logging, capsys):
    get_logger("core-test").error("failed: %s", RuntimeError(f"bad {KEY}"))

    output = emitted(capsys)
    assert KEY not in output
    assert REDACTED in output


def test_a_key_inside_a_traceback_is_redacted(fresh_logging, capsys):
    try:
        raise ValueError(f"upstream rejected {KEY}")
    except ValueError:
        get_logger("core-test").exception("call failed")

    output = emitted(capsys)
    assert KEY not in output
    assert REDACTED in output


def test_bearer_and_api_key_headers_without_sk_prefix_are_redacted(
    fresh_logging, capsys
):
    get_logger("core-test").warning(
        "Authorization: Bearer arbitrary-secret-token x-api-key: another-secret"
    )

    output = emitted(capsys)
    assert "arbitrary-secret-token" not in output
    assert "another-secret" not in output
    assert "Bearer REDACTED" in output
    assert "x-api-key: REDACTED" in output
