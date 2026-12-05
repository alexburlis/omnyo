UPDATE user SET email_verified = 0 WHERE LOWER(email) LIKE '%@users.noreply.github.com';
ALTER TABLE server_member ADD COLUMN membership_generation INTEGER NOT NULL DEFAULT 1;
UPDATE server_member SET membership_generation = MAX(1, joined_at);
ALTER TABLE server_invite ADD COLUMN expected_email TEXT;
ALTER TABLE server_invite ADD COLUMN role TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('member', 'admin'));
ALTER TABLE server_invite ADD COLUMN created_by_membership_generation INTEGER;
ALTER TABLE server_invite ADD COLUMN delivery_status TEXT NOT NULL DEFAULT 'not-requested' CHECK(delivery_status IN ('not-requested', 'pending', 'sent', 'failed'));
UPDATE server_invite SET created_by_membership_generation = (
  SELECT membership_generation FROM server_member
  WHERE server_member.server_id = server_invite.server_id
    AND server_member.user_id = server_invite.created_by_user_id
);
CREATE TABLE verified_email (
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  email TEXT NOT NULL UNIQUE,
  verified_at INTEGER NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('email-otp', 'google')),
  PRIMARY KEY(user_id, email)
);
CREATE TABLE relay_email_challenge (
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(user_id, email)
);
CREATE TABLE mailwerk_contact (
  external_id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);
CREATE TABLE mailwerk_delivery (
  request_id TEXT PRIMARY KEY,
  external_id TEXT NOT NULL REFERENCES mailwerk_contact(external_id),
  template TEXT NOT NULL CHECK(template IN ('sign_in_code', 'team_invite')),
  state TEXT NOT NULL CHECK(state IN ('pending', 'sent', 'failed')),
  created_at INTEGER NOT NULL,
  message_id TEXT
);
