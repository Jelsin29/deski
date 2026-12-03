from asyncio import to_thread
from typing import Protocol

from app.api.v1.contracts import SettingsPatch, SettingsResponse


class SettingsRepository(Protocol):
    def get(self) -> tuple[str, str]: ...

    def update(self, provider: str | None, model: str | None) -> tuple[str, str]: ...


class LocalSettings:
    def __init__(self, repository: SettingsRepository) -> None:
        self.repository = repository

    async def get(self) -> SettingsResponse:
        provider, model = await to_thread(self.repository.get)
        return SettingsResponse(provider=provider, model=model)

    async def update(self, payload: SettingsPatch) -> SettingsResponse:
        provider, model = await to_thread(
            self.repository.update, payload.provider, payload.model
        )
        return SettingsResponse(provider=provider, model=model)
