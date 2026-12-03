"""Local application services and their storage failure contract."""


class StorageUnavailable(Exception):
    """A service cannot safely access its local storage."""
