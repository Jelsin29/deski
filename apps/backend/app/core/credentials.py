"""Pure credential rules shared by the provider adapters and the token routes."""


def is_bearer_credential(value: str) -> bool:
    """True for a nonempty value made only of visible ASCII (valid in a header)."""
    return bool(value) and all(33 <= ord(char) <= 126 for char in value)
