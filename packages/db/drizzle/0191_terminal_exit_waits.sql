ALTER TABLE `terminal_sessions` ADD `single_command` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `terminal_sessions` ADD `exited_at` integer;--> statement-breakpoint
ALTER TABLE `thread_waits` ADD `requested_deadline` integer;--> statement-breakpoint
ALTER TABLE `thread_waits` ADD `requested_deadline_duration_ms` integer;
