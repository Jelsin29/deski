from __future__ import annotations

import hashlib
import hmac
import os
import secrets
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class AppConfig:
    app_name: str = "Deski Backend"
    api_prefix: str = "/api/v1"
    host: str = "127.0.0.1"
    port: int = 8000
    db_path: str = "deski.db"
    log_level: str = "INFO"
    secret_hash_key: str = ""

    @classmethod
    def from_env(cls) -> AppConfig:
        base_dir = Path(__file__).resolve().parents[2]
        default_db = str(base_dir / "deski.db")
        raw_key = os.getenv("DESKI_HASH_KEY", "").strip() or secrets.token_hex(32)
        return cls(
            app_name=os.getenv("DESKI_APP_NAME", "Deski Backend"),
            api_prefix=os.getenv("DESKI_API_PREFIX", "/api/v1"),
            host=os.getenv("DESKI_HOST", "127.0.0.1"),
            port=int(os.getenv("DESKI_PORT", "8000")),
            db_path=os.getenv("DESKI_DB_PATH", default_db),
            log_level=os.getenv("DESKI_LOG_LEVEL", "INFO").upper(),
            secret_hash_key=raw_key,
        )

    def hash_secret(self, value: str) -> str:
        return hmac.new(
            self.secret_hash_key.encode("utf-8"), value.encode("utf-8"), hashlib.sha256
        ).hexdigest()


config = AppConfig.from_env()
