-- บัญชีเข้าหน้าเว็บเจ้าของ (username/password) + session
CREATE TABLE IF NOT EXISTS admin_users (
  username TEXT PRIMARY KEY,
  pass_hash TEXT NOT NULL,          -- pbkdf2$<iter>$<salt hex>$<hash hex>
  failed_count INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_sessions (
  token_hash TEXT PRIMARY KEY,      -- sha256 ของ session token
  username TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_admin_sessions_user ON admin_sessions(username);
