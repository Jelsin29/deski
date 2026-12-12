"""Chat and streaming over the composed app, a real database and a fake provider."""

import json
from asyncio import to_thread
from typing import NamedTuple

import httpx
import pytest

from app.api.v1.contracts import HistoryMessage
from app.db.history import append_message, create_chat
from app.db.sqlite import Database
from app.domain import HISTORY_CHAR_BUDGET
from app.services.chat import recent_history

CHAT = "/api/v1/chat"
STREAM = "/api/v1/chat/stream"
CHATS = "/api/v1/chats"
PATHS = [CHAT, STREAM]
PRIVATE = "private provider diagnostic"
CREDENTIAL_MISSING = (503, b'{"detail":"Provider credential not configured"}')
UNAVAILABLE = (503, b'{"detail":"Chat service unavailable"}')


@pytest.fixture
def chat_client(open_client):
    """A client plus the provider requests seen and the replies still to give."""
    calls = []
    replies = []

    async def provider(request):
        calls.append(request)
        return await to_thread(replies.pop(0))

    return open_client(transport=httpx.MockTransport(provider)), calls, replies


@pytest.fixture
def ready_client(chat_client, provider_key):
    """A chat client whose OpenAI credential is configured."""
    client, calls, replies = chat_client
    configure(client, "openai", provider_key)
    return client, calls, replies


def configure(client, provider, key):
    response = client.put(f"/api/v1/tokens/{provider}", json={"api_key": key})
    assert (response.status_code, response.json()) == (
        200,
        {"provider": provider, "configured": True},
    )


def select(client, provider, model="selected-model"):
    client.patch(
        "/api/v1/settings", json={"provider": provider, "model": model}
    ).raise_for_status()


def completion(text):
    return httpx.Response(200, json={"choices": [{"message": {"content": text}}]})


def stream(data):
    return httpx.Response(200, text=data, headers={"content-type": "text/event-stream"})


def openai_stream(*texts):
    events = [
        "data: " + json.dumps({"choices": [{"delta": {"content": text}}]})
        for text in texts
    ]
    return stream("\n\n".join([*events, "data: [DONE]", ""]))


def message(content, role, time):
    return HistoryMessage(
        message_id=content,
        role=role,
        content=content,
        created_at=f"2026-11-10T{time}:00Z",
        documents=[],
    )


def openai_stream_cut(text):
    """A stream that ends without ``[DONE]``."""
    event = "data: " + json.dumps({"choices": [{"delta": {"content": text}}]})
    return stream(event + "\n\n")


def upload(client, name, content):
    response = client.post(
        "/api/v1/documents", json={"document_name": name, "content": content}
    )
    assert response.status_code == 200
    return response.json()


def sent(call):
    return json.loads(call.content)


def history_of(client, chat_id):
    return client.get(f"{CHATS}/{chat_id}/messages").json()


def fixed(detail):
    return json.dumps({"detail": detail}, separators=(",", ":")).encode()


def exchange(response):
    return response.status_code, response.content


# --- the selected provider --------------------------------------------------


class Wire(NamedTuple):
    """How one provider is reached and what it answers."""

    name: str
    endpoint: str
    key_header: str
    completion: dict
    reply: str
    stream_events: str
    streamed: str


DEEPSEEK = Wire(
    "deepseek",
    "https://api.deepseek.com/chat/completions",
    "authorization",
    {"choices": [{"message": {"content": "DeepSeek reply"}}]},
    "DeepSeek reply",
    'data: {"choices":[{"delta":{"content":"DeepSeek stream"}}]}\n\ndata: [DONE]\n\n',
    "DeepSeek stream",
)
ANTHROPIC = Wire(
    "anthropic",
    "https://api.anthropic.com/v1/messages",
    "x-api-key",
    {"content": [{"type": "text", "text": "Claude reply"}]},
    "Claude reply",
    'data: {"type":"content_block_delta",'
    '"delta":{"type":"text_delta","text":"Claude stream"}}\n\n'
    'data: {"type":"message_stop"}\n\n',
    "Claude stream",
)


