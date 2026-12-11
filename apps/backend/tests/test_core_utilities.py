import hashlib
import hmac
import logging

from app.core.config import AppConfig
from app.core.logging import SensitiveDataFilter, get_logger, setup_logging
from app.core.security import (
    validate_provider,
    validate_token_format,
    verify_active_credential,
)
from app.services.credentials import ProviderCredentials


def test_config_reads_environment_and_hashes_without_echoing_secret(
    monkeypatch, tmp_path
):
    database = tmp_path / "deski.sqlite3"
    monkeypatch.setenv("DESKI_DB_PATH", str(database))
    monkeypatch.setenv("DESKI_HASH_KEY", "test-hash-key")
    monkeypatch.setenv("DESKI_LOG_LEVEL", "warning")
    config = AppConfig.from_env()

    assert config.db_path == str(database)
    assert config.log_level == "WARNING"
    assert (
        config.hash_secret("credential")
        == hmac.new(b"test-hash-key", b"credential", hashlib.sha256).hexdigest()
    )
    assert config.hash_secret("other") != config.hash_secret("credential")


def test_provider_validation_and_active_credential_comparison():
    assert validate_provider("openai")
    assert validate_provider("anthropic")
    assert validate_provider("deepseek")
    assert not validate_provider("unknown")
    assert validate_token_format("openai", "sk-test-key") == (True, None)
    assert validate_token_format("anthropic", "sk-ant-test-key") == (True, None)
    assert validate_token_format("deepseek", "synthetic-key") == (True, None)
    for provider, key in (
        ("unknown", "sk-test-key"),
        ("openai", ""),
        ("openai", "sk-contains space"),
        ("openai", "wrong-prefix"),
        ("anthropic", "sk-test-key"),
    ):
        assert validate_token_format(provider, key)[0] is False

    credentials = ProviderCredentials()
    assert not verify_active_credential(credentials)
    credentials.replace("sk-test-key")
    assert verify_active_credential(credentials)
    assert verify_active_credential(credentials, "sk-test-key")
    assert not verify_active_credential(credentials, "sk-other-key")
    credentials.replace("invalid credential")
    assert not verify_active_credential(credentials)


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

    logger = logging.getLogger("deski")
    original = (logger.level, logger.propagate, list(logger.handlers))
    try:
        assert setup_logging("WARNING").level == logging.WARNING
        assert get_logger("core-test").name == "deski.core-test"
    finally:
        logger.setLevel(original[0])
        logger.propagate = original[1]
        logger.handlers = original[2]


def test_logging_filter_keeps_non_string_messages_untouched():
    message = {"key": "sk-abcdefgh123"}
    record = logging.LogRecord("deski", logging.INFO, __file__, 1, message, (), None)

    assert SensitiveDataFilter().filter(record)
    assert record.msg is message
