import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.services.credentials import OpenAICredentials

PROFILE = "synthetic-profile-token-for-credentials-only"
AUTH = {"Authorization": f"Bearer {PROFILE}"}
TOKENS = "/api/v1/tokens"
OPENAI = f"{TOKENS}/openai"
ANTHROPIC = f"{TOKENS}/anthropic"
KEY = "synthetic-provider-key"
EMPTY = [
    {"provider": "openai", "configured": False},
    {"provider": "anthropic", "configured": False},
]
CONFIGURED = {"provider": "openai", "configured": True}


def assert_response(response, status, body):
    assert (response.status_code, response.json()) == (status, body)
    assert KEY.strip() not in response.text
    assert KEY.strip() not in str(response.headers)


def test_credentials_metadata_and_restart_isolation(tmp_path, caplog):
    path = tmp_path / "deski.sqlite3"
    with TestClient(create_app(database_path=path, profile_token=PROFILE)) as client:
        assert_response(client.get(TOKENS, headers=AUTH), 200, EMPTY)
        assert_response(
            client.put(OPENAI, headers=AUTH, json={"api_key": KEY}), 200, CONFIGURED
        )
        assert_response(client.get(TOKENS, headers=AUTH), 200, [CONFIGURED, EMPTY[1]])

    with TestClient(create_app(database_path=path, profile_token=PROFILE)) as client:
        assert_response(client.get(TOKENS, headers=AUTH), 200, EMPTY)
    assert KEY.strip() not in caplog.text


@pytest.mark.parametrize(
    "headers",
    [
        [],
        [("Authorization", "Bearer synthetic-wrong-bearer")],
        list(AUTH.items()) * 2,
    ],
)
def test_unauthorized_requests_leave_credentials_unchanged(tmp_path, headers):
    with TestClient(
        create_app(database_path=tmp_path / "deski.sqlite3", profile_token=PROFILE)
    ) as client:
        denied = {"detail": "Token request failed"}
        for response in (
            client.get(TOKENS, headers=headers),
            client.put(OPENAI, headers=headers, json={"api_key": KEY}),
        ):
            assert_response(response, 401, denied)
            assert "www-authenticate" not in response.headers
        assert_response(client.get(TOKENS, headers=AUTH), 200, EMPTY)


def test_token_write_rejections_preserve_metadata(tmp_path, caplog):
    with TestClient(
        create_app(database_path=tmp_path / "deski.sqlite3", profile_token=PROFILE)
    ) as client:
        for path, payload, status, detail in (
            (ANTHROPIC, {"api_key": KEY}, 503, "Token service unavailable"),
            (f"{TOKENS}/claude", {"api_key": KEY}, 422, "Invalid token request"),
            (OPENAI, {"api_key": " "}, 422, "Invalid token request"),
            (OPENAI, {"api_key": f" {KEY} "}, 422, "Token request failed"),
            (OPENAI, {"api_key": KEY, "extra": KEY}, 422, "Invalid token request"),
        ):
            assert_response(
                client.put(path, headers=AUTH, json=payload), status, {"detail": detail}
            )
            assert_response(client.get(TOKENS, headers=AUTH), 200, EMPTY)
    assert KEY.strip() not in caplog.text


def test_missing_profile_configuration_preserves_unavailable_contract(tmp_path):
    with TestClient(create_app(database_path=tmp_path / "deski.sqlite3")) as client:
        unavailable = {"detail": "Token service unavailable"}
        assert_response(client.get(TOKENS, headers=AUTH), 503, unavailable)
        assert_response(
            client.put(OPENAI, headers=AUTH, json={"api_key": KEY}), 503, unavailable
        )
        assert_response(
            client.put(OPENAI, headers=AUTH, json={"api_key": None}), 503, unavailable
        )


def test_current_credential_preserves_exact_value_and_observes_replacement():
    credentials = OpenAICredentials()
    assert credentials.current() is None
    credentials.replace(KEY)
    assert credentials.current() == KEY
    credentials.replace("synthetic-replacement")
    assert credentials.current() == "synthetic-replacement"
