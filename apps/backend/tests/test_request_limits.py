"""Request body cap, exercised through the composed application."""

import sqlite3
from contextlib import closing

import pytest
from fastapi.testclient import TestClient

from app.core.request_limits import MAX_REQUEST_BODY_BYTES, BodyLimitMiddleware
from app.main import create_app

TOKEN = "synthetic-profile-token-for-request-limits-tests"
SMALL_CAP = 1_000
JSON_HEADERS = {"Content-Type": "application/json"}


@pytest.fixture
def database_path(tmp_path):
    return tmp_path / "profile" / "deski.sqlite3"


def make_client(database_path, max_body_bytes=None):
    application = create_app(database_path=database_path, profile_token=TOKEN)
    if max_body_bytes is not None:
        # The stack is built on first request, so a tighter cap can be added.
        application.add_middleware(BodyLimitMiddleware, max_body_bytes=max_body_bytes)
    return TestClient(application, headers={"Authorization": f"Bearer {TOKEN}"})


def stored_documents(database_path):
    with closing(sqlite3.connect(database_path)) as connection:
        return connection.execute("SELECT COUNT(*) FROM documents").fetchone()[0]


def test_oversized_body_is_rejected_and_nothing_is_stored(database_path):
    with make_client(database_path, SMALL_CAP) as client:
        response = client.post(
            "/api/v1/documents",
            content=b'{"document_name":"n","content":"' + b"x" * SMALL_CAP + b'"}',
            headers=JSON_HEADERS,
        )
    assert (response.status_code, response.json()) == (
        413,
        {"detail": "Request too large"},
    )
    assert stored_documents(database_path) == 0


def test_body_exactly_at_cap_still_reaches_validation(database_path):
    with make_client(database_path, SMALL_CAP) as client:
        response = client.post(
            "/api/v1/documents", content=b"x" * SMALL_CAP, headers=JSON_HEADERS
        )
    assert (response.status_code, response.json()) == (
        422,
        {"detail": "Invalid request"},
    )


def test_token_route_keeps_its_safe_detail_when_oversized(database_path):
    with make_client(database_path, SMALL_CAP) as client:
        response = client.put(
            "/api/v1/tokens/openai",
            content=b'{"api_key":"' + b"k" * SMALL_CAP + b'"}',
            headers=JSON_HEADERS,
        )
    assert (response.status_code, response.json()) == (
        413,
        {"detail": "Token request failed"},
    )


def test_default_cap_admits_a_full_document_and_rejects_beyond_it(database_path):
    with make_client(database_path) as client:
        created = client.post(
            "/api/v1/documents",
            json={"document_name": "notes", "content": "x" * 1_000_000},
        )
        oversized = client.post(
            "/api/v1/documents",
            content=b"x" * (MAX_REQUEST_BODY_BYTES + 1),
            headers=JSON_HEADERS,
        )
    assert created.status_code == 200
    assert (oversized.status_code, oversized.json()) == (
        413,
        {"detail": "Request too large"},
    )
    assert stored_documents(database_path) == 1


def chunked_body(size):
    """A generator body: sent chunked, so it declares no Content-Length."""
    for _ in range(size // 100):
        yield b"x" * 100


@pytest.mark.parametrize(
    "headers",
    [JSON_HEADERS, {**JSON_HEADERS, "Content-Length": "10"}],
    ids=["no-content-length", "understated-content-length"],
)
def test_declared_length_is_not_trusted_when_the_body_exceeds_the_cap(
    database_path, headers
):
    with make_client(database_path, SMALL_CAP) as client:
        response = client.post(
            "/api/v1/documents",
            content=chunked_body(2 * SMALL_CAP),
            headers=headers,
        )
    assert (response.status_code, response.json()) == (
        413,
        {"detail": "Request too large"},
    )
    assert stored_documents(database_path) == 0


def test_unauthenticated_oversized_body_is_rejected_before_reading_chunks(
    database_path,
):
    application = create_app(database_path=database_path, profile_token=TOKEN)
    chunks_read = 0

    def tracked_body():
        nonlocal chunks_read
        for _ in range(10):
            chunks_read += 1
            yield b"x" * SMALL_CAP

    with TestClient(application) as client:
        response = client.post(
            "/api/v1/documents", content=tracked_body(), headers=JSON_HEADERS
        )

    assert (response.status_code, response.json()) == (
        401,
        {"detail": "Profile authorization required"},
    )
    assert response.headers.get("www-authenticate") == "Bearer"
    assert chunks_read == 0


def test_unauthenticated_malformed_json_returns_401_not_422(database_path):
    application = create_app(database_path=database_path, profile_token=TOKEN)
    with TestClient(application) as client:
        doc_response = client.post(
            "/api/v1/documents", content=b"{bad", headers=JSON_HEADERS
        )
        token_response = client.put(
            "/api/v1/tokens/openai", content=b"{bad", headers=JSON_HEADERS
        )

    assert (doc_response.status_code, doc_response.json()) == (
        401,
        {"detail": "Profile authorization required"},
    )
    assert doc_response.headers.get("www-authenticate") == "Bearer"
    assert (token_response.status_code, token_response.json()) == (
        401,
        {"detail": "Token request failed"},
    )
    assert "www-authenticate" not in token_response.headers
