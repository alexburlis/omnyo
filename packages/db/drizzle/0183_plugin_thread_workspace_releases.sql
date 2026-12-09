CREATE TABLE `plugin_thread_workspace_releases` (
	`thread_id` text PRIMARY KEY NOT NULL,
	`environment_id` text NOT NULL,
	`plugin_id` text NOT NULL,
	`turn_request_sequence` integer NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`released_at` integer NOT NULL,
	FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`environment_id`) REFERENCES `environments`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "plugin_thread_workspace_releases_sequence_check" CHECK("plugin_thread_workspace_releases"."turn_request_sequence" >= 0)
);
--> statement-breakpoint
CREATE TRIGGER `plugin_workspace_release_thread_use`
AFTER UPDATE OF environment_id, origin_plugin_id, status, visibility, pinned_at, shelved_at, plugin_home, archived_at, deleted_at ON threads
WHEN NEW.environment_id IS NOT OLD.environment_id
  OR NEW.origin_plugin_id IS NOT OLD.origin_plugin_id
  OR NEW.status <> 'idle'
  OR NEW.visibility IS NOT OLD.visibility
  OR NEW.pinned_at IS NOT OLD.pinned_at
  OR NEW.shelved_at IS NOT OLD.shelved_at
  OR NEW.plugin_home IS NOT OLD.plugin_home
  OR NEW.archived_at IS NOT OLD.archived_at
  OR NEW.deleted_at IS NOT OLD.deleted_at
BEGIN
  UPDATE plugin_thread_workspace_releases SET active = 0 WHERE thread_id = NEW.id AND active = 1;
END;
--> statement-breakpoint
CREATE TRIGGER `plugin_workspace_release_queue_insert`
AFTER INSERT ON queued_thread_messages
BEGIN
  UPDATE plugin_thread_workspace_releases SET active = 0 WHERE thread_id = NEW.thread_id AND active = 1;
END;
--> statement-breakpoint
CREATE TRIGGER `plugin_workspace_release_queue_update`
AFTER UPDATE ON queued_thread_messages
BEGIN
  UPDATE plugin_thread_workspace_releases SET active = 0 WHERE thread_id IN (OLD.thread_id, NEW.thread_id) AND active = 1;
END;
--> statement-breakpoint
CREATE TRIGGER `plugin_workspace_release_turn_insert`
AFTER INSERT ON events
WHEN NEW.type = 'client/turn/requested'
  OR (NEW.type IN ('client/turn/start', 'client/thread/start') AND json_type(NEW.data, '$.input') IS NOT NULL)
BEGIN
  UPDATE plugin_thread_workspace_releases SET active = 0
  WHERE thread_id = NEW.thread_id AND active = 1 AND turn_request_sequence < NEW.sequence;
END;
--> statement-breakpoint
CREATE TRIGGER `plugin_workspace_release_turn_update`
AFTER UPDATE OF thread_id, type, sequence, data ON events
WHEN NEW.type = 'client/turn/requested'
  OR (NEW.type IN ('client/turn/start', 'client/thread/start') AND json_type(NEW.data, '$.input') IS NOT NULL)
BEGIN
  UPDATE plugin_thread_workspace_releases SET active = 0
  WHERE thread_id = NEW.thread_id AND active = 1 AND turn_request_sequence < NEW.sequence;
END;
--> statement-breakpoint
CREATE TRIGGER `plugin_workspace_release_wait_insert`
AFTER INSERT ON thread_waits
WHEN NEW.status <> 'closed'
BEGIN
  UPDATE plugin_thread_workspace_releases SET active = 0
  WHERE active = 1 AND ((thread_id = NEW.thread_id AND (NEW.proposal_kind IS NULL OR NEW.proposal_kind <> 'archive')) OR thread_id IN (
    SELECT target FROM thread_wait_conditions WHERE wait_id = NEW.id AND kind = 'chat'
  ));
END;
--> statement-breakpoint
CREATE TRIGGER `plugin_workspace_release_wait_update`
AFTER UPDATE ON thread_waits
WHEN NEW.status <> 'closed'
BEGIN
  UPDATE plugin_thread_workspace_releases SET active = 0
  WHERE active = 1 AND ((thread_id = NEW.thread_id AND (NEW.proposal_kind IS NULL OR NEW.proposal_kind <> 'archive')) OR thread_id IN (
    SELECT target FROM thread_wait_conditions WHERE wait_id = NEW.id AND kind = 'chat'
  ));
