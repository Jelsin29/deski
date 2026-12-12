# Build and code quality

The [GitHub Actions workflow](../.github/workflows/quality.yml) runs on every
push and pull request. It checks TypeScript types, desktop tests and build,
generated API type freshness, tooling tests (including backend wheel
verification), backend tests with coverage reports, and Ruff lint/format
checks. It uses Node 22 and Python 3.12.
GitHub Actions must be enabled on the repository for these checks to run.

For the same checks locally, install Node 22, npm 10, Python 3.12 and uv, then
run the commands in the [root README](../README.md#quality-checks-and-ci). Docker is
not required for the repository's build or test workflow.

## Optional: local SonarQube

SonarQube adds static analysis (bugs, code smells, duplication) on top of the
checks above. It is optional and runs only on your machine; the setup below is
macOS-specific because the scanner token is read from the Keychain.

1. Start the server once (about 1 GB image, 2 GB RAM while running):
   `docker run -d --name sonarqube -e SONAR_ES_BOOTSTRAP_CHECKS_DISABLE=true -p 127.0.0.1:9000:9000 -v sonarqube_data:/opt/sonarqube/data -v sonarqube_extensions:/opt/sonarqube/extensions sonarqube:community`
2. Open `http://localhost:9000`, change the `admin` password, create a project
   with key `deski`, and generate a project analysis token.
3. Store the token in the Keychain, never in a repository file:
   `security add-generic-password -U -a "$USER" -s deski-sonarqube-token -w`
4. Run `npm run sonar`. It regenerates both coverage reports and uploads the
   analysis. Open
   `http://localhost:9000/dashboard?id=deski` to see the results.

`sonar-project.properties` excludes generated output and points at the
coverage reports; SonarQube detects sources and tests by itself. Depending on
the server, `apps/backend` is analyzed either as its own module or as part of
the repository, which changes how paths in the backend coverage report are
resolved. `scripts/sonar-backend-coverage.mjs` therefore lists both `app` and
`apps/backend/app` as report sources; the scanner logs a harmless
`Invalid directory path in 'source' element` warning for the one that does
not apply.