@pytest.fixture(params=[DEEPSEEK, ANTHROPIC], ids=lambda wire: wire.name)
def selected(request, chat_client, provider_key):
    """A chat client with this provider selected and its credential configured."""
    client, calls, replies = chat_client
    select(client, request.param.name)
    configure(client, request.param.name, provider_key)
    return request.param, client, calls, replies


def test_a_completion_goes_to_the_selected_provider_with_its_credential(
    selected, provider_key
):
    wire, client, calls, replies = selected
    replies.append(lambda: httpx.Response(200, json=wire.completion))

    client.post(CHAT, json={"message": "hello"}).raise_for_status()

    (call,) = calls
    assert str(call.url) == wire.endpoint
    assert call.headers[wire.key_header].endswith(provider_key)
    assert sent(call)["model"] == "selected-model"


def test_a_completion_from_the_selected_provider_is_returned_and_persisted(selected):
    wire, client, _, replies = selected
    replies.append(lambda: httpx.Response(200, json=wire.completion))

    response = client.post(CHAT, json={"message": "hello"})

    assert response.json()["message"] == wire.reply
    assert [chat["chat_id"] for chat in client.get(CHATS).json()] == [
        response.json()["chat_id"]
    ]


def test_a_stream_is_requested_from_the_selected_provider(selected):
    wire, client, calls, replies = selected
    replies.append(lambda: stream(wire.stream_events))

    client.post(STREAM, json={"message": "hello"}).raise_for_status()

    (call,) = calls
    assert (str(call.url), sent(call)["stream"]) == (wire.endpoint, True)


def test_a_stream_from_the_selected_provider_is_relayed_and_persisted(selected):
    wire, client, _, replies = selected
    replies.append(lambda: stream(wire.stream_events))

    response = client.post(STREAM, json={"message": "hello"})

    assert f'event: delta\ndata: {{"text":"{wire.streamed}"}}\n\n' in response.text
    (chat,) = client.get(CHATS).json()
    assert history_of(client, chat["chat_id"])[-1]["content"] == wire.streamed


# --- what a turn sends and stores ------------------------------------------


def test_the_provider_gets_its_key_and_never_the_profile_token(
    ready_client, provider_key, profile_token
):
    client, calls, replies = ready_client
    replies.append(lambda: completion("answer"))

    client.post(CHAT, json={"message": "question"}).raise_for_status()

    (call,) = calls
    assert call.headers["Authorization"] == f"Bearer {provider_key}"
    assert profile_token not in str(call.headers) + call.content.decode()


def test_only_the_selected_documents_are_sent_to_the_provider(ready_client):
    client, calls, replies = ready_client
    selected = upload(client, "selected.md", "explicit document body")
    upload(client, "unselected.md", "private unselected document body")
    replies.append(lambda: completion("answer"))

    client.post(
        CHAT, json={"message": "question", "document_ids": [selected["document_id"]]}
    ).raise_for_status()

    request_text = calls[0].content.decode()
    assert "explicit document body" in request_text
    assert "private unselected document body" not in request_text


def test_a_document_id_given_twice_is_attached_twice_in_the_given_order(ready_client):
    client, calls, replies = ready_client
    first = upload(client, "first.md", "first body")
    second = upload(client, "second.md", "second body")
    ids = [first["document_id"], second["document_id"], first["document_id"]]
    replies.append(lambda: completion("answer"))

    response = client.post(CHAT, json={"message": "question", "document_ids": ids})

    marker = "Attached documents (JSON):\n"
    attached = json.loads(sent(calls[0])["messages"][-1]["content"].split(marker)[1])
    assert [item["content"] for item in attached] == [
        "first body",
        "second body",
        "first body",
    ]
    stored = history_of(client, response.json()["chat_id"])[0]["documents"]
    assert stored == [first, second, first]


def upload_sized(client, size):
    return upload(client, "sized.md", "x" * size)["document_id"]


@pytest.mark.parametrize("path", PATHS)
def test_attachments_beyond_the_total_text_bound_are_rejected_untouched(
    ready_client, path
):
    client, calls, _ = ready_client
    document_id = upload_sized(client, 600_000)

    response = client.post(
        path, json={"message": "hello", "document_ids": [document_id, document_id]}
    )

    assert exchange(response) == (422, fixed("Attached documents are too large"))
    assert_nothing_happened(client, calls)


