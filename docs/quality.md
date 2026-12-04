# Build and code quality

The [GitHub Actions workflow](../.github/workflows/quality.yml) runs on every
push and pull request. It checks TypeScript types, desktop tests and build,
generated API type freshness, tooling tests, backend wheel verification,
backend tests with coverage reports, and Ruff lint/format checks. It uses Node 22
and Python 3.12.
GitHub Actions must be enabled on the repository for these checks to run.

For the same checks locally, install Node 22, npm 10, Python 3.12 and uv, then
run the commands in the [short setup guide](../README.md#kontroller). Docker is
not required for the repository's build or test workflow.
