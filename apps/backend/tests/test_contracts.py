import asyncio

from httpx import ASGITransport, AsyncClient

from app.main import app


def request(method, path, **kwargs):
    async def send():
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            return await client.request(method, f"/api/v1{path}", **kwargs)

    return asyncio.run(send())


def test_openapi_contracts():
    schema = app.openapi()
    for path, methods in {
        "/chat": ["post"],
        "/documents": ["post"],
        "/settings": ["get", "patch"],
        "/tokens/{provider}": ["put"],
    }.items():
        for method in methods:
            assert "503" in schema["paths"][f"/api/v1{path}"][method]["responses"]
    token = schema["components"]["schemas"]["TokenRequest"]
    assert token["properties"]["api_key"]["writeOnly"] is True
    assert token["properties"]["api_key"]["format"] == "password"
    assert "example" not in str(token).lower()
    assert schema["components"]["schemas"]["Provider"]["enum"] == [
        "openai",
        "anthropic",
        "deepseek",
    ]
    response = schema["components"]["schemas"]["TokenResponse"]
    assert set(response["properties"]) == {"provider", "configured"}
    chat = schema["paths"]["/api/v1/chat"]["post"]
    assert chat["responses"]["404"]["content"]["application/json"]["schema"][
        "$ref"
    ] == ("#/components/schemas/ErrorResponse")
    chat_response = schema["components"]["schemas"]["ChatResponse"]
    assert {"chat_id", "message_id", "message"} <= set(chat_response["required"])
    reply = chat_response["properties"]["message"]
    assert reply["maxLength"] == 100000
    assert reply["minLength"] == 1
    assert reply["pattern"] == r"\S"
    history_content = schema["components"]["schemas"]["HistoryMessage"]["properties"][
        "content"
    ]
    assert history_content["maxLength"] == 100000
    assert history_content["minLength"] == 1
    assert history_content["pattern"] == r"\S"
    delta_text = schema["components"]["schemas"]["StreamDeltaData"]["properties"][
        "text"
    ]
    assert delta_text["maxLength"] == 100000
    # Empty SSE delta frames stay allowed on the wire.
    assert "minLength" not in delta_text
    chat_summary = schema["components"]["schemas"]["ChatSummary"]
    assert {"chat_id", "title", "created_at", "updated_at"} <= set(
        chat_summary["required"]
    )


def test_public_settings_patch_schema_matches_runtime():
    async def fetch_schema():
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            return await client.get("/openapi.json")

    response = asyncio.run(fetch_schema())
    assert response.status_code == 200
    patch = response.json()["components"]["schemas"]["SettingsPatch"]
    assert patch == {
        "title": "SettingsPatch",
        "type": "object",
        "additionalProperties": False,
        "minProperties": 1,
        "properties": {
            "provider": {"$ref": "#/components/schemas/Provider"},
            "model": {
                "title": "Model",
                "type": "string",
                "minLength": 1,
                "maxLength": 128,
                "pattern": r"\S",
            },
        },
    }


def test_ordinary_validation_has_safe_string_detail():
    from app.api.v1.dependencies import get_chat_service

    app.dependency_overrides[get_chat_service] = lambda: object()
    try:
        response = request("POST", "/chat", json={"message": 123})
        assert response.status_code == 422
        assert response.json() == {"detail": "Invalid request"}
    finally:
        app.dependency_overrides.clear()