@pytest.mark.parametrize("path", PATHS)
def test_attachments_exactly_at_the_total_text_bound_are_accepted(ready_client, path):
    client, calls, replies = ready_client
    document_id = upload_sized(client, 500_000)
    replies.append(lambda: completion("answer") if path == CHAT else openai_stream("a"))

    response = client.post(
        path, json={"message": "hello", "document_ids": [document_id, document_id]}
    )

    assert response.status_code == 200
    assert len(calls) == 1
    assert len(client.get(CHATS).json()) == 1


@pytest.fixture
def shared_document(ready_client):
    """Document D, used by finished chat A, with the deletion of A as the hook."""
    client, _, replies = ready_client
    document = upload(client, "shared.md", "shared body")
    replies.append(lambda: completion("first answer"))
    chat_a = client.post(
        CHAT, json={"message": "first", "document_ids": [document["document_id"]]}
    ).json()["chat_id"]

    def delete_chat_a():
        response = client.delete(f"{CHATS}/{chat_a}")
        assert (response.status_code, response.content) == (204, b"")

    return document["document_id"], delete_chat_a


def test_a_turn_never_references_a_document_deleted_while_it_was_in_flight(
    ready_client, shared_document
):
    client, calls, replies = ready_client
    document_id, delete_chat_a = shared_document

    def delete_then_answer():
        delete_chat_a()
        return completion("answer")

    replies.append(delete_then_answer)
    response = client.post(
        CHAT, json={"message": "second", "document_ids": [document_id]}
    )

    assert exchange(response) == (422, fixed("Unknown document ID"))
    assert client.get(CHATS).json() == []


def test_a_stream_never_references_a_document_deleted_while_it_was_in_flight(
    ready_client, shared_document
):
    client, _, replies = ready_client
    document_id, delete_chat_a = shared_document

    def delete_then_stream():
        delete_chat_a()
        return openai_stream("answer")

    replies.append(delete_then_stream)
    response = client.post(
        STREAM, json={"message": "second", "document_ids": [document_id]}
    )

    assert b"event: done" not in response.content
    assert response.content.endswith(
        b'event: error\ndata: {"detail":"Chat stream failed"}\n\n'
    )
    assert client.get(CHATS).json() == []


def test_a_chat_persists_its_turns_in_order_and_titles_it_by_the_first_question(
    ready_client,
):
    client, _, replies = ready_client
    replies.extend(
        [lambda: completion("first answer"), lambda: openai_stream("second answer")]
    )
    first = client.post(CHAT, json={"message": "first question"}).json()
    client.post(
        STREAM, json={"chat_id": first["chat_id"], "message": "second question"}
    ).raise_for_status()

    history = history_of(client, first["chat_id"])

    assert [(item["role"], item["content"]) for item in history] == [
        ("user", "first question"),
        ("assistant", "first answer"),
        ("user", "second question"),
        ("assistant", "second answer"),
    ]
    assert history[1]["message_id"] == first["message_id"]
    assert len({item["message_id"] for item in history}) == 4
    assert [(c["chat_id"], c["title"]) for c in client.get(CHATS).json()] == [
        (first["chat_id"], "first question")
    ]


def test_a_continued_chat_replays_its_history_to_the_provider(ready_client):
    client, calls, replies = ready_client
    replies.extend([lambda: completion("first answer"), lambda: openai_stream("ok")])
    chat_id = client.post(CHAT, json={"message": "first question"}).json()["chat_id"]

    client.post(STREAM, json={"chat_id": chat_id, "message": "second question"})

    assert sent(calls[1])["messages"] == [
        {"role": "user", "content": "first question"},
        {"role": "assistant", "content": "first answer"},
        {"role": "user", "content": "second question"},
    ]


