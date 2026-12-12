import os
import sqlite3
import stat
import sys
from collections.abc import Iterator, Mapping
from contextlib import closing, contextmanager
from pathlib import Path

from app.db.schema import (
    APPLICATION_ID,
    DOCUMENTS_TABLE,
    SCHEMA,
    SCHEMA_V1,
    SETTINGS_TABLE_V3,
    VERSION,
)
from app.services import StorageUnavailable


def profile_database_path(
    *,
    platform: str = sys.platform,
    os_name: str = os.name,
    environ: Mapping[str, str] = os.environ,
    home: Path | None = None,
) -> Path:
    """Where the profile database lives; pure over the platform inputs."""
    home = home or Path.home()
    if platform == "darwin":
        root = home / "Library" / "Application Support"
    elif os_name == "nt":
        root = Path(environ.get("LOCALAPPDATA") or home / "AppData" / "Local")
    else:
        root = Path(environ.get("XDG_DATA_HOME", ""))
        if not root.is_absolute():
            root = home / ".local" / "share"
    return root / "Deski" / "deski.sqlite3"


def _not_private(info: os.stat_result) -> bool:
    """True when a POSIX entry is foreign-owned or reachable by group/others."""

    return os.name == "posix" and (
        info.st_uid != os.getuid() or bool(info.st_mode & 0o077)
    )


class Database:
    def __init__(self, path: Path) -> None:
        self.path = path.absolute()

    def _check_directory(self) -> None:
        directory = self.path.parent.lstat()
        if not stat.S_ISDIR(directory.st_mode) or _not_private(directory):
            raise StorageUnavailable

    def _check_file(self) -> None:
        self._check_directory()
        info = self.path.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or _not_private(info):
            raise StorageUnavailable

    def initialize(self) -> None:
        try:
            self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            self._check_directory()
            self._ensure_file()
            with self._open_transaction(write=True) as connection:
                self._bring_to_current(connection)
        except OSError:
            raise StorageUnavailable from None

    def _ensure_file(self) -> None:
        try:
            fd = os.open(self.path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        except FileExistsError:
            return
        os.close(fd)

    def _bring_to_current(self, connection: sqlite3.Connection) -> None:
        identity = self._identity(connection)
        if identity == (APPLICATION_ID, VERSION):
            return
        application, version = identity
        if application == APPLICATION_ID and version in self._STEPS:
            while version < VERSION:
                self._STEPS[version](connection)
                # Each step stamps its own target, so re-read it as the truth;
                # a step that does not advance it fails instead of looping.
                previous, (_, version) = version, self._identity(connection)
                if version <= previous:
                    raise StorageUnavailable
            return
        has_schema = connection.execute(
            "SELECT 1 FROM sqlite_schema LIMIT 1"
        ).fetchone()
        if identity != (0, 0) or has_schema:
            raise StorageUnavailable
        self._install_schema(connection)

    @staticmethod
    def _install_schema(connection: sqlite3.Connection) -> None:
        for statement in SCHEMA:
            connection.execute(statement)
        connection.execute(f"PRAGMA application_id = {APPLICATION_ID}")
        connection.execute(f"PRAGMA user_version = {VERSION}")

    @staticmethod
    def _migrate_v1(connection: sqlite3.Connection) -> None:
        # Validate the shipped schema before making any changes. Automatic
        # indexes have NULL SQL; SQLite-owned statistics are not app schema.
        actual = {
            row[0]
            for row in connection.execute(
                "SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL "
                "AND name NOT GLOB 'sqlite_*'"
            )
        }
        expected = {
            statement.strip()
            for statement in SCHEMA_V1
            if statement.lstrip().startswith("CREATE")
        }
        if (
            actual != expected
            or [row[0] for row in connection.execute("PRAGMA quick_check")] != ["ok"]
            or connection.execute("PRAGMA foreign_key_check").fetchone() is not None
        ):
            raise StorageUnavailable
        connection.execute(DOCUMENTS_TABLE)
        connection.execute("PRAGMA user_version = 2")

    @staticmethod
    def _migrate_v2(connection: sqlite3.Connection) -> None:
        connection.execute("ALTER TABLE settings RENAME TO settings_v2")
        connection.execute(SETTINGS_TABLE_V3)
        connection.execute(
            "INSERT INTO settings SELECT singleton, provider, model FROM settings_v2"
        )
        connection.execute("DROP TABLE settings_v2")
        connection.execute("PRAGMA user_version = 3")

    # Step N upgrades schema version N to N + 1 and stamps N + 1 itself.
    _STEPS = {1: _migrate_v1, 2: _migrate_v2}

    @staticmethod
    def _identity(connection: sqlite3.Connection) -> tuple[int, int]:
        application = connection.execute("PRAGMA application_id").fetchone()[0]
        version = connection.execute("PRAGMA user_version").fetchone()[0]
        return application, version

    @contextmanager
    def transaction(self, *, write: bool = False) -> Iterator[sqlite3.Connection]:
        with self._open_transaction(write=write) as connection:
            if self._identity(connection) != (APPLICATION_ID, VERSION):
                raise StorageUnavailable
            yield connection

    @contextmanager
    def _open_transaction(self, *, write: bool) -> Iterator[sqlite3.Connection]:
        try:
            self._check_file()
            uri = self.path.as_uri() + ("?mode=rw" if write else "?mode=ro")
            with closing(sqlite3.connect(uri, uri=True, timeout=2.0)) as connection:
                connection.row_factory = sqlite3.Row
                connection.execute("PRAGMA foreign_keys = ON")
                if write:
                    connection.execute("PRAGMA secure_delete = ON")
                with connection:
                    connection.execute("BEGIN IMMEDIATE" if write else "BEGIN")
                    yield connection
        except sqlite3.IntegrityError:
            raise
        except (OSError, sqlite3.DatabaseError):
            raise StorageUnavailable from None
