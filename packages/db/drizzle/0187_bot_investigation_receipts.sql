CREATE TABLE `bot_investigation_completions` (
	`operation_id` text PRIMARY KEY NOT NULL,
	`binding` text NOT NULL,
	`worker` text NOT NULL,
	`host_identity` text NOT NULL,
	`issued` integer DEFAULT 0 NOT NULL,
	`result` text,
	`settlement_id` text,
	CONSTRAINT "bot_investigation_settlement_check" CHECK(("bot_investigation_completions"."settlement_id" IS NULL) = ("bot_investigation_completions"."result" IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `bot_investigation_worker_unique` ON `bot_investigation_completions` (`worker`);--> statement-breakpoint
CREATE UNIQUE INDEX `bot_investigation_settlement_unique` ON `bot_investigation_completions` (`settlement_id`);--> statement-breakpoint
CREATE TABLE `bot_investigation_effects` (
	`effect_id` text PRIMARY KEY NOT NULL,
	`operation_id` text NOT NULL,
	`outcome` text,
	FOREIGN KEY (`operation_id`) REFERENCES `bot_investigation_completions`(`operation_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "bot_investigation_outcome_check" CHECK("bot_investigation_effects"."outcome" IN ('completed', 'failed', 'stopped'))
);
--> statement-breakpoint
CREATE INDEX `bot_investigation_pending` ON `bot_investigation_effects` (`operation_id`,`outcome`);