def test_token_trailing_slash_never_redirects_or_calls_service():
    from app.api.v1.contracts import TokenResponse
    from app.api.v1.dependencies import get_token_service

    secret = "sentinel-independent-credential"
    calls = []
    state = {"configured": False}

    class FakeTokens:
        async def configure(self, provider, payload):
            calls.append(provider)
            state["configured"] = True
            return TokenResponse(provider=provider, configured=True)

    app.dependency_overrides[get_token_service] = lambda: FakeTokens()
    try:
        for method in [
            "PUT",
            "GET",
            "POST",
            "PATCH",
            "DELETE",
            "HEAD",
            "OPTIONS",
            "TRACE",
            "CONNECT",
            "PROPFIND",
        ]:
            for provider in [secret, "openai", f"{secret}/"]:
                response = request(
                    method,
                    f"/tokens/{provider}/",
                    json={"api_key": secret},
                    follow_redirects=False,
                )
                code = 400 if method == "PUT" else 405
                assert response.status_code == code, (
                    f"status={response.status_code}, "
                    f"Location={response.headers.get('location')}"
                )
                assert "location" not in response.headers
                if method == "HEAD":
                    assert response.content == b""
                else:
                    detail = (
                        "Invalid token path"
                        if method == "PUT"
                        else "Method Not Allowed"
                    )
                    assert response.json() == {"detail": detail}
                assert secret not in response.text
                assert secret not in str(response.headers)
                assert calls == []
                assert state == {"configured": False}
        response = request(
            "PUT",
            f"/tokens/{secret}/invalid",
            json={"api_key": secret},
            follow_redirects=False,
        )
        assert response.status_code == 404
        assert response.json() == {"detail": "Not Found"}
        assert "location" not in response.headers
        assert calls == []
        assert state == {"configured": False}
    finally:
        app.dependency_overrides.clear()

    response = request("PUT", "/tokens/openai", json={"api_key": secret})
    assert response.status_code == 503
    assert response.json() == {"detail": "Token service unavailable"}
    response = request("GET", "/health")
    assert response.status_code == 200
    assert response.headers["content-type"] == "application/json"
    assert response.json() == {"status": "ok"}


def test_tokens_contract(caplog):
    secret = "sentinel-not-a-real-credential"
    response = request("PUT", "/tokens/openai", json={"api_key": secret})
    assert response.status_code == 503
    assert response.json() == {"detail": "Token service unavailable"}

    from app.api.v1.contracts import TokenResponse
    from app.api.v1.dependencies import get_token_service

    calls = []

    class FakeTokens:
        async def configure(self, provider, payload):
            calls.append((provider.value, payload.api_key.get_secret_value()))
            assert secret not in repr(payload)
            return TokenResponse(provider=provider, configured=True)

    app.dependency_overrides[get_token_service] = lambda: FakeTokens()
    try:
        for provider, key in [
            ("openai", secret),
            ("anthropic", "x"),
            ("openai", "k" * 4096),
        ]:
            response = request("PUT", f"/tokens/{provider}", json={"api_key": key})
            assert response.status_code == 200
            assert response.json() == {"provider": provider, "configured": True}
            assert calls[-1] == (provider, key)
        for provider, payload in [
            ("openai", {}),
            ("openai", {"api_key": ""}),
            ("openai", {"api_key": " "}),
            ("openai", {"api_key": "k" * 4097}),
            ("openai", {"api_key": None}),
            ("openai", {"api_key": 123}),
            ("openai", {"api_key": {"nested": secret}}),
            ("openai", {"api_key": secret, secret: secret}),
            (secret, {"api_key": secret}),
        ]:
            response = request("PUT", f"/tokens/{provider}", json=payload)
            assert response.status_code == 422
            assert response.json() == {"detail": "Invalid token request"}
            assert len(calls) == 3
        response = request("PUT", "/tokens/openai", content='{"api_key":"' + secret)
        assert response.status_code == 422
        assert response.json() == {"detail": "Invalid token request"}
        assert len(calls) == 3
        assert secret not in caplog.text
    finally:
        app.dependency_overrides.clear()


def test_token_service_errors_are_safe(caplog):
    from fastapi import HTTPException

    from app.api.v1.dependencies import get_token_service

    secret = "sentinel-service-error"

    class FailingTokens:
        async def configure(self, provider, payload):
            if isinstance(_failure, Exception):
                raise _failure
            return _failure

    app.dependency_overrides[get_token_service] = lambda: FailingTokens()
    try:
        for _failure, code, detail in [
            (HTTPException(503, secret), 503, "Token service unavailable"),
            (
                HTTPException(400, secret, headers={"leak": secret}),
                400,
                "Token request failed",
            ),
            (RuntimeError(secret), 500, "Token service failed"),
            ({"provider": secret, "configured": True}, 500, "Token service failed"),
        ]:
            response = request("PUT", "/tokens/openai", json={"api_key": secret})
            assert response.status_code == code
            assert response.json() == {"detail": detail}
            assert secret not in str(response.headers)
        assert secret not in caplog.text
    finally:
        app.dependency_overrides.clear()


