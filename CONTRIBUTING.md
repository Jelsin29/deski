# Contributing to Deski

Deski is a team project. Each contribution should be a small, reviewable change
that reflects real work and shared understanding, not commit counts or invented
authorship.

## Quick path

1. **Agree on the task.** Check open issues and PRs, then agree on scope and
   owner with your teammates in an issue or task thread.
2. **Branch from an updated `main`:**

   ```sh
   git switch main
   git pull --ff-only origin main
   git switch -c feat/short-description
   ```

3. **Make the change.** Keep code, tests and docs together.
4. **Run the checks** for the areas you touched. See [Checks](#checks).
5. **Commit** using [Conventional Commits](https://www.conventionalcommits.org).
6. **Open a PR to `main`** using the template, and ask a teammate to review.

## Conventions

| Topic | Rule |
| --- | --- |
| Branch names | `feat/…`, `fix/…`, `docs/…`, `refactor/…`, `test/…`, `chore/…`, `ci/…` |
| Commits | Conventional Commits, for example `feat: add document search` or `fix(desktop): keep stream alive`. Each commit is one coherent unit. |
| Language | Code, comments, commit messages and docs are in English. User-facing UI text lives only in `apps/desktop/src/renderer/i18n/`. Add every new string to `tr.ts`, `en.ts` and `es.ts`; the type check fails if one is missing. |
| `main` | Never commit to it directly. All changes go through a PR. |
| Merging | Humans review and merge. AI agents must not merge PRs. |
| Stacked PRs | A PR that depends on another targets its parent branch, then retargets `main` once the parent merges. |
| PR size | Keep it focused. Around 400 changed lines is a good upper bound for one review. Report generated lines, such as lockfiles and `packages/api-types`, separately. |

## Checks

Install dependencies once with `npm ci` at the root and `uv sync --locked` in
`apps/backend`.

**Desktop** (`apps/desktop`), run from the root:

```sh
npm run typecheck
npm run test:coverage   # 100% line and branch coverage required
npm run build
```

**Backend** (`apps/backend`), run from `apps/backend`:

```sh
uv run --locked pytest
uv run --locked ruff check .
uv run --locked ruff format --check .
```

**API contracts or tooling** (`apps/backend/app/api`, `scripts/`,
`packages/api-types`), run from the root:

```sh
npm run gen-types          # after changing a backend contract
npm run gen-types:check
npm run typecheck:api
npm run test:tooling
npm run build-backend -- --verify
```

CI runs all of these on every push and PR. In the PR, report the exact
commands you ran and their results, and name any check you skipped and why.
Do not describe runtime behavior you did not observe as verified.

## Design rules

- **Layers.** Backend routes go in `app/api/v1`, use cases in `app/services`,
  SQLite in `app/db`, provider calls in `app/llm`. Services and `app/db`
  import shared models from `app/domain.py`, never from `app/api`.
- **One contract.** `app.openapi()` is the only source of the HTTP schema.
  Regenerate the types after a backend contract change, and never edit
  `packages/api-types/index.d.ts` by hand.
- **Atomic Design is for the UI only.** Lower tiers never import pages.
- **Renderer isolation.** The renderer gets no Node.js or network access. New
  capabilities go through the preload bridge, and the main process validates
  their payloads.
- **No speculative abstractions.** Add modules and layers only when real
  functionality needs them.

Full details are in [docs/architecture.md](docs/architecture.md).

## Tests

- Test observable behavior, not implementation details. Add a regression test
  for every bug fix.
- Never delete, skip or weaken an assertion to make a change pass.
- Do not add coverage-ignore comments. Test the code instead.
- Tests never call real providers or launch Electron. Use the injected fakes
  and transports instead.

## Dependencies

- Backend: use **uv**, never pip. Commit `uv.lock` changes and review them
  explicitly.
- Desktop and tooling: use **npm**. Commit `package-lock.json` changes.
- Explain in the PR why any new dependency is needed.

## Security

- Never commit secrets, API keys, `.env` files, personal data or private
  material. Review your staged diff before every commit.
- Provider keys must never reach SQLite, files, logs or the renderer.
- If something leaks, stop sharing it, rotate the credential and tell the team.

## AI assistance

AI tools are allowed, but the human who opens the PR owns the result.

- Read and understand every generated line before committing it.
- Record meaningful AI-assisted work in [docs/ai-usage.md](docs/ai-usage.md)
  using its template. Record what was generated, what you decided, how you
  validated it and what remains unverified.
- Never put private prompts, credentials or personal data in that log.

## Fair collaboration

Share implementation, testing, review and documentation work fairly. Report
your actual contributions, and never rewrite history to meet course
expectations. To be listed or updated under
[Contributors](README.md#contributors), add yourself in the same PR as your
first contribution.

## PR checklist

- [ ] The scope was agreed with teammates and is linked in the PR.
- [ ] The relevant checks pass, or their limits are stated.
- [ ] Docs and help text match the behavior. Plans are not described as
      implemented.
- [ ] There are no secrets or personal data, and the history is genuine.
- [ ] A teammate is requested as reviewer.
