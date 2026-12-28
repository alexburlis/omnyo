CREATE TABLE IF NOT EXISTS `retained_event_output_stats` (
	`id` integer PRIMARY KEY NOT NULL,
	`row_count` integer DEFAULT 0 NOT NULL,
	`total_bytes` integer DEFAULT 0 NOT NULL,
	`initialized` integer DEFAULT 0 NOT NULL,
	`backfill_last_event_id` text,
	CONSTRAINT "retained_event_output_stats_singleton_check" CHECK("retained_event_output_stats"."id" = 1)
);
--> statement-breakpoint
INSERT OR IGNORE INTO `retained_event_output_stats` (`id`, `row_count`, `total_bytes`, `initialized`, `backfill_last_event_id`)
VALUES (1, 0, 0, 0, NULL);
--> statement-breakpoint
DROP TRIGGER IF EXISTS `retained_event_output_stats_insert`;
--> statement-breakpoint
CREATE TRIGGER `retained_event_output_stats_insert`
AFTER INSERT ON `retained_event_outputs`
WHEN EXISTS (
	SELECT 1
	FROM `retained_event_output_stats`
	WHERE `id` = 1
		AND (
			`initialized` = 1
			OR (`backfill_last_event_id` IS NOT NULL AND NEW.`event_id` <= `backfill_last_event_id`)
		)
)
BEGIN
	UPDATE `retained_event_output_stats`
	SET
		`row_count` = `row_count` + 1,
		`total_bytes` = `total_bytes` + octet_length(NEW.`value`)
	WHERE `id` = 1;
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `retained_event_output_stats_update`;
--> statement-breakpoint
CREATE TRIGGER `retained_event_output_stats_update`
AFTER UPDATE OF `value` ON `retained_event_outputs`
WHEN EXISTS (
	SELECT 1
	FROM `retained_event_output_stats`
	WHERE `id` = 1
		AND (
			`initialized` = 1
			OR (`backfill_last_event_id` IS NOT NULL AND NEW.`event_id` <= `backfill_last_event_id`)
		)
)
BEGIN
	UPDATE `retained_event_output_stats`
	SET
		`total_bytes` = MAX(0, `total_bytes` + octet_length(NEW.`value`) - octet_length(OLD.`value`))
	WHERE `id` = 1;
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `retained_event_output_stats_delete`;
--> statement-breakpoint
CREATE TRIGGER `retained_event_output_stats_delete`
AFTER DELETE ON `retained_event_outputs`
WHEN EXISTS (
	SELECT 1
	FROM `retained_event_output_stats`
	WHERE `id` = 1
		AND (
			`initialized` = 1
			OR (`backfill_last_event_id` IS NOT NULL AND OLD.`event_id` <= `backfill_last_event_id`)
		)
)
BEGIN
	UPDATE `retained_event_output_stats`
	SET
		`row_count` = MAX(0, `row_count` - 1),
		`total_bytes` = MAX(0, `total_bytes` - octet_length(OLD.`value`))
	WHERE `id` = 1;
END;