def test_settings_contract():
    from app.api.v1.contracts import SettingsResponse
    from app.api.v1.dependencies import get_settings_service

    for method, kwargs in [("GET", {}), ("PATCH", {"json": {"model": "new"}})]:
        response = request(method, "/settings", **kwargs)
        assert response.status_code == 503
        assert response.json() == {"detail": "Settings service unavailable"}
    calls = []
    state = {"provider": "openai", "model": "initial"}

    class FakeSettings:
        async def get(self):
            calls.append("get")
            return SettingsResponse(**state)

        async def update(self, payload):
            update = payload.model_dump(exclude_unset=True)
            calls.append(update)
            state.update(update)
            return SettingsResponse(**state)

    app.dependency_overrides[get_settings_service] = lambda: FakeSettings()
    try:
        response = request("GET", "/settings")
        assert response.status_code == 200
        assert response.json() == state
        for patch in [
            {"provider": "anthropic"},
            {"model": "m" * 128},
            {"provider": "openai", "model": "x"},
        ]:
            before = state.copy()
            response = request("PATCH", "/settings", json=patch)
            assert response.status_code == 200
            assert response.json() == before | patch
            assert calls[-1] == patch
        snapshot = state.copy()
        for patch in [
            {},
            {"provider": None},
            {"provider": "claude"},
            {"model": None},
            {"model": ""},
            {"model": " "},
            {"model": "m" * 129},
            {"other": "x"},
        ]:
            response = request("PATCH", "/settings", json=patch)
            assert response.status_code == 422
            assert response.json() == {"detail": "Invalid request"}
            assert calls == [
                "get",
                {"provider": "anthropic"},
                {"model": "m" * 128},
                {"provider": "openai", "model": "x"},
            ]
            assert state == snapshot
    finally:
        app.dependency_overrides.clear()


def test_documents_contract():
    from app.api.v1.contracts import DocumentResponse
    from app.api.v1.dependencies import get_document_service

    response = request(
        "POST", "/documents", json={"document_name": "Notes", "content": "Text"}
    )
    assert response.status_code == 503
    assert response.json() == {"detail": "Document service unavailable"}
    calls = []

    class FakeDocuments:
        async def create(self, payload):
            calls.append(payload.model_dump())
            return DocumentResponse(
                document_id="doc", document_name=payload.document_name
            )

    app.dependency_overrides[get_document_service] = lambda: FakeDocuments()
    try:
        for name, content in [("N", "T"), ("n" * 255, "t" * 1000000)]:
            response = request(
                "POST", "/documents", json={"document_name": name, "content": content}
            )
            assert response.status_code == 200
            assert response.json() == {"document_id": "doc", "document_name": name}
            assert calls[-1] == {"document_name": name, "content": content}
        for payload in [
            {},
            {"document_name": "", "content": "text"},
            {"document_name": " ", "content": "text"},
            {"document_name": "n" * 256, "content": "text"},
            {"document_name": "Notes", "content": ""},
            {"document_name": "Notes", "content": "\n "},
            {"document_name": "Notes", "content": "t" * 1000001},
            {"document_name": "Notes", "path": "/not-read"},
        ]:
            response = request("POST", "/documents", json=payload)
            assert response.status_code == 422
            assert response.json() == {"detail": "Invalid request"}
            assert len(calls) == 2
    finally:
        app.dependency_overrides.clear()


def test_chat_unavailable_without_service():
    response = request("POST", "/chat", json={"message": "Hello"})
    assert response.status_code == 503
    assert response.json() == {"detail": "Chat service unavailable"}


