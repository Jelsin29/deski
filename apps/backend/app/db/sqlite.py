import os
import sqlite3
import stat
import sys
from collections.abc import Iterator
from contextlib import closing, contextmanager
from pathlib import Path

from app.db.schema import APPLICATION_ID, SCHEMA, VERSION
from app.services import StorageUnavailable


def profile_database_path() -> Path:
    home = Path.home()
    if sys.platform == "darwin":
        root = home / "Library" / "Application Support"
    elif os.name == "nt":
        root = Path(os.environ.get("LOCALAPPDATA") or home / "AppData" / "Local")
    else:
        root = Path(os.environ.get("XDG_DATA_HOME", ""))
        if not root.is_absolute():
            root = home / ".local" / "share"
    return root / "Deski" / "deski.sqlite3"


class Database:
    def __init__(self, path: Path) -> None:
        self.path = path.absolute()

    def _check_directory(self) -> None:
        directory = self.path.parent.lstat()
        if not stat.S_ISDIR(directory.st_mode):
            raise StorageUnavailable
        if os.name == "posix" and (
            directory.st_uid != os.getuid() or directory.st_mode & 0o077
        ):
            raise StorageUnavailable

    def _check_file(self) -> None:
        self._check_directory()
        info = self.path.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise StorageUnavailable
        if os.name == "posix" and (info.st_uid != os.getuid() or info.st_mode & 0o077):
            raise StorageUnavailable

    def initialize(self) -> None:
        try:
            self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            self._check_directory()
            try:
                fd = os.open(self.path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            except FileExistsError:
                pass
            else:
                os.close(fd)
            with self._open_transaction(write=True) as connection:
                identity = self._identity(connection)
                if identity == (APPLICATION_ID, VERSION):
                    return
                if (
                    identity != (0, 0)
                    or connection.execute(
                        "SELECT 1 FROM sqlite_schema LIMIT 1"
                    ).fetchone()
                ):
                    raise StorageUnavailable
                for statement in SCHEMA:
                    connection.execute(statement)
                connection.execute(f"PRAGMA application_id = {APPLICATION_ID}")
                connection.execute(f"PRAGMA user_version = {VERSION}")
        except OSError:
            raise StorageUnavailable from None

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
