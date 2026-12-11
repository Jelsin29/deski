import json
from asyncio import to_thread

import httpx
import pytest
from fastapi.testclient import TestClient

from app.db.sqlite import Database
from app.main import create_app

TOKEN = "synthetic-profile-token-for-local-tests-only"
PROVIDER_KEY = "synthetic-provider-key"


@pytest.fixture
def chat_client(tmp_path):
    calls = []
    replies = []

    async def provider(request):
        calls.append(request)
        return await to_thread(replies.pop(0))

    app = create_app(
        database_path=tmp_path / "profile" / "deski.sqlite3",
        profile_token=TOKEN,
        provider_transport=httpx.MockTransport(provider),
    )
    with TestClient(app, headers={"Authorization": f"Bearer {TOKEN}"}) as client:
        yield client, calls, replies


def configure(client):
    response = client.put("/api/v1/tokens/openai", json={"api_key": PROVIDER_KEY})
    assert (response.status_code, response.json()) == (
        200,
        {"provider": "openai", "configured": True},
    )


@pytest.mark.parametrize(
    ("provider_name", "endpoint", "response_body", "expected_header"),
    [
        (
            "deepseek",
            "https://api.deepseek.com/chat/completions",
            {"choices": [{"message": {"content": "DeepSeek reply"}}]},
            "authorization",
        ),
        (
            "anthropic",
            "https://api.anthropic.com/v1/messages",
            {"content": [{"type": "text", "text": "Claude reply"}]},
            "x-api-key",
        ),
    ],
)
def test_selected_provider_uses_its_endpoint_and_credential(
    tmp_path, provider_name, endpoint, response_body, expected_header
):
    calls = []

    def upstream(request):
        calls.append(request)
        return httpx.Response(200, json=response_body)

    app = create_app(
        database_path=tmp_path / "deski.sqlite3",
        profile_token=TOKEN,
        provider_transport=httpx.MockTransport(upstream),
    )
    with TestClient(app, headers={"Authorization": f"Bearer {TOKEN}"}) as client:
        assert (
            client.patch(
                "/api/v1/settings",
                json={"provider": provider_name, "model": "selected-model"},
            ).status_code
            == 200
        )
        assert (
            client.put(
                f"/api/v1/tokens/{provider_name}", json={"api_key": PROVIDER_KEY}
            ).status_code
            == 200
        )
        response = client.post("/api/v1/chat", json={"message": "hello"})
        assert response.status_code == 200
        assert response.json()["message"] in ("DeepSeek reply", "Claude reply")
        chats = client.get("/api/v1/chats").json()
        assert chats[0]["chat_id"] == response.json()["chat_id"]
    assert len(calls) == 1
    assert str(calls[0].url) == endpoint
    assert calls[0].headers[expected_header].endswith(PROVIDER_KEY)
    assert json.loads(calls[0].content)["model"] == "selected-model"


@pytest.mark.parametrize(
    ("provider_name", "event"),
    [
        (
            "deepseek",
            'data: {"choices":[{"delta":{"content":"DeepSeek stream"}}]}\n\n'
            "data: [DONE]\n\n",
        ),
        (
            "anthropic",
            'data: {"type":"content_block_delta",'
            '"delta":{"type":"text_delta","text":"Claude stream"}}\n\n'
            'data: {"type":"message_stop"}\n\n',
        ),
    ],
)
def test_selected_provider_streams_and_persists_reply(tmp_path, provider_name, event):
    requests = []

    def upstream(request):
        requests.append(request)
        return httpx.Response(
            200, text=event, headers={"content-type": "text/event-stream"}
        )

    app = create_app(
        database_path=tmp_path / "deski.sqlite3",
        profile_token=TOKEN,
        provider_transport=httpx.MockTransport(upstream),
    )
    with TestClient(app, headers={"Authorization": f"Bearer {TOKEN}"}) as client:
        client.patch(
            "/api/v1/settings",
            json={"provider": provider_name, "model": "selected-model"},
        ).raise_for_status()
        client.put(
            f"/api/v1/tokens/{provider_name}", json={"api_key": PROVIDER_KEY}
        ).raise_for_status()
        response = client.post("/api/v1/chat/stream", json={"message": "hello"})
        assert response.status_code == 200
        assert "event: delta" in response.text
        assert "event: done" in response.text
        assert client.get("/api/v1/chats").json()
    assert len(requests) == 1
    assert json.loads(requests[0].content)["stream"] is True


