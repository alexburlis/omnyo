CREATE TABLE IF NOT EXISTS `thread_callbacks` (
	`thread_id` text PRIMARY KEY NOT NULL,
	`id` text NOT NULL,
	`source_thread_id` text,
	`source_title` text NOT NULL,
	`reason` text NOT NULL,
	`created_at` integer NOT NULL,
	`after_seq` integer NOT NULL,
	`match_text` text NOT NULL
);
--> statement-breakpoint
INSERT INTO `thread_waits` (
	`id`,
	`thread_id`,
	`key`,
	`generation`,
	`kind`,
	`status`,
	`readiness`,
	`created_by`,
	`automation_id`,
	`owner_accepted`,
	`for_text`,
	`resume_text`,
	`marker`,
	`deadline`,
	`chain_start_at`,
	`next_check_at`,
	`check_interval_ms`,
	`check_count`,
	`reminder_at`,
	`reminder_receipt_id`,
	`question_id`,
	`question_revision`,
	`covers_receipt_ids`,
	`proposal_kind`,
	`proposal_receipt_id`,
	`after_wait_id`,
	`dispatch_key`,
	`dispatch_queued_message_id`,
	`dispatch_request_id`,
	`closed_reason`,
	`created_at`,
	`updated_at`,
	`closed_at`
)
SELECT
	'wait_cb_' || tc.`thread_id` || '_' || tc.`id`,
	tc.`thread_id`,
	'callback:' || COALESCE(tc.`source_thread_id`, tc.`id`),
	COALESCE((
		SELECT MAX(w.`generation`)
		FROM `thread_waits` w
		WHERE w.`thread_id` = tc.`thread_id`
			AND w.`key` = 'callback:' || COALESCE(tc.`source_thread_id`, tc.`id`)
	), 0) + 1,
	CASE WHEN tc.`source_thread_id` IS NULL THEN 'event' ELSE 'chat' END,
	'live',
	'all',
	'agent',
	NULL,
	0,
	substr(tc.`reason`, 1, 60),
	NULL,
	tc.`match_text`,
	tc.`created_at` + 604800000,
	tc.`created_at`,
	NULL,
	NULL,
	0,
	NULL,
	NULL,
	NULL,
	NULL,
	'[]',
	NULL,
	NULL,
	NULL,
	NULL,
	NULL,
	NULL,
	NULL,
	tc.`created_at`,
	tc.`created_at`,
	NULL
FROM `thread_callbacks` tc
WHERE NOT EXISTS (
	SELECT 1
	FROM `thread_waits` w
	WHERE w.`thread_id` = tc.`thread_id`
		AND w.`key` = 'callback:' || COALESCE(tc.`source_thread_id`, tc.`id`)
		AND w.`status` <> 'closed'
);
--> statement-breakpoint
INSERT OR IGNORE INTO `thread_wait_conditions` (
	`wait_id`,
	`condition_key`,
	`kind`,
	`target`,
	`label`,
	`state`,
	`after_seq`,
	`result`,
	`met_at`,
	`stall_woken_at`,
	`stall_receipt_id`
)
SELECT
	w.`id`,
	CASE
		WHEN tc.`source_thread_id` IS NULL THEN 'event:legacy-' || tc.`id`
		ELSE 'chat:' || tc.`source_thread_id`
	END,
	CASE WHEN tc.`source_thread_id` IS NULL THEN 'event' ELSE 'chat' END,
	CASE
		WHEN tc.`source_thread_id` IS NULL THEN 'legacy:' || tc.`id`
		ELSE tc.`source_thread_id`
	END,
	tc.`source_title`,
	'pending',
	CASE WHEN tc.`source_thread_id` IS NULL THEN NULL ELSE tc.`after_seq` END,
	NULL,
	NULL,
	NULL,
	NULL
FROM `thread_callbacks` tc
INNER JOIN `thread_waits` w
	ON w.`id` = 'wait_cb_' || tc.`thread_id` || '_' || tc.`id`;
--> statement-breakpoint
DROP TABLE IF EXISTS `thread_callbacks`;
--> statement-breakpoint
DROP TABLE IF EXISTS `thread_timeline_records`;
--> statement-breakpoint
DROP TABLE IF EXISTS `thread_conversation_outlines`;
--> statement-breakpoint
DROP TABLE IF EXISTS `app_settings`;
