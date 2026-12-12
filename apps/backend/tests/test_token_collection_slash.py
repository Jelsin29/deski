"""Token path guards: odd slashes never redirect, echo a secret or reach a service."""

import pytest

from app.api.v1.dependencies import get_token_service

SECRET = "sentinel-credential"
COLLECTION_METHODS = [
    "GET",
    "PUT",
    "POST",
    "DELETE",
    "HEAD",
    "OPTIONS",
    "PATCH",
    "TRACE",
    "CONNECT",
]
PROVIDER_METHODS = [*COLLECTION_METHODS, "PROPFIND"]
PROVIDER_PATHS = ["openai/", f"{SECRET}/", f"{SECRET}//"]


@pytest.fixture
def guarded(override, unreachable_service):
    override(get_token_service, unreachable_service)


def send_with_secret(api, method, path):
    return api(
        method,
        f"/api/v1/tokens{path}",
        json={"api_key": SECRET},
        follow_redirects=False,
    )


@pytest.mark.parametrize("method", COLLECTION_METHODS)
@pytest.mark.parametrize("slashes", ["/", "//", "///"])
def test_collection_slashes_are_not_found(api, guarded, method, slashes):
    response = send_with_secret(api, method, f"{slashes}?api_key={SECRET}")

    assert response.status_code == 404
    assert response.content == (b"" if method == "HEAD" else b'{"detail":"Not Found"}')


@pytest.mark.parametrize("method", COLLECTION_METHODS)
@pytest.mark.parametrize("slashes", ["/", "//", "///"])
def test_collection_slashes_never_redirect_or_echo_the_secret(
    api, guarded, deski_logs, method, slashes
):
    response = send_with_secret(api, method, f"{slashes}?api_key={SECRET}")

    assert "location" not in response.headers
    assert SECRET not in response.text + str(response.headers) + deski_logs.text


@pytest.mark.parametrize("path", PROVIDER_PATHS)
def test_provider_trailing_slash_is_a_bad_request_for_put(api, guarded, path):
    response = send_with_secret(api, "PUT", f"/{path}")

    assert (response.status_code, response.json()) == (
        400,
        {"detail": "Invalid token path"},
    )


@pytest.mark.parametrize("path", PROVIDER_PATHS)
@pytest.mark.parametrize("method", [m for m in PROVIDER_METHODS if m != "PUT"])
def test_provider_trailing_slash_rejects_other_methods(api, guarded, method, path):
    response = send_with_secret(api, method, f"/{path}")

    assert response.status_code == 405
    assert response.content == (
        b"" if method == "HEAD" else b'{"detail":"Method Not Allowed"}'
    )


def test_provider_path_with_extra_segment_is_not_found(api, guarded):
    response = send_with_secret(api, "PUT", f"/{SECRET}/invalid")

    assert (response.status_code, response.json()) == (404, {"detail": "Not Found"})


@pytest.mark.parametrize("path", PROVIDER_PATHS)
@pytest.mark.parametrize("method", PROVIDER_METHODS)
def test_provider_path_guards_never_redirect_or_echo_the_secret(
    api, guarded, deski_logs, method, path
):
    response = send_with_secret(api, method, f"/{path}")

    assert "location" not in response.headers
    assert SECRET not in response.text + str(response.headers) + deski_logs.text