END;
--> statement-breakpoint
CREATE TRIGGER `plugin_workspace_release_condition_insert`
AFTER INSERT ON thread_wait_conditions
WHEN NEW.kind = 'chat' AND EXISTS (SELECT 1 FROM thread_waits WHERE id = NEW.wait_id AND status <> 'closed')
BEGIN
  UPDATE plugin_thread_workspace_releases SET active = 0 WHERE thread_id = NEW.target AND active = 1;
END;
--> statement-breakpoint
CREATE TRIGGER `plugin_workspace_release_condition_update`
AFTER UPDATE ON thread_wait_conditions
WHEN NEW.kind = 'chat' AND EXISTS (SELECT 1 FROM thread_waits WHERE id = NEW.wait_id AND status <> 'closed')
BEGIN
  UPDATE plugin_thread_workspace_releases SET active = 0 WHERE thread_id = NEW.target AND active = 1;
END;
--> statement-breakpoint
CREATE TRIGGER `plugin_workspace_release_producer_insert`
AFTER INSERT ON thread_producers
WHEN NEW.status = 'active'
BEGIN
  UPDATE plugin_thread_workspace_releases SET active = 0 WHERE thread_id = NEW.thread_id AND active = 1;
END;
--> statement-breakpoint
CREATE TRIGGER `plugin_workspace_release_producer_update`
AFTER UPDATE ON thread_producers
WHEN NEW.status = 'active'
BEGIN
  UPDATE plugin_thread_workspace_releases SET active = 0 WHERE thread_id = NEW.thread_id AND active = 1;
END;
--> statement-breakpoint
CREATE TRIGGER `plugin_workspace_release_interaction_insert`
AFTER INSERT ON pending_interactions
WHEN NEW.status IN ('pending', 'resolving')
BEGIN
  UPDATE plugin_thread_workspace_releases SET active = 0 WHERE thread_id = NEW.thread_id AND active = 1;
END;
--> statement-breakpoint
CREATE TRIGGER `plugin_workspace_release_interaction_update`
AFTER UPDATE ON pending_interactions
WHEN NEW.status IN ('pending', 'resolving')
BEGIN
  UPDATE plugin_thread_workspace_releases SET active = 0 WHERE thread_id = NEW.thread_id AND active = 1;
END;
--> statement-breakpoint
CREATE TRIGGER `plugin_workspace_release_background_insert`
AFTER INSERT ON events
WHEN NEW.item_kind = 'backgroundTask' AND NEW.item_id IS NOT NULL
  AND NEW.type IN ('item/started', 'item/backgroundTask/progress')
  AND json_extract(NEW.data, '$.item.status') = 'pending'
  AND COALESCE(json_extract(NEW.data, '$.item.skipTranscript'), 0) = 0
  AND json_extract(NEW.data, '$.item.taskType') IN ('local_workflow', 'local_agent', 'local_subagent', 'local_bash')
  AND NOT EXISTS (
    SELECT 1 FROM events newer
    WHERE newer.thread_id = NEW.thread_id AND newer.item_id = NEW.item_id
      AND newer.item_kind = 'backgroundTask' AND newer.sequence > NEW.sequence
      AND newer.type IN ('item/started', 'item/backgroundTask/progress', 'item/backgroundTask/completed')
  )
BEGIN
  UPDATE plugin_thread_workspace_releases SET active = 0 WHERE thread_id = NEW.thread_id AND active = 1;
END;
--> statement-breakpoint
CREATE TRIGGER `plugin_workspace_release_background_update`
AFTER UPDATE ON events
WHEN NEW.item_kind = 'backgroundTask' AND NEW.item_id IS NOT NULL
  AND NEW.type IN ('item/started', 'item/backgroundTask/progress')
  AND json_extract(NEW.data, '$.item.status') = 'pending'
  AND COALESCE(json_extract(NEW.data, '$.item.skipTranscript'), 0) = 0
  AND json_extract(NEW.data, '$.item.taskType') IN ('local_workflow', 'local_agent', 'local_subagent', 'local_bash')
  AND NOT EXISTS (
    SELECT 1 FROM events newer
    WHERE newer.thread_id = NEW.thread_id AND newer.item_id = NEW.item_id
      AND newer.item_kind = 'backgroundTask' AND newer.sequence > NEW.sequence
      AND newer.type IN ('item/started', 'item/backgroundTask/progress', 'item/backgroundTask/completed')
  )
BEGIN
  UPDATE plugin_thread_workspace_releases SET active = 0 WHERE thread_id = NEW.thread_id AND active = 1;
END;
