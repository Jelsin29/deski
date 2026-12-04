from __future__ import annotations

import sqlite3

revision = "0001_initial_deski_schema"
down_revision = None

UPGRADE_SQL = (
    (
        "CREATE TABLE IF NOT EXISTS settings ("
        "singleton INTEGER PRIMARY KEY CHECK (singleton = 1), "
        "provider TEXT NOT NULL CHECK (provider IN ('openai', 'anthropic')), "
        "model TEXT NOT NULL)"
    ),
    "INSERT OR IGNORE INTO settings VALUES (1, 'openai', 'gpt-5')",
    (
        "CREATE TABLE IF NOT EXISTS chats (chat_id TEXT PRIMARY KEY NOT NULL, "
        "title TEXT NOT NULL CHECK (length(title) <= 80), "
        "created_at TEXT NOT NULL, updated_at TEXT NOT NULL)"
    ),
    (
        "CREATE TABLE IF NOT EXISTS messages (message_id TEXT PRIMARY KEY NOT NULL, "
        "chat_id TEXT NOT NULL REFERENCES chats(chat_id) ON DELETE CASCADE, "
        "role TEXT NOT NULL CHECK (role IN ('user', 'assistant')), "
        "content TEXT NOT NULL, created_at TEXT NOT NULL)"
    ),
    "CREATE INDEX IF NOT EXISTS messages_by_chat ON messages(chat_id, created_at)",
    (
        "CREATE TABLE IF NOT EXISTS message_documents ("
        "message_id TEXT NOT NULL REFERENCES messages(message_id) ON DELETE CASCADE, "
        "position INTEGER NOT NULL, document_id TEXT NOT NULL, "
        "document_name TEXT NOT NULL, PRIMARY KEY (message_id, position))"
    ),
    (
        "CREATE TABLE IF NOT EXISTS documents (document_id TEXT PRIMARY KEY NOT NULL, "
        "document_name TEXT NOT NULL, content TEXT NOT NULL)"
    ),
)

DOWNGRADE_SQL = (
    "DROP TABLE IF EXISTS message_documents",
    "DROP TABLE IF EXISTS messages",
    "DROP TABLE IF EXISTS chats",
    "DROP TABLE IF EXISTS documents",
    "DROP TABLE IF EXISTS settings",
)


def upgrade(conn: sqlite3.Connection) -> None:
    conn.execute("PRAGMA foreign_keys = ON")
    for stmt in UPGRADE_SQL:
        conn.execute(stmt)
    conn.commit()


def downgrade(conn: sqlite3.Connection) -> None:
    for stmt in DOWNGRADE_SQL:
        conn.execute(stmt)
    conn.commit()
