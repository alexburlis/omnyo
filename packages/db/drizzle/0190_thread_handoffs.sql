CREATE TABLE `thread_handoffs` (
	`target_thread_id` text PRIMARY KEY NOT NULL,
	`source_thread_id` text NOT NULL,
	FOREIGN KEY (`target_thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`source_thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `thread_handoffs_source_idx` ON `thread_handoffs` (`source_thread_id`);--> statement-breakpoint
ALTER TABLE `threads` ADD `storage_retention_retry_at` integer;--> statement-breakpoint
CREATE INDEX `thread_moves_root_idx` ON `thread_moves` (`root_thread_id`);