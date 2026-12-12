"""Pure validation and mutual-proof helpers for the per-launch profile token."""

from base64 import urlsafe_b64encode
from collections.abc import Sequence
from hashlib import sha256
from hmac import new as hmac_new
from re import fullmatch
from secrets import compare_digest

CHALLENGE_HEADER = "X-Deski-Challenge"
PROOF_HEADER = "X-Deski-Server-Proof"


def valid_profile_token(token: str | None) -> str | None:
    """Return the token when it is well-formed, otherwise None."""
    if token and fullmatch(r"[A-Za-z0-9_-]{43,}", token):
        return token
    return None


def has_valid_bearer(authorization_headers: Sequence[str], expected_token: str) -> bool:
    """True when there is a single Bearer header matching ``expected_token``."""
    authorization = authorization_headers[0] if len(authorization_headers) == 1 else ""
    scheme, _, credential = authorization.partition(" ")
    return scheme.lower() == "bearer" and compare_digest(
        credential.encode(), expected_token.encode()
    )


def server_proof(token: str, challenge: str) -> str | None:
    """Compute a domain-separated HMAC proof for a well-formed challenge."""
    if not fullmatch(r"[A-Za-z0-9_-]{32,128}", challenge):
        return None
    digest = hmac_new(
        token.encode("utf-8"),
        b"deski-server-proof:" + challenge.encode("ascii"),
        sha256,
    ).digest()
    return urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
