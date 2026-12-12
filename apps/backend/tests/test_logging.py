import logging

from app.core.logging import SensitiveDataFilter, get_logger


def test_logging_redacts_key_in_message_and_arguments():
    record = logging.LogRecord(
        "deski", logging.INFO, __file__, 1, "key=%s", ("sk-abcdefgh123",), None
    )
    assert SensitiveDataFilter().filter(record)
    assert record.getMessage() == "key=sk-REDACTED"
    assert SensitiveDataFilter().filter(
        logging.LogRecord(
            "deski", logging.INFO, __file__, 1, "sk-abcdefgh123", (), None
        )
    )


def test_get_logger_returns_named_child_with_redacting_handler_once():
    logger = get_logger("core-test")
    get_logger("another")
    parent = logging.getLogger("deski")

    assert logger.name == "deski.core-test"
    assert not parent.propagate
    redacting = [
        h
        for h in parent.handlers
        if any(isinstance(f, SensitiveDataFilter) for f in h.filters)
    ]
    assert len(redacting) == 1


def test_logging_filter_keeps_non_string_messages_untouched():
    message = {"key": "sk-abcdefgh123"}
    record = logging.LogRecord("deski", logging.INFO, __file__, 1, message, (), None)

    assert SensitiveDataFilter().filter(record)
    assert record.msg is message
