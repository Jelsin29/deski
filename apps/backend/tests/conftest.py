"""Fixtures shared by the backend tests: HTTP access, doubles and a profile app."""

import asyncio
import logging
from contextlib import ExitStack

import pytest
from fastapi.testclient import TestClient
from httpx import ASGITransport, AsyncClient

from app.main import create_app

PROFILE_TOKEN = "synthetic-profile-token-for-local-tests-only"
PROVIDER_KEY = "synthetic-provider-key"


class FailingService:
    """Service double whose every method raises ``result`` or returns it.

    An exception is raised; anything else (for example an invalid payload) is
    returned as the service's answer.
    """

    def __init__(self, result):
        self.result = result

    def __getattr__(self, name):
        async def respond(*args, **kwargs):
            if isinstance(self.result, Exception):
                raise self.result
            return self.result

        return respond


@pytest.fixture
def failing_service():
    return FailingService


@pytest.fixture
def unreachable_service():
    """A service that turns any call into a server error the test would notice."""
    return FailingService(AssertionError("service must not be called"))


@pytest.fixture
def app():
    """A composed app that never ran its lifespan, so its services are not wired."""
    return create_app()


@pytest.fixture
def api(app):
    """Call the unwired app over ASGI.

    Server errors come back as responses instead of raising into the test.
    """

    def send(method, path, **kwargs):
        async def request():
            async with AsyncClient(
                transport=ASGITransport(app=app, raise_app_exceptions=False),
                base_url="http://test",
            ) as client:
                return await client.request(method, path, **kwargs)

        return asyncio.run(request())

    return send


@pytest.fixture
def override(app):
    """Replace one dependency of the unwired app for the current test."""

    def install(dependency, fake):
        app.dependency_overrides[dependency] = lambda: fake

    return install


@pytest.fixture
def deski_logs(caplog):
    """Capture the ``deski`` loggers, which do not propagate to the root logger."""
    logger = logging.getLogger("deski")
    logger.addHandler(caplog.handler)
    yield caplog
    logger.removeHandler(caplog.handler)


@pytest.fixture
def profile_token():
    return PROFILE_TOKEN


@pytest.fixture
def provider_key():
    return PROVIDER_KEY


@pytest.fixture
def database_path(tmp_path):
    return tmp_path / "profile" / "deski.sqlite3"


@pytest.fixture
def open_client(database_path):
    """Start a composed app on the test database; every client is closed after."""
    clients = ExitStack()

    def open_(*, token=PROFILE_TOKEN, authorized=True, transport=None, **options):
        client = TestClient(
            create_app(
                database_path=database_path,
                profile_token=token,
                provider_transport=transport,
            ),
            headers={"Authorization": f"Bearer {PROFILE_TOKEN}"} if authorized else {},
            **options,
        )
        return clients.enter_context(client)

    with clients:
        yield open_


@pytest.fixture
def local_client(open_client):
    return open_client()