def test_history_is_replayed_oldest_first_whatever_the_stored_order(
    ready_client, database_path
):
    client, calls, replies = ready_client
    replies.append(lambda: completion("answer"))
    with Database(database_path).transaction(write=True) as connection:
        create_chat(connection, "chat", message("late", "assistant", "10:01"))
        append_message(connection, "chat", message("early", "user", "10:00"))

    client.post(CHAT, json={"chat_id": "chat", "message": "next"})

    assert sent(calls[0])["messages"] == [
        {"role": "user", "content": "early"},
        {"role": "assistant", "content": "late"},
        {"role": "user", "content": "next"},
    ]


def seed_chat(database_path, *contents):
    """Store alternating user/assistant messages, oldest first, in chat "long"."""
    with Database(database_path).transaction(write=True) as connection:
        for index, content in enumerate(contents):
            stored = HistoryMessage(
                message_id=f"m{index}",
                role="user" if index % 2 == 0 else "assistant",
                content=content,
                created_at=f"2026-11-10T10:{index:02d}:00Z",
                documents=[],
            )
            if index == 0:
                create_chat(connection, "long", stored)
            else:
                append_message(connection, "long", stored)


@pytest.mark.parametrize("path", PATHS)
def test_a_long_history_sends_only_the_newest_messages_that_fit_the_budget(
    ready_client, database_path, path
):
    client, calls, replies = ready_client
    replies.append(lambda: openai_stream("ok") if path == STREAM else completion("ok"))
    half = HISTORY_CHAR_BUDGET // 2
    seed_chat(database_path, "a" * half, "b" * half, "c" * half, "d" * half)
    # Three halves exceed the budget; exactly two fit, so the exact fit is kept.

    client.post(path, json={"chat_id": "long", "message": "next"})

    assert sent(calls[0])["messages"] == [
        {"role": "user", "content": "c" * half},
        {"role": "assistant", "content": "d" * half},
        {"role": "user", "content": "next"},
    ]


def test_a_long_history_stays_fully_stored_after_a_windowed_turn(
    ready_client, database_path
):
    client, _, replies = ready_client
    replies.append(lambda: completion("ok"))
    half = HISTORY_CHAR_BUDGET // 2
    seed_chat(database_path, "a" * half, "b" * half, "c" * half)

    client.post(CHAT, json={"chat_id": "long", "message": "next"})

    stored = [item["content"] for item in history_of(client, "long")]
    assert stored == ["a" * half, "b" * half, "c" * half, "next", "ok"]


def test_the_new_message_and_its_attachment_never_count_against_the_history(
    ready_client, database_path
):
    client, calls, replies = ready_client
    replies.append(lambda: completion("ok"))
    half = HISTORY_CHAR_BUDGET // 2
    seed_chat(database_path, "x" * half, "y" * half)
    attached = upload(client, "notes.txt", "attachment body")

    client.post(
        CHAT,
        json={
            "chat_id": "long",
            "message": "next",
            "document_ids": [attached["document_id"]],
        },
    )

    messages = sent(calls[0])["messages"]
    assert [item["content"][:4] for item in messages] == ["xxxx", "yyyy", "next"]
    assert "attachment body" in messages[-1]["content"]


def test_recent_history_keeps_order_and_drops_what_does_not_fit():
    texts = ["old", "middle", "new"]
    items = [message(text, "user", f"10:0{i}") for i, text in enumerate(texts)]

    assert recent_history(items, 9) == items[1:]
    assert recent_history(items, 100) == items
    assert recent_history([], 100) == []


def test_recent_history_drops_a_message_larger_than_the_budget_whole():
    items = [message("older", "user", "10:00"), message("x" * 11, "user", "10:01")]

    assert recent_history(items, 10) == []


def test_recent_history_never_starts_with_an_assistant_reply():
    # Providers such as Anthropic require the conversation to open with a user turn.
    items = [
        message("question", "user", "10:00"),
        message("answer", "assistant", "10:01"),
        message("follow", "user", "10:02"),
    ]

    assert recent_history(items, 12) == items[2:]


