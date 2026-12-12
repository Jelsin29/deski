class ProviderCredentials:
    """The current credential for one provider in a running instance."""

    def __init__(self) -> None:
        self._credential: str | None = None

    def current(self) -> str | None:
        return self._credential

    def replace(self, credential: str) -> None:
        self._credential = credential
