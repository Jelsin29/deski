"""The published OpenAPI document: only what clients rely on."""

import pytest

from app.main import create_app

SCHEMA = create_app().openapi()
ERROR_RESPONSE = {"$ref": "#/components/schemas/ErrorResponse"}
OPERATIONS = [
    (path, method) for path, methods in SCHEMA["paths"].items() for method in methods
]
# Declared beyond the 422 and 500 every operation shares.
EXTRA_ERRORS = {
    ("/api/v1/chat", "post"): {"404", "503"},
    ("/api/v1/chat/stream", "post"): {"404", "503"},
    ("/api/v1/documents", "post"): {"503"},
    ("/api/v1/documents/{document_id}", "delete"): {"404", "409", "503"},
    ("/api/v1/settings", "get"): {"503"},
    ("/api/v1/settings", "patch"): {"503"},
    ("/api/v1/chats", "get"): {"503"},
    ("/api/v1/chats/{chat_id}/messages", "get"): {"404", "503"},
    ("/api/v1/chats/{chat_id}", "delete"): {"404", "503"},
    ("/api/v1/tokens", "get"): {"503"},
    ("/api/v1/tokens/{provider}", "put"): {"503"},
}
SCHEMAS = SCHEMA["components"]["schemas"]


def test_openapi_document_is_served(api):
    response = api("GET", "/openapi.json")

    assert response.status_code == 200
    assert response.json()["info"]["title"] == "Deski backend"


@pytest.mark.parametrize(("path", "method"), OPERATIONS)
def test_operation_declares_its_errors_as_error_response(path, method):
    declared = SCHEMA["paths"][path][method]["responses"]

    for status in {"422", "500"} | EXTRA_ERRORS.get((path, method), set()):
        content = declared[status]["content"]["application/json"]
        assert content["schema"] == ERROR_RESPONSE, f"{method} {path} {status}"


def test_error_detail_is_a_string_and_no_default_validation_error_exists():
    assert SCHEMAS["ErrorResponse"]["properties"]["detail"]["type"] == "string"
    assert "HTTPValidationError" not in SCHEMAS


def test_api_key_is_write_only_and_never_exemplified():
    api_key = SCHEMAS["TokenRequest"]["properties"]["api_key"]

    assert api_key["writeOnly"] is True
    assert api_key["format"] == "password"
    assert "example" not in str(SCHEMAS["TokenRequest"]).lower()


def test_provider_lists_every_supported_provider():
    assert SCHEMAS["Provider"]["enum"] == ["openai", "anthropic", "deepseek"]


def test_stream_documents_only_the_event_stream_with_its_four_events():
    operation = SCHEMA["paths"]["/api/v1/chat/stream"]["post"]
    success = operation["responses"]["200"]["content"]

    assert set(success) == {"text/event-stream"}
    events = success["text/event-stream"]["schema"]["oneOf"]
    assert [event["$ref"].rsplit("/", 1)[1] for event in events] == [
        "StreamStart",
        "StreamDelta",
        "StreamDone",
        "StreamError",
    ]
    assert all(event["$ref"].rsplit("/", 1)[1] in SCHEMAS for event in events)


def test_settings_patch_requires_at_least_one_known_property():
    patch = SCHEMAS["SettingsPatch"]

    assert patch["minProperties"] == 1
    assert patch["additionalProperties"] is False


@pytest.mark.parametrize("field", ["provider", "model"])
def test_settings_patch_fields_are_not_nullable(field):
    property_schema = SCHEMAS["SettingsPatch"]["properties"][field]

    assert "anyOf" not in property_schema
    assert "default" not in property_schema
