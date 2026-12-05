CREATE TABLE `thread_comments` (
	`kind` text DEFAULT 'comment' NOT NULL,
	`id` text PRIMARY KEY NOT NULL,
	`thread_id` text NOT NULL,
	`author_user_id` text NOT NULL,
	`anchor_message_id` text,
	`body` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "thread_comments_kind_check" CHECK("thread_comments"."kind" IN ('comment', 'reply')),
	CONSTRAINT "thread_comments_body_check" CHECK(length(trim("thread_comments"."body")) > 0 AND length("thread_comments"."body") <= 20000)
);
--> statement-breakpoint
CREATE INDEX `thread_comments_thread_created_idx` ON `thread_comments` (`thread_id`,`created_at`,`id`);