def completion(text):
    return httpx.Response(200, json={"choices": [{"message": {"content": text}}]})


def stream(data):
    return httpx.Response(200, text=data, headers={"content-type": "text/event-stream"})


def upload(client, name, content):
    response = client.post(
        "/api/v1/documents", json={"document_name": name, "content": content}
    )
    assert response.status_code == 200
    return response.json()


def test_chat_then_stream_persist_ordered_turns_and_send_only_selected_documents(
    chat_client,
):
    client, calls, replies = chat_client
    configure(client)
    selected = upload(client, "selected.md", "explicit document body")
    upload(client, "unselected.md", "private unselected document body")
    client.patch("/api/v1/settings", json={"model": "test-model"}).raise_for_status()
    replies.extend(
        [
            lambda: completion("first answer"),
            lambda: stream(
                'data: {"choices":[{"delta":{"content":"second answer"}}]}\n\n'
                "data: [DONE]\n\n"
            ),
        ]
    )
    response = client.post(
        "/api/v1/chat",
        json={
            "message": "first question",
            "document_ids": [selected["document_id"]] * 2,
        },
    )
    assert response.status_code == 200
    first = response.json()
    assert first == {
        "chat_id": first["chat_id"],
        "message_id": first["message_id"],
        "message": "first answer",
    }
    response = client.post(
        "/api/v1/chat/stream",
        json={"chat_id": first["chat_id"], "message": "second question"},
    )
    assert response.status_code == 200
    assert response.headers["content-type"] == "text/event-stream; charset=utf-8"
    path = f"/api/v1/chats/{first['chat_id']}/messages"
    history = client.get(path).json()
    second_id = history[-1]["message_id"]
    assert response.text == (
        f'event: start\ndata: {{"chat_id":"{first["chat_id"]}"}}\n\n'
        'event: delta\ndata: {"text":"second answer"}\n\n'
        f'event: done\ndata: {{"message_id":"{second_id}"}}\n\n'
    )
    assert [(item["role"], item["content"], item["documents"]) for item in history] == [
        ("user", "first question", [selected, selected]),
        ("assistant", "first answer", []),
        ("user", "second question", []),
        ("assistant", "second answer", []),
    ]
    assert history[1]["message_id"] == first["message_id"]
    assert len({item["message_id"] for item in history}) == 4
    chats = client.get("/api/v1/chats").json()
    assert [(chat["chat_id"], chat["title"]) for chat in chats] == [
        (first["chat_id"], "first question")
    ]
    assert len(calls) == 2
    for index, request in enumerate(calls):
        assert request.headers["Authorization"] == f"Bearer {PROVIDER_KEY}"
        assert TOKEN not in str(request.headers) + request.content.decode()
        payload = json.loads(request.content)
        assert (payload["model"], payload["stream"]) == ("test-model", bool(index))
        assert "private unselected document body" not in request.content.decode()
    assert calls[0].content.decode().count("explicit document body") == 2
    assert json.loads(calls[1].content)["messages"] == [
        {"role": "user", "content": "first question"},
        {"role": "assistant", "content": "first answer"},
        {"role": "user", "content": "second question"},
    ]


@pytest.mark.parametrize("path", ["/api/v1/chat", "/api/v1/chat/stream"])
def test_chat_rejections_do_not_contact_provider_or_write(chat_client, path):
    client, calls, _ = chat_client
    assert (response := client.post(path, json={"message": "hello"})).status_code == 503
    assert response.content == b'{"detail":"Provider credential not configured"}'
    configure(client)
    document = upload(client, "selected", "selected content")
    for headers, body, status, detail in [
        (
            {"Authorization": "Bearer wrong"},
            {"message": "hello"},
            401,
            "Profile authorization required",
        ),
        ({}, {"message": " "}, 422, "Invalid request"),
        (
            {},
            {"message": "hello", "document_ids": [document["document_id"], "unknown"]},
            422,
            "Unknown document ID",
        ),
        ({}, {"message": "hello", "chat_id": "missing"}, 404, "Chat not found"),
    ]:
        response = client.post(path, headers=headers, json=body)
        assert (response.status_code, response.content) == (
            status,
            json.dumps({"detail": detail}, separators=(",", ":")).encode(),
        )
        if status == 401:
            assert response.headers["www-authenticate"] == "Bearer"
        assert calls == []
        assert client.get("/api/v1/chats").json() == []
    client.patch("/api/v1/settings", json={"provider": "anthropic"}).raise_for_status()
    response = client.post(path, json={"message": "hello"})
    assert (response.status_code, response.content) == (
        503,
        b'{"detail":"Provider credential not configured"}',
    )
    assert calls == []
    assert client.get("/api/v1/chats").json() == []


