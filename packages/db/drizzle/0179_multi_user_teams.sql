CREATE TABLE `team_members` (
	`user_id` text PRIMARY KEY NOT NULL,
	`relay_user_id` text,
	`role` text DEFAULT 'member' NOT NULL,
	`github_login` text,
	`display_name` text NOT NULL,
	`handle` text NOT NULL,
	`avatar_url` text,
	`onboarding_completed_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `team_members_relay_user_idx` ON `team_members` (`relay_user_id`);--> statement-breakpoint
CREATE INDEX `team_members_role_idx` ON `team_members` (`role`);--> statement-breakpoint
CREATE TABLE `user_preferences` (
	`user_id` text PRIMARY KEY NOT NULL,
	`default_thread_machine_id` text,
	`last_used_machine_id` text,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `user_ui_preferences` (
	`user_id` text NOT NULL,
	`key` text NOT NULL,
	`value_json` text NOT NULL,
	`revision` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `key`)
);
--> statement-breakpoint
CREATE TABLE `workspace_settings` (
	`id` text PRIMARY KEY DEFAULT 'default' NOT NULL,
	`name` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
DROP INDEX `thread_sections_name_idx`;--> statement-breakpoint
ALTER TABLE `thread_sections` ADD `owner_user_id` text DEFAULT 'local-owner' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `thread_sections_owner_name_idx` ON `thread_sections` (`owner_user_id`,`name`);--> statement-breakpoint
ALTER TABLE `hosts` ADD `owner_user_id` text DEFAULT 'local-owner' NOT NULL;--> statement-breakpoint
ALTER TABLE `hosts` ADD `execution_enabled` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
CREATE INDEX `hosts_owner_idx` ON `hosts` (`owner_user_id`);--> statement-breakpoint
ALTER TABLE `project_attachments` ADD `owner_user_id` text DEFAULT 'local-owner' NOT NULL;--> statement-breakpoint
ALTER TABLE `projects` ADD `owner_user_id` text DEFAULT 'local-owner' NOT NULL;--> statement-breakpoint
ALTER TABLE `prompt_history_entries` ADD `owner_user_id` text DEFAULT 'local-owner' NOT NULL;--> statement-breakpoint
ALTER TABLE `thread_groups` ADD `owner_user_id` text DEFAULT 'local-owner' NOT NULL;--> statement-breakpoint
CREATE INDEX `thread_groups_owner_idx` ON `thread_groups` (`owner_user_id`);--> statement-breakpoint
ALTER TABLE `threads` ADD `owner_user_id` text DEFAULT 'local-owner' NOT NULL;--> statement-breakpoint
INSERT OR IGNORE INTO `user_ui_preferences` (`user_id`, `key`, `value_json`, `revision`, `updated_at`)
SELECT 'local-owner', `key`, `value_json`, `revision`, `updated_at`
FROM `ui_preferences`;