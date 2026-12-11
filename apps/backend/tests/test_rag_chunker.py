import pytest

from app.rag.chunker import Chunk, RecursiveTextChunker, build_chunks
from app.rag.loader import load_document

DOCUMENT = load_document("d_7", "notlar.md", "govde")


def test_build_chunks_numbers_positions_in_order():
    chunks = build_chunks(DOCUMENT, ["bir", "iki", "uc"])

    assert [chunk.position for chunk in chunks] == [0, 1, 2]
    assert [chunk.text for chunk in chunks] == ["bir", "iki", "uc"]


def test_build_chunks_carries_document_identity():
    chunk = build_chunks(DOCUMENT, ["bir"])[0]

    assert chunk.document_id == "d_7"
    assert chunk.document_name == "notlar.md"


def test_build_chunks_drops_blank_pieces_without_leaving_position_gaps():
    chunks = build_chunks(DOCUMENT, ["bir", "   ", "", "\n\t", "iki"])

    assert [chunk.position for chunk in chunks] == [0, 1]
    assert [chunk.text for chunk in chunks] == ["bir", "iki"]


def test_build_chunks_returns_nothing_for_only_blank_pieces():
    assert build_chunks(DOCUMENT, ["", "  "]) == []


def test_chunk_id_is_stable_per_document_and_position():
    chunk = Chunk("d_7", "notlar.md", 3, "govde")

    assert chunk.chunk_id == "d_7:3"
    assert chunk.chunk_id == Chunk("d_7", "baska.md", 3, "fark").chunk_id


@pytest.mark.parametrize(
    "chunk_size, chunk_overlap",
    [(0, 0), (-1, 0), (100, 100), (100, 200), (100, -1)],
)
def test_recursive_chunker_rejects_impossible_windows(chunk_size, chunk_overlap):
    # Guards run before the splitter dependency is imported, so this holds
    # whether or not the optional retrieval extras are installed.
    with pytest.raises(ValueError):
        RecursiveTextChunker(chunk_size=chunk_size, chunk_overlap=chunk_overlap)


def test_recursive_chunker_splits_long_text_into_ordered_bounded_chunks():
    text = "\n\n".join(f"paragraf {n} " + "kelime " * 10 for n in range(6))
    document = load_document("d_9", "uzun.md", text)

    chunks = RecursiveTextChunker(chunk_size=80, chunk_overlap=10).split(document)

    assert len(chunks) > 1
    assert [chunk.position for chunk in chunks] == list(range(len(chunks)))
    assert all(len(chunk.text) <= 80 for chunk in chunks)
    assert {chunk.document_id for chunk in chunks} == {"d_9"}
    assert "paragraf 0" in chunks[0].text
    assert "paragraf 5" in " ".join(chunk.text for chunk in chunks)
