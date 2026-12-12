"""Public error contracts; no providers, storage or external I/O."""

import pytest
from fastapi import HTTPException

from app.api.v1.dependencies import get_chat_service

SENTINEL = "sentinel"
FAILURES = [
    pytest.param(HTTPException(409, "Conflict"), 409, "Conflict", id="http-string"),
    pytest.param(
        HTTPException(422, [{"input": SENTINEL}]), 422, "Request failed", id="http-list"
    ),
    pytest.param(
        HTTPException(400, {"private": SENTINEL}), 400, "Request failed", id="http-dict"
    ),
    pytest.param(
        RuntimeError(SENTINEL), 500, "Internal server error", id="unexpected-exception"
    ),
    pytest.param(
        {"chat_id": SENTINEL}, 500, "Internal server error", id="invalid-response"
    ),
]


@pytest.mark.parametrize(("failure", "status", "detail"), FAILURES)
def test_service_failure_becomes_a_json_string_detail(
    api, override, failing_service, failure, status, detail
):
    override(get_chat_service, failing_service(failure))

    response = api("POST", "/api/v1/chat", json={"message": "Hello"})

    assert response.status_code == status
    assert response.headers["content-type"] == "application/json"
    assert response.json() == {"detail": detail}


@pytest.mark.parametrize(("failure", "status", "detail"), FAILURES)
def test_service_failure_never_leaks_into_headers_or_logs(
    api, override, failing_service, deski_logs, failure, status, detail
):
    override(get_chat_service, failing_service(failure))

    response = api("POST", "/api/v1/chat", json={"message": "Hello"})

    assert SENTINEL not in str(response.headers)
    assert SENTINEL not in deski_logs.text


def test_http_error_keeps_the_headers_its_service_set(api, override, failing_service):
    failure = HTTPException(409, "Conflict", headers={"Retry-After": "2"})
    override(get_chat_service, failing_service(failure))

    response = api("POST", "/api/v1/chat", json={"message": "Hello"})

    assert response.headers["retry-after"] == "2"


@pytest.mark.parametrize(
    ("method", "path", "status", "body"),
    [
        ("GET", "/missing", 404, {"detail": "Not Found"}),
        ("POST", "/api/v1/health", 405, {"detail": "Method Not Allowed"}),
    ],
    ids=["unknown-path", "wrong-method"],
)
def test_routing_errors_keep_status_and_json_body(api, method, path, status, body):
    response = api(method, path)

    assert response.status_code == status
    assert response.json() == body
