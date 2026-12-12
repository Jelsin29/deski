# Build and code quality

The [GitHub Actions workflow](../.github/workflows/quality.yml) runs on every
push and pull request. It checks TypeScript types, desktop tests and build,
generated API type freshness, tooling tests (including backend wheel
verification), backend tests with coverage reports, and Ruff lint/format
checks. It uses Node 22 and Python 3.12.
GitHub Actions must be enabled on the repository for these checks to run.

For the same checks locally, install Node 22, npm 10, Python 3.12 and uv, then
run the commands in the [short setup guide](../README.md#kontroller). Docker is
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
coverage reports; SonarQube detects sources and tests by itself and analyzes
`apps/backend` as its own module. The scanner log prints `Cannot resolve the
file path '__init__.py'` once: that is the root module, which has no Python
files; the backend module maps the same report correctly.
