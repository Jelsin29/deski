# Build and code quality

The [GitHub Actions workflow](../.github/workflows/quality.yml) runs on every
push and pull request. It checks TypeScript types, desktop tests and build,
generated API type freshness, tooling tests, backend wheel verification,
backend tests with coverage reports, and Ruff lint/format checks. It uses Node 22
and Python 3.12.
GitHub Actions must be enabled on the repository for these checks to run.

## Local SonarQube scan

Docker Desktop must be running. Start the local Community Build server:

```sh
npm run test:coverage
cd apps/backend && uv run --locked pytest --cov=app --cov-report=term --cov-report=xml:coverage.xml
cd ../..
docker compose -f compose.sonarqube.yml up -d sonarqube
```

Wait until `http://127.0.0.1:9000/api/system/status` reports `UP`. Open
`http://127.0.0.1:9000`, complete the initial admin setup, then create a
project analysis token for project key `deski`. Keep the token out of the
repository. Run the scanner from the repository root:

```sh
export SONAR_TOKEN='your-project-token'
docker compose -f compose.sonarqube.yml --profile scan run --rm scanner
unset SONAR_TOKEN
```

The dashboard at `http://127.0.0.1:9000/dashboard?id=deski` shows the processed
findings. The server is bound to loopback and uses Docker volumes for its data.
Stop it with `docker compose -f compose.sonarqube.yml down` when finished.
This setup uses SonarQube's embedded database for local evaluation only.

GitHub-hosted runners cannot reach this loopback server. The GitHub workflow
runs the build, tests, type checks and Ruff on every commit; a remote SonarQube
server or a self-hosted runner with network access is required for automated
SonarQube scans.