def test_stream_events_carry_the_chat_and_the_persisted_message_id(ready_client):
    client, _, replies = ready_client
    replies.append(lambda: openai_stream("second answer"))

    response = client.post(STREAM, json={"message": "question"})

    assert response.status_code == 200
    assert response.headers["content-type"] == "text/event-stream; charset=utf-8"
    (chat,) = client.get(CHATS).json()
    answer_id = history_of(client, chat["chat_id"])[-1]["message_id"]
    assert response.text == (
        f'event: start\ndata: {{"chat_id":"{chat["chat_id"]}"}}\n\n'
        'event: delta\ndata: {"text":"second answer"}\n\n'
        f'event: done\ndata: {{"message_id":"{answer_id}"}}\n\n'
    )


# --- rejections that must not reach the provider or storage -----------------


def assert_nothing_happened(client, calls):
    assert calls == []
    assert client.get(CHATS).json() == []


@pytest.mark.parametrize("path", PATHS)
def test_chat_without_any_credential_is_unavailable(chat_client, path):
    client, calls, _ = chat_client

    response = client.post(path, json={"message": "hello"})

    assert exchange(response) == CREDENTIAL_MISSING
    assert_nothing_happened(client, calls)


@pytest.mark.parametrize("path", PATHS)
def test_the_selected_provider_needs_its_own_credential(ready_client, path):
    client, calls, _ = ready_client
    select(client, "anthropic")

    response = client.post(path, json={"message": "hello"})

    assert exchange(response) == CREDENTIAL_MISSING
    assert_nothing_happened(client, calls)


@pytest.mark.parametrize("path", PATHS)
def test_an_unknown_document_is_rejected_before_contacting_the_provider(
    ready_client, path
):
    client, calls, _ = ready_client
    known = upload(client, "selected", "selected content")

    response = client.post(
        path, json={"message": "hello", "document_ids": [known["document_id"], "nope"]}
    )

    assert exchange(response) == (422, fixed("Unknown document ID"))
    assert_nothing_happened(client, calls)


@pytest.mark.parametrize("path", PATHS)
def test_an_unknown_chat_is_rejected_before_contacting_the_provider(ready_client, path):
    client, calls, _ = ready_client

    response = client.post(path, json={"message": "hello", "chat_id": "missing"})

    assert exchange(response) == (404, fixed("Chat not found"))
    assert_nothing_happened(client, calls)


# --- provider failures ------------------------------------------------------

FAILURES = [
    pytest.param(
        lambda: httpx.Response(401, text=PRIVATE),
        "Provider credential rejected",
        id="401",
    ),
    pytest.param(
        lambda: httpx.Response(403, text=PRIVATE),
        "Provider credential rejected",
        id="403",
    ),
    pytest.param(
        lambda: httpx.Response(429, text=PRIVATE), "Provider rate limited", id="429"
    ),
    pytest.param(
        lambda: httpx.Response(500, text=PRIVATE), "Chat service unavailable", id="500"
    ),
    pytest.param(
        lambda: (_ for _ in ()).throw(httpx.ConnectTimeout(PRIVATE)),
        "Provider timed out",
        id="timeout",
    ),
]


@pytest.mark.parametrize("path", PATHS)
@pytest.mark.parametrize(("upstream", "detail"), FAILURES)
def test_a_provider_failure_is_reported_by_category_without_its_text(
    ready_client, path, upstream, detail
):
    client, calls, replies = ready_client
    replies.append(upstream)

    response = client.post(path, json={"message": "question"})

    assert exchange(response) == (503, fixed(detail))
    assert len(calls) == 1


@pytest.mark.parametrize("path", PATHS)
@pytest.mark.parametrize(("upstream", "detail"), FAILURES)
def test_a_provider_failure_leaves_no_chat_behind(ready_client, path, upstream, detail):
    client, _, replies = ready_client
    replies.append(upstream)

    client.post(path, json={"message": "question"})

    assert client.get(CHATS).json() == []


# --- replies that cannot be saved -------------------------------------------


def test_a_completion_beyond_the_assistant_bound_is_unavailable_and_not_saved(
    ready_client,
):
    client, _, replies = ready_client
    replies.append(lambda: completion("x" * 100_001))

    response = client.post(CHAT, json={"message": "question"})

    assert exchange(response) == UNAVAILABLE
    assert client.get(CHATS).json() == []


