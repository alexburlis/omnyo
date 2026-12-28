DROP INDEX IF EXISTS `events_thread_state_thread_sequence_idx`;
--> statement-breakpoint
CREATE INDEX `events_thread_state_thread_sequence_idx` ON `events` (`thread_id`,`sequence`,`type`,CASE WHEN json_valid(`data`) THEN json_extract(`data`, '$.kind') END) WHERE "events"."type" IN ('thread/goal/updated', 'thread/goal/cleared', 'thread/extensionState/updated');
