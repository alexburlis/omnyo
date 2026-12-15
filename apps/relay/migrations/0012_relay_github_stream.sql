CREATE TABLE github_app_stream (
  app_id TEXT NOT NULL,
  installation_id INTEGER NOT NULL,
  generation TEXT NOT NULL DEFAULT (lower(hex(randomblob(16)))),
  high_water INTEGER NOT NULL DEFAULT 0,
  discarded INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (app_id, installation_id)
);

ALTER TABLE github_app_delivery ADD COLUMN app_id TEXT;
UPDATE github_app_delivery SET app_id = (
  SELECT app_id FROM github_app_installation i WHERE i.installation_id = github_app_delivery.installation_id
);
INSERT INTO github_app_stream (app_id, installation_id, high_water)
  SELECT app_id, installation_id, max(scope_sequence) FROM github_app_delivery
  WHERE app_id IS NOT NULL GROUP BY app_id, installation_id;

DROP INDEX github_app_delivery_scope_sequence;
CREATE UNIQUE INDEX github_app_delivery_scope_sequence ON github_app_delivery(app_id, installation_id, scope_sequence);
CREATE TRIGGER github_app_delivery_pruned AFTER DELETE ON github_app_delivery
BEGIN
  UPDATE github_app_stream SET discarded = max(discarded, OLD.scope_sequence)
    WHERE app_id = OLD.app_id AND installation_id = OLD.installation_id;
END;
ALTER TABLE github_app_connection ADD COLUMN verified_scope TEXT;
ALTER TABLE github_app_connection ADD COLUMN verified_until INTEGER;
