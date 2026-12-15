CREATE TABLE `bot_pauses` (
	`assignment_key` text PRIMARY KEY NOT NULL,
	`paused_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `bot_reservations` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`operation_key` text NOT NULL,
	`digest` text NOT NULL,
	`actor` text NOT NULL,
	`intent` text NOT NULL,
	`budget` text NOT NULL,
	`thread_id` text,
	`queued_message_id` text,
	`queue_digest` text,
	`reserved_at` integer NOT NULL,
	`handed_at` integer,
	`started_at` integer,
	`deadline` integer,
	`last_contact` integer,
	`state` text NOT NULL,
	`settled_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `bot_reservations_operation_key_unique` ON `bot_reservations` (`operation_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `bot_reservations_queued_message_id_unique` ON `bot_reservations` (`queued_message_id`);--> statement-breakpoint
CREATE INDEX `bot_usage_idx` ON `bot_reservations` (`workspace_id`,`settled_at`);--> statement-breakpoint
CREATE INDEX `bot_thread_idx` ON `bot_reservations` (`thread_id`);--> statement-breakpoint
CREATE TABLE `bot_windows` (
	`workspace_id` text PRIMARY KEY NOT NULL,
	`zone` text NOT NULL,
	`opened_at` integer NOT NULL,
	`reset_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `protected_native_sessions` (
	`provider_id` text NOT NULL,
	`session_id` text NOT NULL,
	PRIMARY KEY(`provider_id`, `session_id`)
);
--> statement-breakpoint
ALTER TABLE `queued_thread_messages` ADD `protection_scope_json` text;--> statement-breakpoint
ALTER TABLE `queued_thread_messages` ADD `protection_digest` text;--> statement-breakpoint
ALTER TABLE `threads` ADD `protection_scope_json` text;--> statement-breakpoint
ALTER TABLE `threads` ADD `protection_digest` text;
--> statement-breakpoint
CREATE TRIGGER bot_identity_exclusion AFTER INSERT ON events
WHEN NEW.type = 'thread/identity' AND NEW.provider_thread_id IS NOT NULL
BEGIN
  INSERT OR IGNORE INTO protected_native_sessions(provider_id, session_id)
    SELECT provider_id, NEW.provider_thread_id FROM threads
    WHERE id = NEW.thread_id AND (protection_digest IS NOT NULL OR protection_scope_json IS NOT NULL);
END;
--> statement-breakpoint
CREATE TRIGGER bot_import_exclusion AFTER INSERT ON native_thread_imports
WHEN EXISTS (SELECT 1 FROM threads WHERE id = NEW.thread_id
  AND (protection_digest IS NOT NULL OR protection_scope_json IS NOT NULL))
BEGIN
  INSERT OR IGNORE INTO protected_native_sessions(provider_id, session_id)
    VALUES (NEW.provider_id, NEW.source_provider_thread_id);
END;
--> statement-breakpoint
CREATE TRIGGER bot_marked_exclusions AFTER UPDATE OF protection_digest, protection_scope_json ON threads
WHEN NEW.protection_digest IS NOT NULL OR NEW.protection_scope_json IS NOT NULL
BEGIN
  INSERT OR IGNORE INTO protected_native_sessions(provider_id, session_id)
    SELECT NEW.provider_id, provider_thread_id FROM events WHERE thread_id = NEW.id
      AND type = 'thread/identity' AND provider_thread_id IS NOT NULL;
  INSERT OR IGNORE INTO protected_native_sessions(provider_id, session_id)
    SELECT provider_id, source_provider_thread_id FROM native_thread_imports WHERE thread_id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER bot_keep_protection BEFORE UPDATE OF protection_digest, protection_scope_json ON threads
WHEN (OLD.protection_digest IS NOT NULL AND NEW.protection_digest IS NOT OLD.protection_digest)
  OR (OLD.protection_scope_json IS NOT NULL AND NEW.protection_scope_json IS NOT OLD.protection_scope_json)
BEGIN
  SELECT RAISE(ABORT, 'Protected thread scope is immutable');
END;
