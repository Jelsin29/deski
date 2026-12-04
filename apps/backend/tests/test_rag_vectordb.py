import pytest

from app.rag.vectordb import ChromaVectorStore, parse_query_result


def result(documents, metadatas, distances):
    return {
        "documents": [documents],
        "metadatas": [metadatas],
        "distances": [distances],
    }


def metadata(document_id="d_7", document_name="notlar.md", position=0):
    return {
        "document_id": document_id,
        "document_name": document_name,
        "position": position,
    }


def test_parse_query_result_converts_cosine_distance_to_similarity():
    hits = parse_query_result(result(["govde"], [metadata()], [0.25]))

    assert len(hits) == 1
    assert hits[0].score == pytest.approx(0.75)
    assert hits[0].chunk.text == "govde"
    assert hits[0].chunk.document_id == "d_7"
    assert hits[0].chunk.position == 0


def test_parse_query_result_handles_an_empty_response():
    assert parse_query_result({}) == []
    assert parse_query_result(result([], [], [])) == []


def test_parse_query_result_skips_rows_with_unusable_metadata():
    hits = parse_query_result(
        result(
            ["iyi", "kayip-isim", "kayip-pozisyon", "metadata-degil"],
            [
                metadata(),
                {"document_id": "d_8", "position": 1},
                metadata(position="ikinci"),
                "sozluk-degil",
            ],
            [0.1, 0.2, 0.3, 0.4],
        )
    )

    assert [hit.chunk.text for hit in hits] == ["iyi"]


def test_parse_query_result_skips_rows_whose_text_is_missing():
    hits = parse_query_result(result([None], [metadata()], [0.1]))

    assert hits == []


def test_parse_query_result_defaults_score_when_distance_is_absent():
    hits = parse_query_result({"documents": [["govde"]], "metadatas": [[metadata()]]})

    assert len(hits) == 1
    assert hits[0].score == 0.0


def test_query_rejects_a_non_positive_limit():
    store = ChromaVectorStore(directory="unused")

    with pytest.raises(ValueError):
        import asyncio

        asyncio.run(store.query([0.1, 0.2], 0))
