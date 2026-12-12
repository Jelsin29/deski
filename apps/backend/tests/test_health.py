from app.core.profile_token import CHALLENGE_HEADER, PROOF_HEADER, server_proof


def test_health_reports_ok(api):
    response = api("GET", "/api/v1/health")

    assert response.status_code == 200
    assert response.headers["content-type"] == "application/json"
    assert response.json() == {"status": "ok"}
    assert PROOF_HEADER.lower() not in response.headers


def test_health_returns_server_proof_for_valid_challenge(open_client, profile_token):
    challenge = "a" * 32
    client = open_client(authorized=False)

    response = client.get("/api/v1/health", headers={CHALLENGE_HEADER: challenge})

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}
    assert response.headers[PROOF_HEADER] == server_proof(profile_token, challenge)


def test_health_omits_proof_when_challenge_is_invalid_or_token_absent(
    open_client,
):
    client_with_token = open_client(authorized=False)
    bad_challenge = client_with_token.get(
        "/api/v1/health", headers={CHALLENGE_HEADER: "too-short"}
    )
    assert bad_challenge.status_code == 200
    assert PROOF_HEADER.lower() not in bad_challenge.headers

    client_without_token = open_client(token=None, authorized=False)
    no_token = client_without_token.get(
        "/api/v1/health", headers={CHALLENGE_HEADER: "a" * 32}
    )
    assert no_token.status_code == 200
    assert PROOF_HEADER.lower() not in no_token.headers
