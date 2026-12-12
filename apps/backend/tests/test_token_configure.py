"""HTTP mapping of the token routes; secrets never leave in a response or log."""

import pytest
from fastapi import HTTPException

from app.api.v1.contracts import TokenRequest, TokenResponse
from app.api.v1.dependencies import get_token_service

SECRET = "sentinel-not-a-real-credential"
INVALID_TOKEN_REQUEST = {"detail": "Invalid token request"}
ROUTES = {
    "status": ("GET", "/api/v1/tokens", None),
    "configure": ("PUT", "/api/v1/tokens/openai", {"api_key": SECRET}),
}


class AcceptingTokens:
    async def configure(self, provider, payload):
        return TokenResponse(provider=provider, configured=True)


def test_unwired_token_service_is_unavailable(api):
    response = api("PUT", "/api/v1/tokens/openai", json={"api_key": SECRET})

    assert response.status_code == 503
    assert response.json() == {"detail": "Token service unavailable"}


@pytest.mark.parametrize(
    ("provider", "key"),
    [("openai", SECRET), ("anthropic", "x"), ("openai", "k" * 4096)],
    ids=["typical", "shortest", "longest"],
)
def test_valid_key_is_acknowledged_with_metadata_only(api, override, provider, key):
    override(get_token_service, AcceptingTokens())

    response = api("PUT", f"/api/v1/tokens/{provider}", json={"api_key": key})

    assert (response.status_code, response.json()) == (
        200,
        {"provider": provider, "configured": True},
    )


def test_token_request_hides_the_key_from_its_repr():
    assert SECRET not in repr(TokenRequest(api_key=SECRET))


INVALID_TOKEN_REQUESTS = {
    "missing-key": ("openai", {"json": {}}),
    "empty-key": ("openai", {"json": {"api_key": ""}}),
    "blank-key": ("openai", {"json": {"api_key": " "}}),
    "key-too-long": ("openai", {"json": {"api_key": "k" * 4097}}),
    "null-key": ("openai", {"json": {"api_key": None}}),
    "numeric-key": ("openai", {"json": {"api_key": 123}}),
    "nested-key": ("openai", {"json": {"api_key": {"nested": SECRET}}}),
    "secret-as-field-name": ("openai", {"json": {"api_key": SECRET, SECRET: SECRET}}),
    "unknown-provider": (SECRET, {"json": {"api_key": SECRET}}),
    "malformed-json": ("openai", {"content": '{"api_key":"' + SECRET}),
}


@pytest.mark.parametrize(
    ("provider", "request_options"),
    INVALID_TOKEN_REQUESTS.values(),
    ids=INVALID_TOKEN_REQUESTS.keys(),
)
def test_invalid_token_request_is_rejected_before_reaching_the_service(
    api, override, unreachable_service, provider, request_options
):
    override(get_token_service, unreachable_service)

    response = api("PUT", f"/api/v1/tokens/{provider}", **request_options)

    assert response.status_code == 422
    assert response.json() == INVALID_TOKEN_REQUEST


@pytest.mark.parametrize(
    ("provider", "request_options"),
    INVALID_TOKEN_REQUESTS.values(),
    ids=INVALID_TOKEN_REQUESTS.keys(),
)
def test_invalid_token_request_never_logs_the_secret(
    api, override, unreachable_service, deski_logs, provider, request_options
):
    override(get_token_service, unreachable_service)

    api("PUT", f"/api/v1/tokens/{provider}", **request_options)

    assert SECRET not in deski_logs.text


SERVICE_FAILURES = [
    pytest.param(
        HTTPException(503, SECRET), 503, "Token service unavailable", id="unavailable"
    ),
    pytest.param(
        HTTPException(400, SECRET, headers={"leak": SECRET}),
        400,
        "Token request failed",
        id="http-error-with-headers",
    ),
    pytest.param(RuntimeError(SECRET), 500, "Token service failed", id="exception"),
    pytest.param(
        {"provider": SECRET, "configured": True},
        500,
        "Token service failed",
        id="invalid-response",
    ),
]


@pytest.mark.parametrize("route", ROUTES.values(), ids=ROUTES.keys())
@pytest.mark.parametrize(("failure", "status", "detail"), SERVICE_FAILURES)
def test_token_service_failure_becomes_a_fixed_response(
    api, override, failing_service, route, failure, status, detail
):
    method, path, body = route
    override(get_token_service, failing_service(failure))

    response = api(method, path, json=body)

    assert response.status_code == status
    assert response.json() == {"detail": detail}


@pytest.mark.parametrize("route", ROUTES.values(), ids=ROUTES.keys())
@pytest.mark.parametrize(("failure", "status", "detail"), SERVICE_FAILURES)
def test_token_service_failure_never_leaks_into_headers_or_logs(
    api, override, failing_service, deski_logs, route, failure, status, detail
):
    method, path, body = route
    override(get_token_service, failing_service(failure))

    response = api(method, path, json=body)

    assert SECRET not in str(response.headers)
    assert SECRET not in deski_logs.text
