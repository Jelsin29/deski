import asyncio
import sys
import types

import pytest

from app.rag.embedding import EmbeddingUnavailable, Qwen3Embedder


class FakeModel:
    """Records how it was called, so prompt handling stays observable."""

    def __init__(self, dimensions=4):
        self.calls = []
        self._dimensions = dimensions

    def get_sentence_embedding_dimension(self):
        return self._dimensions

    def encode(self, texts, **options):
        self.calls.append((list(texts), options))
        return [[1, 0, 0, 0] for _ in texts]


class StubEmbedder(Qwen3Embedder):
    """Embedder whose model loads without touching the network."""

    def __init__(self, model=None, **kwargs):
        super().__init__(**kwargs)
        self.model = model or FakeModel()
        self.loads = 0

    def _load(self):
        self.loads += 1
        self._dimensions = self.model.get_sentence_embedding_dimension()
        return self.model


class FailingEmbedder(Qwen3Embedder):
    def _load(self):
        raise OSError("model indirilemedi")


@pytest.mark.parametrize("batch_size", [0, -1])
def test_rejects_a_non_positive_batch_size(batch_size):
    with pytest.raises(ValueError):
        Qwen3Embedder(batch_size=batch_size)


def test_dimensions_are_unknown_until_the_model_loads():
    embedder = StubEmbedder()

    with pytest.raises(EmbeddingUnavailable):
        _ = embedder.dimensions

    asyncio.run(embedder.embed_documents(["govde"]))

    assert embedder.dimensions == 4


def test_documents_are_embedded_without_a_query_prompt():
    model = FakeModel()
    embedder = StubEmbedder(model=model, batch_size=8)

    vectors = asyncio.run(embedder.embed_documents(["bir", "iki"]))

    texts, options = model.calls[0]
    assert texts == ["bir", "iki"]
    assert "prompt_name" not in options
    assert options["batch_size"] == 8
    assert options["normalize_embeddings"] is True
    assert vectors == [[1.0, 0.0, 0.0, 0.0], [1.0, 0.0, 0.0, 0.0]]
    assert all(isinstance(value, float) for value in vectors[0])


def test_a_query_is_embedded_with_the_query_prompt():
    # Qwen3 embedding models expect an instruction prefix on queries only;
    # embedding a question like a passage weakens retrieval.
    model = FakeModel()
    embedder = StubEmbedder(model=model)

    vector = asyncio.run(embedder.embed_query("soru"))

    texts, options = model.calls[0]
    assert texts == ["soru"]
    assert options["prompt_name"] == "query"
    assert vector == [1.0, 0.0, 0.0, 0.0]


def test_an_empty_document_batch_never_loads_the_model():
    embedder = StubEmbedder()

    assert asyncio.run(embedder.embed_documents([])) == []
    assert embedder.loads == 0


def test_the_model_is_loaded_once_across_concurrent_calls():
    embedder = StubEmbedder()

    async def embed_together():
        await asyncio.gather(
            embedder.embed_documents(["bir"]),
            embedder.embed_documents(["iki"]),
            embedder.embed_query("soru"),
        )

    asyncio.run(embed_together())

    assert embedder.loads == 1


@pytest.mark.parametrize("question", ["", "   "])
def test_a_blank_query_is_rejected_before_the_model_loads(question):
    embedder = StubEmbedder()

    with pytest.raises(ValueError):
        asyncio.run(embedder.embed_query(question))

    assert embedder.loads == 0


def test_a_failing_load_is_reported_as_unavailable():
    embedder = FailingEmbedder()

    with pytest.raises(EmbeddingUnavailable):
        asyncio.run(embedder.embed_documents(["govde"]))


def test_a_failing_encode_is_reported_as_unavailable():
    class Broken(FakeModel):
        def encode(self, texts, **options):
            raise RuntimeError("encode patladi")

    embedder = StubEmbedder(model=Broken())

    with pytest.raises(EmbeddingUnavailable):
        asyncio.run(embedder.embed_documents(["govde"]))


def test_an_already_loaded_model_is_reused_by_later_calls():
    embedder = StubEmbedder()

    asyncio.run(embedder.embed_documents(["bir"]))
    asyncio.run(embedder.embed_documents(["iki"]))

    assert embedder.loads == 1


def test_the_default_loader_builds_a_sentence_transformer(monkeypatch):
    created = []

    class FakeSentenceTransformer(FakeModel):
        def __init__(self, name):
            super().__init__(dimensions=7)
            created.append(name)

    module = types.ModuleType("sentence_transformers")
    module.SentenceTransformer = FakeSentenceTransformer
    monkeypatch.setitem(sys.modules, "sentence_transformers", module)
    embedder = Qwen3Embedder(model_name="model-x")

    vectors = asyncio.run(embedder.embed_documents(["govde"]))

    assert created == ["model-x"]
    assert embedder.dimensions == 7
    assert vectors == [[1.0, 0.0, 0.0, 0.0]]
