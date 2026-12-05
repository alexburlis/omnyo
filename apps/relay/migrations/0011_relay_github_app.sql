CREATE TABLE github_app_installation (
  installation_id INTEGER PRIMARY KEY,
  app_id TEXT NOT NULL,
  account_id INTEGER NOT NULL,
  account_login TEXT NOT NULL,
  sender_id INTEGER,
  created_event_at INTEGER,
  repositories TEXT NOT NULL DEFAULT '[]',
  disabled_at INTEGER,
  deleted_at INTEGER,
  revision INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE github_app_setup (
  state_hash TEXT PRIMARY KEY,
  server_id TEXT NOT NULL REFERENCES server(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  github_user_id INTEGER NOT NULL,
  repositories TEXT NOT NULL,
  installation_id INTEGER,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  connected_at INTEGER
);
CREATE INDEX github_app_setup_installation ON github_app_setup(installation_id);
CREATE TABLE github_app_connection (
  server_id TEXT PRIMARY KEY REFERENCES server(id) ON DELETE CASCADE,
  installation_id INTEGER NOT NULL UNIQUE REFERENCES github_app_installation(installation_id),
  repositories TEXT NOT NULL,
  repository_ids TEXT NOT NULL,
  configured_by_user_id TEXT REFERENCES user(id) ON DELETE SET NULL,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE github_app_delivery (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  scope_sequence INTEGER NOT NULL,
  delivery_id TEXT NOT NULL UNIQUE,
  body_hash TEXT NOT NULL,
  installation_id INTEGER NOT NULL,
  event TEXT NOT NULL,
  action TEXT NOT NULL,
  repository TEXT,
  signal TEXT NOT NULL,
  received_at INTEGER NOT NULL
);
CREATE INDEX github_app_delivery_installation_sequence ON github_app_delivery(installation_id, sequence);
CREATE UNIQUE INDEX github_app_delivery_scope_sequence ON github_app_delivery(installation_id, scope_sequence);
CREATE TABLE github_app_token_issuance (
  id TEXT PRIMARY KEY,
  server_id TEXT NOT NULL REFERENCES server(id) ON DELETE CASCADE,
  installation_id INTEGER NOT NULL,
  repository TEXT NOT NULL,
  operation TEXT NOT NULL,
  run_id TEXT NOT NULL,
  issued_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