def test_chat_message_id_opaque_id_bounds():
    from test_errors import request as safe_request

    from app.api.v1.dependencies import get_chat_service

    current_id = "m"

    class FakeChat:
        async def send(self, payload):
            return {
                "chat_id": "conversation",
                "message_id": current_id,
                "message": "Reply",
            }

    app.dependency_overrides[get_chat_service] = lambda: FakeChat()
    try:
        for message_id in ["m", "m" * 128]:
            current_id = message_id
            response = request("POST", "/chat", json={"message": "Hi"})
            assert response.status_code == 200
            assert response.json()["message_id"] == message_id
        for message_id in ["", "m" * 129]:
            current_id = message_id
            response = safe_request("POST", "/api/v1/chat", json={"message": "Hi"})
            assert response.status_code == 500
            assert response.json() == {"detail": "Internal server error"}
    finally:
        app.dependency_overrides.clear()


def test_chat_rejects_invalid_service_message_ids_safely(caplog):
    from test_errors import request as safe_request

    from app.api.v1.dependencies import get_chat_service

    secret = "private-invalid-message-id"
    invalid_responses = [
        {"chat_id": "chat", "message": secret},
        {"chat_id": "chat", "message_id": None, "message": secret},
        {"chat_id": "chat", "message_id": 42, "message": secret},
        {"chat_id": "chat", "message_id": "   ", "message": secret},
    ]

    class FakeChat:
        async def send(self, payload):
            return invalid_responses.pop(0)

    app.dependency_overrides[get_chat_service] = lambda: FakeChat()
    try:
        for _ in range(4):
            response = safe_request("POST", "/api/v1/chat", json={"message": "Hello"})
            assert response.status_code == 500
            assert response.json() == {"detail": "Internal server error"}
            assert response.headers["content-type"] == "application/json"
            assert secret not in response.text
            assert secret not in str(response.headers)
            assert secret not in caplog.text
        assert invalid_responses == []
    finally:
        app.dependency_overrides.clear()


def test_chat_delegates_and_rejects_invalid_input():
    from app.api.v1.contracts import ChatResponse
    from app.api.v1.dependencies import get_chat_service

    calls = []

    class FakeChat:
        async def send(self, payload):
            calls.append(payload.model_dump())
            return ChatResponse(
                chat_id="conversation", message_id="message-1", message="Reply"
            )

    app.dependency_overrides[get_chat_service] = lambda: FakeChat()
    try:
        for payload in [{"message": "H"}, {"message": "Hi", "chat_id": "old"}]:
            response = request("POST", "/chat", json=payload)
            assert response.status_code == 200
            assert response.json() == {
                "chat_id": "conversation",
                "message_id": "message-1",
                "message": "Reply",
            }
        assert calls == [
            {"message": "H", "chat_id": None, "document_ids": []},
            {"message": "Hi", "chat_id": "old", "document_ids": []},
        ]
        for payload in [
            {},
            {"message": ""},
            {"message": "  "},
            {"message": "x" * 10001},
            {"message": "Hi", "chat_id": ""},
            {"message": "Hi", "chat_id": " "},
            {"message": "Hi", "chat_id": "x" * 129},
            {"message": "Hi", "extra": True},
        ]:
            response = request("POST", "/chat", json=payload)
            assert response.status_code == 422
            assert response.json() == {"detail": "Invalid request"}
            assert len(calls) == 2
        response = request(
            "POST", "/chat", json={"message": "x" * 10000, "chat_id": "i" * 128}
        )
        assert response.status_code == 200
        assert response.json() == {
            "chat_id": "conversation",
            "message_id": "message-1",
            "message": "Reply",
        }
        assert calls[-1] == {
            "message": "x" * 10000,
            "chat_id": "i" * 128,
            "document_ids": [],
        }
        response = request("POST", "/chat", json={"message": "H", "chat_id": None})
        assert response.status_code == 200
        assert response.json() == {
            "chat_id": "conversation",
            "message_id": "message-1",
            "message": "Reply",
        }
        assert calls[-1] == {"message": "H", "chat_id": None, "document_ids": []}
    finally:
        app.dependency_overrides.clear()