def test_a_completion_at_the_assistant_bound_is_persisted(ready_client):
    client, _, replies = ready_client
    replies.append(lambda: completion("x" * 100_000))

    response = client.post(CHAT, json={"message": "question"})

    assert response.status_code == 200
    history = history_of(client, response.json()["chat_id"])
    assert [item["content"] for item in history] == ["question", "x" * 100_000]


@pytest.mark.parametrize("reply", ["", "   "], ids=["empty", "blank"])
def test_a_blank_completion_fails_without_persisting(ready_client, reply):
    client, _, replies = ready_client
    replies.append(lambda: completion(reply))

    response = client.post(CHAT, json={"message": "question"})

    assert exchange(response) == UNAVAILABLE
    assert client.get(CHATS).json() == []


def test_an_empty_stream_reply_ends_in_an_error_event_without_persisting(
    ready_client,
):
    client, _, replies = ready_client
    replies.append(lambda: stream("data: [DONE]\n\n"))

    response = client.post(STREAM, json={"message": "question"})

    assert response.status_code == 200
    assert response.text.startswith("event: start\ndata: ")
    assert response.text.endswith(
        'event: error\ndata: {"detail":"Chat stream failed"}\n\n'
    )
    assert client.get(CHATS).json() == []


def test_a_truncated_stream_ends_in_an_error_event_and_keeps_existing_history(
    ready_client,
):
    client, _, replies = ready_client
    replies.extend([lambda: completion("answer"), lambda: openai_stream_cut("partial")])
    chat_id = client.post(CHAT, json={"message": "question"}).json()["chat_id"]
    history = history_of(client, chat_id)

    response = client.post(STREAM, json={"message": "next", "chat_id": chat_id})

    assert response.text == (
        f'event: start\ndata: {{"chat_id":"{chat_id}"}}\n\n'
        'event: delta\ndata: {"text":"partial"}\n\n'
        'event: error\ndata: {"detail":"Chat stream failed"}\n\n'
    )
    assert history_of(client, chat_id) == history


def test_a_stream_beyond_the_assistant_bound_is_cut_and_not_saved(ready_client):
    client, _, replies = ready_client
    at_limit = "x" * 100_000
    replies.append(lambda: openai_stream(at_limit, "!"))

    response = client.post(STREAM, json={"message": "question"})

    start = response.text.split("\n\n", 1)[0]
    chat_id = json.loads(start.split("data: ", 1)[1])["chat_id"]
    assert response.text == (
        f'event: start\ndata: {{"chat_id":"{chat_id}"}}\n\n'
        f'event: delta\ndata: {{"text":"{at_limit}"}}\n\n'
        'event: error\ndata: {"detail":"Chat stream failed"}\n\n'
    )
    assert client.get(CHATS).json() == []
    assert client.get(f"{CHATS}/{chat_id}/messages").status_code == 404


def test_deleting_a_chat_during_generation_cannot_resurrect_it(ready_client):
    client, _, replies = ready_client
    replies.append(lambda: completion("answer"))
    chat_id = client.post(CHAT, json={"message": "question"}).json()["chat_id"]

    def delete_then_reply():
        response = client.delete(f"{CHATS}/{chat_id}")
        assert (response.status_code, response.content) == (204, b"")
        return completion("stale answer")

    replies.append(delete_then_reply)
    response = client.post(CHAT, json={"message": "next", "chat_id": chat_id})

    assert exchange(response) == (404, fixed("Chat not found"))
    assert client.get(CHATS).json() == []
    assert client.get(f"{CHATS}/{chat_id}/messages").status_code == 404


def test_a_failed_assistant_write_rolls_back_a_new_chat(ready_client, database_path):
    client, _, replies = ready_client
    replies.append(lambda: completion("answer"))
    with Database(database_path).transaction(write=True) as connection:
        connection.execute("""
            CREATE TRIGGER reject_assistant BEFORE INSERT ON messages
            WHEN NEW.role = 'assistant'
            BEGIN SELECT RAISE(FAIL, 'private storage diagnostic'); END
        """)

    response = client.post(CHAT, json={"message": "question"})

    assert exchange(response) == UNAVAILABLE
    assert client.get(CHATS).json() == []