@pytest.mark.parametrize("path", ["/api/v1/chat", "/api/v1/chat/stream"])
def test_upstream_rejection_is_safe_and_leaves_no_chat(chat_client, path):
    client, calls, replies = chat_client
    configure(client)
    replies.append(lambda: httpx.Response(403, text="private provider diagnostic"))
    response = client.post(path, json={"message": "question"})
    assert (response.status_code, response.content) == (
        503,
        b'{"detail":"Provider credential rejected"}',
    )
    assert len(calls) == 1
    assert "private provider diagnostic" not in response.text
    assert client.get("/api/v1/chats").json() == []


def test_completion_beyond_assistant_bound_is_unavailable_and_does_not_save(
    chat_client,
):
    client, calls, replies = chat_client
    configure(client)
    replies.append(lambda: completion("x" * 100_001))

    response = client.post("/api/v1/chat", json={"message": "question"})

    assert (response.status_code, response.content) == (
        503,
        b'{"detail":"Chat service unavailable"}',
    )
    assert len(calls) == 1
    assert client.get("/api/v1/chats").json() == []


def test_completion_at_assistant_bound_is_persisted(chat_client):
    client, calls, replies = chat_client
    configure(client)
    replies.append(lambda: completion("x" * 100_000))

    response = client.post("/api/v1/chat", json={"message": "question"})

    assert response.status_code == 200
    assert response.json()["message"] == "x" * 100_000
    assert len(calls) == 1
    chat_id = response.json()["chat_id"]
    history = client.get(f"/api/v1/chats/{chat_id}/messages").json()
    assert [item["content"] for item in history] == ["question", "x" * 100_000]


@pytest.mark.parametrize("reply", ["", "   "])
def test_blank_completion_fails_without_persisting(chat_client, reply):
    client, calls, replies = chat_client
    configure(client)
    replies.append(lambda: completion(reply))

    response = client.post("/api/v1/chat", json={"message": "question"})

    assert (response.status_code, response.content) == (
        503,
        b'{"detail":"Chat service unavailable"}',
    )
    assert len(calls) == 1
    assert client.get("/api/v1/chats").json() == []


def test_empty_stream_reply_fails_without_persisting(chat_client):
    client, calls, replies = chat_client
    configure(client)
    replies.append(lambda: stream("data: [DONE]\n\n"))

    response = client.post("/api/v1/chat/stream", json={"message": "question"})

    assert response.status_code == 200
    assert response.text.startswith("event: start\ndata: ")
    assert response.text.endswith(
        'event: error\ndata: {"detail":"Chat stream failed"}\n\n'
    )
    assert len(calls) == 1
    assert client.get("/api/v1/chats").json() == []


@pytest.mark.parametrize("path", ["/api/v1/chat", "/api/v1/chat/stream"])
@pytest.mark.parametrize(
    ("upstream", "detail"),
    [
        (
            lambda: httpx.Response(401, text="private provider diagnostic"),
            "Provider credential rejected",
        ),
        (
            lambda: httpx.Response(403, text="private provider diagnostic"),
            "Provider credential rejected",
        ),
        (
            lambda: httpx.Response(429, text="private provider diagnostic"),
            "Provider rate limited",
        ),
        (
            lambda: httpx.Response(500, text="private provider diagnostic"),
            "Chat service unavailable",
        ),
        (
            lambda: (_ for _ in ()).throw(
                httpx.ConnectTimeout("private provider diagnostic")
            ),
            "Provider timed out",
        ),
    ],
)
def test_provider_failure_categories_are_actionable_and_safe(
    chat_client, path, upstream, detail
):
    client, calls, replies = chat_client
    configure(client)
    replies.append(upstream)

    response = client.post(path, json={"message": "question"})

    assert (response.status_code, response.content) == (
        503,
        json.dumps({"detail": detail}, separators=(",", ":")).encode(),
    )
    assert len(calls) == 1
    assert "private provider diagnostic" not in response.text
    assert client.get("/api/v1/chats").json() == []


