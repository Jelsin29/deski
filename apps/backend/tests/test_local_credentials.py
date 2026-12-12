import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.services.credentials import ProviderCredentials

TOKENS = "/api/v1/tokens"
OPENAI = f"{TOKENS}/openai"
KEY = "synthetic-provider-key"
EMPTY = [
    {"provider": "openai", "configured": False},
    {"provider": "anthropic", "configured": False},
    {"provider": "deepseek", "configured": False},
]
CONFIGURED = {"provider": "openai", "configured": True}


def assert_response(response, status, body):
    """Assert the exchange and that it never echoed the provider key."""
    assert (response.status_code, response.json()) == (status, body)
    assert KEY.strip() not in response.text
    assert KEY.strip() not in str(response.headers)


def test_a_new_profile_has_no_configured_provider(local_client):
    assert_response(local_client.get(TOKENS), 200, EMPTY)


def test_configuring_a_key_acknowledges_with_metadata_only(local_client):
    response = local_client.put(OPENAI, json={"api_key": KEY})

    assert_response(response, 200, CONFIGURED)


def test_status_reports_which_provider_is_configured(local_client):
    local_client.put(OPENAI, json={"api_key": KEY})

    assert_response(local_client.get(TOKENS), 200, [CONFIGURED, *EMPTY[1:]])


def test_keys_are_forgotten_when_the_application_restarts(
    database_path, profile_token, deski_logs
):
    headers = {"Authorization": f"Bearer {profile_token}"}
    with TestClient(
        create_app(database_path=database_path, profile_token=profile_token),
        headers=headers,
    ) as client:
        client.put(OPENAI, json={"api_key": KEY})

    with TestClient(
        create_app(database_path=database_path, profile_token=profile_token),
        headers=headers,
    ) as client:
        assert_response(client.get(TOKENS), 200, EMPTY)
    assert KEY.strip() not in deski_logs.text


@pytest.mark.parametrize(
    ("path", "payload", "detail"),
    [
        (f"{TOKENS}/claude", {"api_key": KEY}, "Invalid token request"),
        (OPENAI, {"api_key": " "}, "Invalid token request"),
        (OPENAI, {"api_key": f" {KEY} "}, "Token request failed"),
        (OPENAI, {"api_key": KEY, "extra": KEY}, "Invalid token request"),
    ],
    ids=["unknown-provider", "blank-key", "key-with-spaces", "unknown-field"],
)
def test_a_rejected_key_is_not_stored(local_client, deski_logs, path, payload, detail):
    response = local_client.put(path, json=payload)

    assert_response(response, 422, {"detail": detail})
    assert_response(local_client.get(TOKENS), 200, EMPTY)
    assert KEY.strip() not in deski_logs.text


def test_a_new_credential_store_holds_nothing():
    assert ProviderCredentials().current() is None


def test_the_credential_is_kept_exactly_as_given():
    credentials = ProviderCredentials()

    credentials.replace(KEY)

    assert credentials.current() == KEY


def test_a_replacement_supersedes_the_previous_credential():
    credentials = ProviderCredentials()
    credentials.replace(KEY)

    credentials.replace("synthetic-replacement")

    assert credentials.current() == "synthetic-replacement"
