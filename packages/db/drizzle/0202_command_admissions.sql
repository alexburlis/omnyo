CREATE TABLE `command_admissions` (
	`position` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`terminal_id` text NOT NULL,
	`host_id` text NOT NULL,
	`owner_id` text NOT NULL,
	`operation_id` text NOT NULL,
	`fingerprint` text NOT NULL,
	`mode` text NOT NULL,
	`phase` text NOT NULL,
	`instance_id` text NOT NULL,
	`boot_id` text,
	`dispatched` integer DEFAULT false NOT NULL,
	`deadline` integer NOT NULL,
	FOREIGN KEY (`host_id`) REFERENCES `hosts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `command_admissions_terminal_id_unique` ON `command_admissions` (`terminal_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `command_admissions_operation` ON `command_admissions` (`owner_id`,`operation_id`);--> statement-breakpoint
CREATE INDEX `command_admissions_pending` ON `command_admissions` (`host_id`,`position`) WHERE "command_admissions"."phase" <> 'finished';