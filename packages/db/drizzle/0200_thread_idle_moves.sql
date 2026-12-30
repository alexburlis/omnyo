CREATE TABLE `thread_idle_moves` (
	`move_id` text PRIMARY KEY NOT NULL,
	`thread_id` text NOT NULL,
	`target_host_id` text NOT NULL,
	`request` text NOT NULL,
	`status` text NOT NULL,
	`detail` text,
	`sequence` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `thread_idle_moves_active_idx` ON `thread_idle_moves` (`thread_id`) WHERE "thread_idle_moves"."status" = 'preparing';--> statement-breakpoint
CREATE INDEX `thread_idle_moves_sequence_idx` ON `thread_idle_moves` (`thread_id`,`sequence`);
