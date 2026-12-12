"""The collection guard must not capture the canonical token routes."""

from app.api.v1.contracts import TokenResponse
from app.api.v1.dependencies import get_token_service

SECRET = "private-canary"
PROVIDERS = ["openai", "anthropic", "deepseek"]


class InMemoryTokens:
    def __init__(self):
        self.configured = set()

    async def status(self):
        return [
            TokenResponse(provider=name, configured=name in self.configured)
            for name in PROVIDERS
        ]

    async def configure(self, provider, payload):
        self.configured.add(provider.value)
        return TokenResponse(provider=provider, configured=True)


def test_provider_put_is_served_and_later_reflected_by_collection_get(api, override):
    override(get_token_service, InMemoryTokens())

    put = api("PUT", "/api/v1/tokens/openai", json={"api_key": SECRET})
    status = api("GET", "/api/v1/tokens", follow_redirects=False)

    assert (put.status_code, put.json()) == (
        200,
        {"provider": "openai", "configured": True},
    )
    assert (status.status_code, status.json()) == (
        200,
        [
            {"provider": "openai", "configured": True},
            {"provider": "anthropic", "configured": False},
            {"provider": "deepseek", "configured": False},
        ],
    )


def test_canonical_token_routes_never_redirect_or_echo_the_secret(api, override):
    override(get_token_service, InMemoryTokens())

    responses = [
        api("PUT", "/api/v1/tokens/openai", json={"api_key": SECRET}),
        api("GET", "/api/v1/tokens", follow_redirects=False),
    ]

    for response in responses:
        assert "location" not in response.headers
        assert SECRET not in response.text + str(response.headers)
