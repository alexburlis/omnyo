ALTER TABLE server_member RENAME TO old_server_member;
CREATE TABLE server_member (
  server_id TEXT NOT NULL REFERENCES server(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('member', 'admin')),
  invited_by_user_id TEXT REFERENCES user(id) ON DELETE SET NULL,
  display_name TEXT,
  handle TEXT,
  joined_at INTEGER NOT NULL,
  revoked_at INTEGER,
  PRIMARY KEY (server_id, user_id)
);
INSERT INTO server_member (server_id, user_id, role, invited_by_user_id, display_name, handle, joined_at, revoked_at)
SELECT server_id, user_id, role, invited_by_user_id, display_name, handle, joined_at, revoked_at FROM old_server_member;
DROP TABLE old_server_member;
CREATE INDEX server_member_user_active_idx ON server_member(user_id, revoked_at);
