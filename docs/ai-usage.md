# AI usage and engineering record

AI agents generated the initial Electron/TypeScript and FastAPI scaffolds, tests,
and foundation documentation. Humans must review the generated work, validate
its assumptions, and own all submitted code and claims. This record is not proof
that the course's final requirements are fulfilled.

## Foundation entry

| Topic | Record |
| --- | --- |
| Assistance | Agents drafted app structure, configuration, health/renderer tests, READMEs, architecture, and contribution guidance. |
| Human role | The requester supplied scope, stack, group context, and reference projects; teammate review and merge decisions remain human responsibilities. |
| Evidence | App READMEs record compile/test checks and their limits; this documentation task checks links, command consistency, and scope claims. |
| Not established | A running Electron window, Windows/Linux support, packaged delivery, desktop/backend integration, database use, or working AI/RAG features. |

### Challenges and solutions

- **Independent delivery:** three PRs target `main`, so app links cannot resolve
  on the documentation branch alone. Describe the intended combined tree and
  explicitly mark links as dependent on the respective app PR merges.
- **Scaffold versus product:** separate implemented boundaries from planned
  preload, process management, SQLite, AI, and RAG. Do not create empty modules
  merely to make an architecture diagram look complete.
- **Verification limits:** compile/test-only Electron setup does not prove native
  behavior. Keep runtime and platform caveats visible; backend in-process tests
  do not establish desktop integration.
- **Reference adaptation:** use clear docs, small PRs, and app/docs separation
  without copying unrelated stacks, approval labels, harnesses, or special assets.

## Retrieval pipeline entry

### Task and date: document retrieval pipeline (`app/rag/`), 30.11.2026

- **Issue/PR:** `feat/backend-rag-pipeline`. Scope is the retrieval stages only:
  loading, chunking, embedding, vector storage and the pipeline that sequences
  them. No route, service or dependency wiring changes, so every endpoint keeps
  its existing 503.
- **Tool/model and assistance:** Claude Opus 5 through Claude Code drafted the
  modules, their docstrings and the test suite from the agreed stack notes
  (Chroma, `langchain-text-splitters`, Qwen3-Embedding) and the existing HTTP
  contracts.
- **Human decisions:** The owner required stage protocols (`Chunker`,
  `Embedder`, `VectorStore`) so the pipeline's control flow is testable without a
  model or a database, and rejected making the heavy backends default
  dependencies. The loader was kept text-only, with no filesystem access, to
  match the contract rule that documents arrive as content and `document_name`
  is a label. Indexing deletes a document's chunks before writing new ones,
  because overwriting by chunk id alone leaves orphans when an edited document
  produces fewer chunks.
- **Challenge and solution:** The agreed embedding model pulls a local model
  runtime, which would force every teammate to download it merely to run the
  backend suite. Declaring `chromadb` and `sentence-transformers` under a
  `[project.optional-dependencies]` `rag` extra keeps `uv sync --locked` at 47
  installed packages, while the protocols let tests inject fakes that exercise
  the real sequencing.
- **Validation:** Rebased onto `main` after the backend services landed. From
  `apps/backend` on Python 3.12.16: `uv sync --locked` installs 47 packages,
  `uv run --locked pytest` reports 223 passed and 1 skipped, of which 53 are new
  in `tests/test_rag_*.py`; the skip is the pre-existing POSIX-permissions case
  in `test_local_sqlite.py`. `uv run --locked ruff check .` and
  `uv run --locked ruff format --check .` both pass over 53 files. Authored
  lines: 577 source, 500 tests; `uv.lock` additionally grew by 1,999 generated
  lines, which resolution produced rather than a human.
- **Limitations and next steps:** `Qwen3Embedder` and `ChromaVectorStore` are
  **not** runtime-verified: no embedding model was loaded and no Chroma
  collection was opened, so their lazy imports, call shapes and persistence
  behavior remain unproven. `parse_query_result` is tested against a
  hand-written response shape, not a response captured from Chroma. Retrieval
  quality is untested, and no route or service calls the pipeline. The Chat
  service now exists and sends whole attached documents to the provider, so
  wiring retrieval into `services/chat.py` is the next step and needs that
  file's author to agree the seam.

## Future entry template

Copy this section for meaningful AI-assisted tasks; never include private prompts,
credentials, personal data, or confidential source material.

### Task and date: <task title, date>

- **Issue/PR:** <links and scope>
- **Tool/model and assistance:** <what was generated, suggested, or reviewed>
- **Human decisions:** <what was accepted, changed, or rejected, and why>
- **Challenge and solution:** <problem encountered and actual resolution>
- **Validation:** <exact commands, observed results, and runtime/manual evidence>
- **Limitations and next steps:** <unverified claims, remaining work, and owner by agreement>

Record facts rather than retroactively inventing a contribution story. Revisit
[course expectations](https://github.com/Jelsin29/ai-based-development-lecture)
with the team as the project develops, including eventual database evidence.

### Task and date: Backend core utilities and Alembic schema foundation (2026-12-04)

- **Issue/PR:** PR #12 (`feat/core-and-alembic` -> `main`)
- **Tool/model and assistance:** AI assistant helped draft `app/core/config.py`, `app/core/security.py`, `app/core/logging.py`, and Alembic initial SQLite migration scripts aligned with `app/db/schema.py`.
- **Human decisions:** Inspected `pyproject.toml`, `app/db/schema.py`, and `app/services/credentials.py` first to avoid adding external dependencies and to ensure 1:1 table compatibility with the active SQLite schema.
- **Challenge and solution:** Early design diagrams lacked `role` in `messages`, `updated_at` in `chats`, `provider` in `tokens`, and the `settings` table. Verified the shipped v2 schema in `app/db/schema.py` so the Alembic migration matches production tables accurately.
- **Validation:** Verified in-memory SQLite upgrade, token format validation, HMAC-SHA256 secret hashing, and log redaction (`sk-REDACTED`) via Python 3.12.
- **Limitations and next steps:** Full `pytest`/`ruff` suite was skipped locally because `uv` is not installed in the Windows environment; wiring `core` helpers into services follows after PR #12 merges.
