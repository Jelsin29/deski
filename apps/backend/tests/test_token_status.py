from app.api.v1.dependencies import get_token_service

SECRET = "sentinel-status-secret"


def test_unwired_token_service_is_unavailable(api):
    response = api("GET", "/api/v1/tokens")

    assert response.status_code == 503
    assert response.json() == {"detail": "Token service unavailable"}


def test_status_lists_configuration_metadata_and_drops_extra_fields(
    api, override, failing_service
):
    reported = [
        {"provider": "openai", "configured": False, "api_key": SECRET},
        {"provider": "anthropic", "configured": True},
        {"provider": "deepseek", "configured": False},
    ]
    override(get_token_service, failing_service(reported))

    response = api("GET", "/api/v1/tokens")

    assert (response.status_code, response.json()) == (
        200,
        [
            {"provider": "openai", "configured": False},
            {"provider": "anthropic", "configured": True},
            {"provider": "deepseek", "configured": False},
        ],
    )
    assert SECRET not in response.text
