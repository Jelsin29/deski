"""Pure validation of the per-launch profile token supplied by the desktop shell."""

from re import fullmatch


def valid_profile_token(token: str | None) -> str | None:
    """Return the token when it is well-formed, otherwise None."""
    if token and fullmatch(r"[A-Za-z0-9_-]{43,}", token):
        return token
    return None
