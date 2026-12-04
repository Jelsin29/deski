from app.db.sqlite import Database
from app.services import StorageUnavailable


class SettingsStore:
    def __init__(self, database: Database) -> None:
        self.database = database

    def get(self) -> tuple[str, str]:
        with self.database.transaction() as connection:
            row = connection.execute(
                "SELECT provider, model FROM settings WHERE singleton = 1"
            ).fetchone()
            if row is None:
                raise StorageUnavailable
            return row["provider"], row["model"]

    def update(self, provider: str | None, model: str | None) -> tuple[str, str]:
        with self.database.transaction(write=True) as connection:
            row = connection.execute(
                """
                UPDATE settings
                SET provider = coalesce(?, provider), model = coalesce(?, model)
                WHERE singleton = 1 RETURNING provider, model
                """,
                (provider, model),
            ).fetchone()
            if row is None:
                raise StorageUnavailable
            return row["provider"], row["model"]
