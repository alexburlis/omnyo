CREATE TABLE `native_cleanup_holds` (
	`thread_id` text NOT NULL,
	`owner_user_id` text NOT NULL,
	`host_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`session_id` text NOT NULL,
	`profile_id` text,
	`reason` text NOT NULL,
	`deleted_at` integer NOT NULL,
	PRIMARY KEY(`thread_id`, `host_id`, `provider_id`, `session_id`)
);
