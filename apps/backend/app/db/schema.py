APPLICATION_ID = 0x4445534B  # DESK
VERSION = 3
SCHEMA_V1 = (
    """
    CREATE TABLE settings (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        provider TEXT NOT NULL CHECK (provider IN ('openai', 'anthropic')),
        model TEXT NOT NULL
    )
    """,
    "INSERT INTO settings VALUES (1, 'openai', 'gpt-5')",
    """
    CREATE TABLE chats (
        chat_id TEXT PRIMARY KEY NOT NULL,
        title TEXT NOT NULL CHECK (length(title) <= 80),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )
    """,
    """
    CREATE TABLE messages (
        message_id TEXT PRIMARY KEY NOT NULL,
        chat_id TEXT NOT NULL REFERENCES chats(chat_id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
        content TEXT NOT NULL,
        created_at TEXT NOT NULL
    )
    """,
    "CREATE INDEX messages_by_chat ON messages(chat_id, created_at)",
    """
    CREATE TABLE message_documents (
        message_id TEXT NOT NULL REFERENCES messages(message_id) ON DELETE CASCADE,
        position INTEGER NOT NULL,
        document_id TEXT NOT NULL,
        document_name TEXT NOT NULL,
        PRIMARY KEY (message_id, position)
    )
    """,
)

DOCUMENTS_TABLE = """
CREATE TABLE documents (
    document_id TEXT PRIMARY KEY NOT NULL,
    document_name TEXT NOT NULL,
    content TEXT NOT NULL
)
"""
SCHEMA_V2 = (*SCHEMA_V1, DOCUMENTS_TABLE)
SETTINGS_TABLE_V3 = """
CREATE TABLE settings (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    provider TEXT NOT NULL CHECK (provider IN ('openai', 'anthropic', 'deepseek')),
    model TEXT NOT NULL
)
"""
SCHEMA = (SETTINGS_TABLE_V3, *SCHEMA_V1[1:], DOCUMENTS_TABLE)
