CREATE TABLE `environment_repo_members` (
	`environment_id` text NOT NULL,
	`id` text NOT NULL,
	`project_id` text NOT NULL,
	`host_id` text NOT NULL,
	`checkout_id` text,
	`path` text NOT NULL,
	`branch` text NOT NULL,
	`pin` text NOT NULL,
	`source_identity` text NOT NULL,
	`ownership` text NOT NULL,
	`state` text NOT NULL,
	`receipt` text,
	`error` text,
	`revision` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`environment_id`, `id`),
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `repo_member_checkout_idx` ON `environment_repo_members` (`checkout_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `repo_member_path_idx` ON `environment_repo_members` (`host_id`,`path`) WHERE "environment_repo_members"."state" <> 'retired';--> statement-breakpoint
CREATE TABLE `project_repo_members` (
	`project_id` text NOT NULL,
	`host_id` text NOT NULL,
	`id` text NOT NULL,
	`label` text NOT NULL,
	`source` text NOT NULL,
	`remote` text NOT NULL,
	`base` text NOT NULL,
	PRIMARY KEY(`project_id`, `host_id`, `id`),
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
