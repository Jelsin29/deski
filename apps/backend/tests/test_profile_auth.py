"""Every protected route demands the profile token and fails closed without it."""

import pytest

ORDINARY_DENIAL = {"detail": "Profile authorization required"}
TOKEN_DENIAL = {"detail": "Token request failed"}
PROTECTED_ROUTES = {
    "chats": ("GET", "/chats", None, ORDINARY_DENIAL, "History service unavailable"),
    "messages": (
        "GET",
        "/chats/c/messages",
        None,
        ORDINARY_DENIAL,
        "History service unavailable",
    ),
    "delete-chat": (
        "DELETE",
        "/chats/c",
        None,
        ORDINARY_DENIAL,
        "History service unavailable",
    ),
    "settings": (
        "GET",
        "/settings",
        None,
        ORDINARY_DENIAL,
        "Settings service unavailable",
    ),
    "update-settings": (
        "PATCH",
        "/settings",
        {"model": "rejected"},
        ORDINARY_DENIAL,
        "Settings service unavailable",
    ),
    "documents": (
        "POST",
        "/documents",
        {"document_name": "n", "content": "c"},
        ORDINARY_DENIAL,
        "Document service unavailable",
    ),
    "delete-document": (
        "DELETE",
        "/documents/d",
        None,
        ORDINARY_DENIAL,
        "Document service unavailable",
    ),
    "chat": (
        "POST",
        "/chat",
        {"message": "hello"},
        ORDINARY_DENIAL,
        "Chat service unavailable",
    ),
    "chat-stream": (
        "POST",
        "/chat/stream",
        {"message": "hello"},
        ORDINARY_DENIAL,
        "Chat service unavailable",
    ),
    "token-status": (
        "GET",
        "/tokens",
        None,
        TOKEN_DENIAL,
        "Token service unavailable",
    ),
    "token-configure": (
        "PUT",
        "/tokens/openai",
        {"api_key": "synthetic-provider-key"},
        TOKEN_DENIAL,
        "Token service unavailable",
    ),
    "token-invalid-body": (
        "PUT",
        "/tokens/openai",
        {"api_key": None},
        TOKEN_DENIAL,
        "Token service unavailable",
    ),
}
BAD_CREDENTIALS = {
    "no-header": lambda token: [],
    "wrong-token": lambda token: [("Authorization", "Bearer synthetic-wrong-bearer")],
    "bearer-without-token": lambda token: [("Authorization", "Bearer")],
    "other-scheme": lambda token: [("Authorization", f"Basic {token}")],
    "repeated-header": lambda token: [("Authorization", f"Bearer {token}")] * 2,
}
ROUTES = pytest.mark.parametrize(
    ("method", "path", "body", "denial", "unavailable"),
    PROTECTED_ROUTES.values(),
    ids=PROTECTED_ROUTES.keys(),
)


def call(client, method, path, body, headers=()):
    return client.request(method, f"/api/v1{path}", json=body, headers=list(headers))


@ROUTES
@pytest.mark.parametrize("credentials", BAD_CREDENTIALS.values(), ids=BAD_CREDENTIALS)
def test_missing_or_wrong_credentials_are_denied(
    open_client, profile_token, method, path, body, denial, unavailable, credentials
):
    client = open_client(authorized=False)

    response = call(client, method, path, body, credentials(profile_token))

    assert (response.status_code, response.json()) == (401, denial)


@ROUTES
def test_denial_challenges_for_a_bearer_token_except_on_token_routes(
    open_client, method, path, body, denial, unavailable
):
    client = open_client(authorized=False)

    response = call(client, method, path, body)

    expected = "Bearer" if denial is ORDINARY_DENIAL else None
    assert response.headers.get("www-authenticate") == expected


@ROUTES
def test_denied_requests_change_nothing(
    open_client, database_path, method, path, body, denial, unavailable
):
    client = open_client(authorized=False)
    stored = database_path.read_bytes()

    call(client, method, path, body)

    assert database_path.read_bytes() == stored


def test_denied_token_write_leaves_every_provider_unconfigured(
    open_client, profile_token
):
    client = open_client(authorized=False)
    client.put("/api/v1/tokens/openai", json={"api_key": "synthetic-provider-key"})

    response = client.get(
        "/api/v1/tokens", headers={"Authorization": f"Bearer {profile_token}"}
    )

    assert [item["configured"] for item in response.json()] == [False] * 3


@ROUTES
def test_unconfigured_profile_makes_the_route_unavailable(
    open_client, method, path, body, denial, unavailable
):
    client = open_client(token=None)

    response = call(client, method, path, body)

    assert (response.status_code, response.json()) == (503, {"detail": unavailable})


def test_trailing_slash_and_encoded_slash_never_redirect_or_mutate(local_client):
    created = local_client.post(
        "/api/v1/documents", json={"document_name": "a.txt", "content": "secret"}
    )
    doc_id = created.json()["document_id"]

    for method, path in [
        ("GET", "/api/v1/chats/"),
        ("GET", "/api/v1/settings/"),
        ("DELETE", f"/api/v1/documents/{doc_id}/"),
        ("DELETE", f"/api/v1/documents/{doc_id}%2F"),
        ("DELETE", "/api/v1/chats/c1%2F"),
    ]:
        response = local_client.request(
            method, path, headers={"Host": "evil.example"}, follow_redirects=False
        )
        assert response.status_code == 404
        assert "location" not in response.headers

    # Confirm the document was not deleted via a trailing-slash redirect.
    still_there = local_client.delete(f"/api/v1/documents/{doc_id}")
    assert still_there.status_code == 204
