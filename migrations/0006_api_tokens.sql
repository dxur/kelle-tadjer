-- Personal API tokens, used by the MCP server (/mcp). A token acts as its admin: same role and
-- permissions. Only the SHA-256 of the token is stored; the token is shown once at creation.
CREATE TABLE api_tokens (
  id            TEXT PRIMARY KEY,
  admin_id      TEXT NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  token_hash    TEXT NOT NULL UNIQUE,
  prefix        TEXT NOT NULL,                -- first chars, to recognise a token in the list
  last_used_at  INTEGER,
  expires_at    INTEGER,
  created_at    INTEGER NOT NULL
);
CREATE INDEX idx_api_tokens_admin ON api_tokens(admin_id);
