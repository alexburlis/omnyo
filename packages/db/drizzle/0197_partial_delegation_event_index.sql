DROP INDEX IF EXISTS `events_thread_type_item_kind_sequence_idx`;
--> statement-breakpoint
CREATE INDEX `events_thread_type_item_kind_sequence_idx` ON `events` (`thread_id`,`type`,`item_kind`,`sequence`) WHERE "events"."item_kind" IN ('agentMessage', 'plan', 'backgroundTask', 'delegation', 'toolCall') AND "events"."type" IN ('item/started', 'item/completed', 'item/backgroundTask/progress', 'item/backgroundTask/completed', 'item/delegation/progress', 'item/delegation/completed');
