"""An in-process ASGI client for stream tests that need to control disconnects."""

import asyncio

STREAM_PATH = "/api/v1/chat/stream"
START_FRAME = b'event: start\ndata: {"chat_id":"c"}\n\n'
# These bound how long a hung test may take; a healthy run never waits for them.
HANG_GUARD_SECONDS = 2


class AsgiClient:
    """The client side of one ASGI request: sends its body, then waits to be told."""

    def __init__(self, *, body=b'{"message":"hello"}', headers=(), spec_version="2.4"):
        self.body = body
        self.disconnect = asyncio.Event()
        self.sent = []
        self._delivered = False
        self.scope = {
            "type": "http",
            "asgi": {"version": "3.0", "spec_version": spec_version},
            "http_version": "1.1",
            "method": "POST",
            "scheme": "http",
            "path": STREAM_PATH,
            "raw_path": STREAM_PATH.encode(),
            "query_string": b"",
            "headers": [(b"content-type", b"application/json"), *headers],
            "server": ("test", 80),
            "client": ("test", 123),
            "root_path": "",
        }

    async def receive(self):
        if not self._delivered:
            self._delivered = True
            return {"type": "http.request", "body": self.body}
        await self.disconnect.wait()
        return {"type": "http.disconnect"}

    async def send(self, message):
        self.sent.append(message)

    def call(self, application):
        return asyncio.create_task(application(self.scope, self.receive, self.send))

    @property
    def status(self):
        return self.sent[0]["status"] if self.sent else None

    @property
    def response_body(self):
        return b"".join(message.get("body", b"") for message in self.sent)
