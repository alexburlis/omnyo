CREATE TABLE `bot_assignment_fences` (
	`assignment` text PRIMARY KEY NOT NULL,
	`generation` integer NOT NULL,
	`fenced_through` integer NOT NULL,
	`transfer` text,
	`activated_transfer` text,
	`revision` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `work_attempt_threads` (
	`thread_id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`generation` integer NOT NULL,
	`attempt_id` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `work_attempt_task` ON `work_attempt_threads` (`task_id`,`generation`);--> statement-breakpoint
CREATE TABLE `work_handoffs` (
	`request_id` text PRIMARY KEY NOT NULL,
	`thread_id` text NOT NULL,
	`state` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `work_handoff_thread` ON `work_handoffs` (`thread_id`,`state`);--> statement-breakpoint
ALTER TABLE `thread_questions` ADD `work_binding` text;