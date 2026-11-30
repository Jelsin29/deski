import pytest

from app.rag.loader import DocumentRejected, load_document


def test_load_document_keeps_text_and_identity():
    document = load_document("d_7", "notlar.md", "# Baslik\nIcerik")

    assert document.document_id == "d_7"
    assert document.document_name == "notlar.md"
    assert document.text == "# Baslik\nIcerik"


def test_load_document_normalizes_line_endings_and_bom():
    document = load_document("d_7", "notlar.md", "\ufeffbir\r\niki\r\u00fc\u00e7")

    assert document.text == "bir\niki\n\u00fc\u00e7"


def test_load_document_does_not_trim_meaningful_whitespace():
    document = load_document("d_7", "notlar.md", "  girintili satir  ")

    assert document.text == "  girintili satir  "


@pytest.mark.parametrize(
    "document_id, document_name, content",
    [
        ("", "notlar.md", "icerik"),
        ("d_7", "   ", "icerik"),
        ("d_7", "notlar.md", ""),
        ("d_7", "notlar.md", "   \n\t "),
        ("d_7", "notlar.md", "\ufeff"),
    ],
)
def test_load_document_rejects_blank_fields(document_id, document_name, content):
    with pytest.raises(DocumentRejected):
        load_document(document_id, document_name, content)


@pytest.mark.parametrize(
    "document_id, document_name, content",
    [
        ("d" * 129, "notlar.md", "icerik"),
        ("d_7", "n" * 256, "icerik"),
        ("d_7", "notlar.md", "x" * 1_000_001),
    ],
)
def test_load_document_rejects_values_the_api_would_reject(
    document_id, document_name, content
):
    with pytest.raises(DocumentRejected):
        load_document(document_id, document_name, content)


def test_load_document_accepts_the_maximum_lengths():
    document = load_document("d" * 128, "n" * 255, "x" * 1_000_000)

    assert len(document.text) == 1_000_000


def test_load_document_rejects_non_string_content():
    with pytest.raises(DocumentRejected):
        load_document("d_7", "notlar.md", 42)
