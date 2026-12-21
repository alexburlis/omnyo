CREATE TABLE `machine_access_decisions` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`project_id` text NOT NULL,
	`thread_id` text NOT NULL,
	`automation_id` text,
	`source_host_id` text NOT NULL,
	`target_host_id` text NOT NULL,
	`capability` text NOT NULL,
	`decision` text NOT NULL,
	`grant_key` text,
	`created_at` integer NOT NULL,
	`revoked_at` integer
);
--> statement-breakpoint
CREATE INDEX `machine_access_owner_idx` ON `machine_access_decisions` (`owner_id`,`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `machine_access_grant_idx` ON `machine_access_decisions` (`grant_key`) WHERE "machine_access_decisions"."revoked_at" is null;--> statement-breakpoint
CREATE TABLE `machine_command_sessions` (
	`terminal_id` text PRIMARY KEY NOT NULL,
	`decision_id` text NOT NULL,
	`run_id` text,
	FOREIGN KEY (`terminal_id`) REFERENCES `terminal_sessions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`decision_id`) REFERENCES `machine_access_decisions`(`id`) ON UPDATE no action ON DELETE cascade
);
