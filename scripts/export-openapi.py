"""Export only the public schema; no server, credentials, or provider calls."""

import json

from app.main import app

# Importing the app builds the schema without starting it, so no profile
# database is opened and no service is wired.
print(json.dumps(app.openapi(), sort_keys=True, separators=(",", ":")))
