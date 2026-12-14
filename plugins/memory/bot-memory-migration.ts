export const botMemoryMigration = `
CREATE TABLE bot_source_receipts (
  operation TEXT PRIMARY KEY, digest TEXT NOT NULL, receipt TEXT UNIQUE
);
CREATE TABLE bot_assignments (
  assignment TEXT PRIMARY KEY, allowance INTEGER NOT NULL DEFAULT 33554432,
  used INTEGER NOT NULL DEFAULT 0, reserved INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE bot_scopes (
  scope TEXT PRIMARY KEY, assignment TEXT NOT NULL REFERENCES bot_assignments(assignment),
  nonce BLOB NOT NULL DEFAULT (randomblob(32))
);
CREATE INDEX bot_assignment_scopes ON bot_scopes(assignment);
CREATE TABLE bot_changes (
  scope TEXT NOT NULL REFERENCES bot_scopes(scope), id TEXT NOT NULL,
  operation_key TEXT NOT NULL, digest TEXT NOT NULL, mode TEXT NOT NULL, action TEXT NOT NULL,
  actor TEXT NOT NULL, reason TEXT NOT NULL, at INTEGER NOT NULL, inverse_of TEXT,
  bytes INTEGER NOT NULL, reserve INTEGER NOT NULL,
  PRIMARY KEY(scope,id), UNIQUE(scope,operation_key), UNIQUE(scope,inverse_of),
  FOREIGN KEY(scope,inverse_of) REFERENCES bot_changes(scope,id)
);
CREATE TABLE bot_facts (
  scope TEXT NOT NULL REFERENCES bot_scopes(scope), id TEXT NOT NULL,
  version INTEGER NOT NULL, deletion_generation INTEGER NOT NULL, status TEXT NOT NULL,
  PRIMARY KEY(scope,id),
  FOREIGN KEY(scope,id,version) REFERENCES bot_fact_versions(scope,id,version) DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE bot_inverse_extensions (
  scope TEXT NOT NULL, change_id TEXT NOT NULL, id TEXT NOT NULL, bytes INTEGER NOT NULL,
  PRIMARY KEY(scope,change_id,id),
  FOREIGN KEY(scope,change_id) REFERENCES bot_changes(scope,id),
  FOREIGN KEY(scope,id) REFERENCES bot_facts(scope,id) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX bot_inverse_dependents ON bot_inverse_extensions(scope,id);
CREATE VIEW bot_open_reserves AS
  SELECT c.scope,c.id,c.reserve + COALESCE((
    SELECT SUM(e.bytes) FROM bot_inverse_extensions e
    WHERE e.scope=c.scope AND e.change_id=c.id
  ),0) AS reserve FROM bot_changes c
  WHERE c.reserve>0 AND NOT EXISTS (
    SELECT 1 FROM bot_changes i WHERE i.scope=c.scope AND i.inverse_of=c.id
  );
CREATE TABLE bot_fact_versions (
  scope TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL, deletion_generation INTEGER NOT NULL,
  prior INTEGER, status TEXT NOT NULL, change_id TEXT NOT NULL, content INTEGER NOT NULL, body TEXT,
  PRIMARY KEY(scope,id,version),
  FOREIGN KEY(scope,id) REFERENCES bot_facts(scope,id),
  FOREIGN KEY(scope,id,prior) REFERENCES bot_fact_versions(scope,id,version),
  FOREIGN KEY(scope,id,content) REFERENCES bot_fact_versions(scope,id,version),
  FOREIGN KEY(scope,change_id) REFERENCES bot_changes(scope,id)
);
CREATE INDEX bot_change_members ON bot_fact_versions(scope,change_id);
CREATE TABLE bot_evidence (
  scope TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL,
  position INTEGER NOT NULL, issuer TEXT NOT NULL, object TEXT NOT NULL, revision TEXT NOT NULL,
  proof TEXT NOT NULL, authorization TEXT NOT NULL, digest TEXT NOT NULL,
  PRIMARY KEY(scope,id,version,position),
  FOREIGN KEY(scope,id,version) REFERENCES bot_fact_versions(scope,id,version)
);
CREATE INDEX bot_evidence_sources ON bot_evidence(scope,issuer,object,revision);
CREATE TABLE bot_edges (
  scope TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL, position INTEGER NOT NULL,
  target TEXT NOT NULL, target_version INTEGER NOT NULL, relation TEXT NOT NULL,
  PRIMARY KEY(scope,id,version,position),
  FOREIGN KEY(scope,id,version) REFERENCES bot_fact_versions(scope,id,version),
  FOREIGN KEY(scope,target,target_version) REFERENCES bot_fact_versions(scope,id,version) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX bot_dependents ON bot_edges(scope,target,target_version);
CREATE TABLE bot_candidates (
  scope TEXT NOT NULL REFERENCES bot_scopes(scope), id TEXT NOT NULL,
  fingerprint TEXT NOT NULL, proposal TEXT NOT NULL, mode TEXT NOT NULL, actor TEXT NOT NULL,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, bytes INTEGER NOT NULL,
  status TEXT NOT NULL, decision TEXT,
  PRIMARY KEY(scope,id), UNIQUE(scope,fingerprint),
  FOREIGN KEY(scope,decision) REFERENCES bot_changes(scope,id)
);
CREATE UNIQUE INDEX bot_current_draft ON bot_candidates(scope,actor) WHERE status='draft';
CREATE INDEX bot_pending ON bot_candidates(scope,status,expires_at);
CREATE TABLE bot_suppression (
  scope TEXT NOT NULL, fingerprint TEXT NOT NULL, change_id TEXT NOT NULL,
  PRIMARY KEY(scope,fingerprint,change_id),
  FOREIGN KEY(scope,change_id) REFERENCES bot_changes(scope,id)
);
CREATE VIRTUAL TABLE bot_facts_fts USING fts5(
  scope UNINDEXED,id UNINDEXED,subject,property,qualifier,summary,tags,anchors
);
`;