def test_stream_truncation_has_error_and_keeps_existing_history(chat_client):
    client, _, replies = chat_client
    configure(client)
    replies.extend(
        [
            lambda: completion("answer"),
            lambda: stream('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'),
        ]
    )
    first = (
        client.post("/api/v1/chat", json={"message": "question"})
        .raise_for_status()
        .json()
    )
    chat_id = first["chat_id"]
    path = f"/api/v1/chats/{chat_id}/messages"
    history = client.get(path).json()
    chats = client.get("/api/v1/chats").json()
    response = client.post(
        "/api/v1/chat/stream", json={"message": "next", "chat_id": chat_id}
    )
    assert response.status_code == 200
    assert response.text == (
        f'event: start\ndata: {{"chat_id":"{chat_id}"}}\n\n'
        'event: delta\ndata: {"text":"partial"}\n\n'
        'event: error\ndata: {"detail":"Chat stream failed"}\n\n'
    )
    assert client.get(path).json() == history
    assert client.get("/api/v1/chats").json() == chats


def test_stream_rejects_replies_beyond_assistant_bound_without_saving(chat_client):
    client, calls, replies = chat_client
    configure(client)
    at_limit = "x" * 100_000

    def event(text):
        return "data: " + json.dumps({"choices": [{"delta": {"content": text}}]})

    replies.append(
        lambda: stream("\n\n".join([event(at_limit), event("!"), "data: [DONE]", ""]))
    )

    response = client.post("/api/v1/chat/stream", json={"message": "question"})

    assert response.status_code == 200
    assert response.headers["content-type"] == "text/event-stream; charset=utf-8"
    start = response.text.split("\n\n", 1)[0]
    assert start.startswith("event: start\ndata: ")
    chat_id = json.loads(start.split("data: ", 1)[1])["chat_id"]
    assert response.text == (
        f'event: start\ndata: {{"chat_id":"{chat_id}"}}\n\n'
        f'event: delta\ndata: {{"text":"{at_limit}"}}\n\n'
        'event: error\ndata: {"detail":"Chat stream failed"}\n\n'
    )
    assert len(calls) == 1
    assert client.get("/api/v1/chats").json() == []
    assert client.get(f"/api/v1/chats/{chat_id}/messages").status_code == 404


def test_deleting_chat_during_generation_cannot_resurrect_it(chat_client):
    client, _, replies = chat_client
    configure(client)
    replies.append(lambda: completion("answer"))
    chat_id = (
        client.post("/api/v1/chat", json={"message": "question"})
        .raise_for_status()
        .json()["chat_id"]
    )

    def delete_then_reply():
        response = client.delete(f"/api/v1/chats/{chat_id}")
        assert (response.status_code, response.content) == (204, b"")
        return completion("stale answer")

    replies.append(delete_then_reply)
    response = client.post("/api/v1/chat", json={"message": "next", "chat_id": chat_id})
    assert (response.status_code, response.content) == (
        404,
        b'{"detail":"Chat not found"}',
    )
    assert client.get("/api/v1/chats").json() == []
    assert client.get(f"/api/v1/chats/{chat_id}/messages").status_code == 404


def test_assistant_write_failure_rolls_back_new_chat(tmp_path, chat_client):
    client, calls, replies = chat_client
    configure(client)
    replies.append(lambda: completion("answer"))
    with Database(tmp_path / "profile" / "deski.sqlite3").transaction(
        write=True
    ) as connection:
        connection.execute("""
            CREATE TRIGGER reject_assistant BEFORE INSERT ON messages
            WHEN NEW.role = 'assistant'
            BEGIN SELECT RAISE(FAIL, 'private storage diagnostic'); END
        """)
    response = client.post("/api/v1/chat", json={"message": "question"})
    assert (response.status_code, response.content) == (
        503,
        b'{"detail":"Chat service unavailable"}',
    )
    assert len(calls) == 1
    assert client.get("/api/v1/chats").json() == []
