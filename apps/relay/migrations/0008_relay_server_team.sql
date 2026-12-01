CREATE TABLE server_member (
  server_id TEXT NOT NULL REFERENCES server(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('member')),
  invited_by_user_id TEXT REFERENCES user(id) ON DELETE SET NULL,
  display_name TEXT,
  handle TEXT,
  joined_at INTEGER NOT NULL,
  revoked_at INTEGER,
  PRIMARY KEY (server_id, user_id)
);
CREATE INDEX server_member_user_active_idx ON server_member(user_id, revoked_at);

CREATE TABLE server_invite (
  id TEXT PRIMARY KEY,
  server_id TEXT NOT NULL REFERENCES server(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL UNIQUE,
  expected_github_login TEXT,
  note TEXT,
  created_by_user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  accepted_by_user_id TEXT REFERENCES user(id) ON DELETE SET NULL,
  accepted_at INTEGER,
  revoked_at INTEGER
);
CREATE INDEX server_invite_server_active_idx ON server_invite(server_id, revoked_at, accepted_at);
