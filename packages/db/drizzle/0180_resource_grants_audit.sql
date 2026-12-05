ALTER TABLE `team_members` ADD `membership_generation` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
CREATE TABLE `resource_grants` (
  `id` text PRIMARY KEY NOT NULL,
  `resource_kind` text NOT NULL,
  `resource_id` text NOT NULL,
  `subject_type` text NOT NULL,
  `subject_id` text NOT NULL,
  `permission` text NOT NULL,
  `granted_by_user_id` text NOT NULL,
  `membership_generation` integer NOT NULL,
  `created_at` integer NOT NULL,
  `revoked_at` integer,
  CONSTRAINT `resource_grants_subject_type_check` CHECK (`subject_type` IN ('user', 'workspace')),
  CONSTRAINT `resource_grants_permission_check` CHECK (`permission` IN ('view', 'comment', 'edit', 'use')),
  CONSTRAINT `resource_grants_generation_check` CHECK (`membership_generation` >= 0)
);
--> statement-breakpoint
CREATE INDEX `resource_grants_resource_idx` ON `resource_grants` (`resource_kind`, `resource_id`, `revoked_at`);
--> statement-breakpoint
CREATE INDEX `resource_grants_subject_idx` ON `resource_grants` (`subject_type`, `subject_id`, `revoked_at`);
--> statement-breakpoint
CREATE TABLE `audit_events` (
  `id` text PRIMARY KEY NOT NULL,
  `actor_user_id` text NOT NULL,
  `actor_role` text NOT NULL,
  `action` text NOT NULL,
  `resource_kind` text NOT NULL,
  `resource_id` text NOT NULL,
  `outcome` text NOT NULL,
  `detail_json` text DEFAULT '{}' NOT NULL,
  `created_at` integer NOT NULL,
  CONSTRAINT `audit_events_actor_role_check` CHECK (`actor_role` IN ('owner', 'admin', 'member')),
  CONSTRAINT `audit_events_outcome_check` CHECK (`outcome` IN ('allow', 'deny', 'error')),
  CONSTRAINT `audit_events_detail_json_check` CHECK (json_valid(`detail_json`))
);
--> statement-breakpoint
CREATE INDEX `audit_events_time_idx` ON `audit_events` (`created_at`);
--> statement-breakpoint
CREATE INDEX `audit_events_actor_time_idx` ON `audit_events` (`actor_user_id`, `created_at`);
--> statement-breakpoint
CREATE INDEX `audit_events_resource_time_idx` ON `audit_events` (`resource_kind`, `resource_id`, `created_at`);
--> statement-breakpoint
CREATE TRIGGER `audit_events_no_update` BEFORE UPDATE ON `audit_events`
BEGIN SELECT RAISE(ABORT, 'Audit events are append-only'); END;
--> statement-breakpoint
CREATE TRIGGER `audit_events_no_delete` BEFORE DELETE ON `audit_events`
BEGIN SELECT RAISE(ABORT, 'Audit events are append-only'); END;
--> statement-breakpoint
CREATE TRIGGER `audit_events_no_replace` BEFORE INSERT ON `audit_events`
WHEN EXISTS (SELECT 1 FROM `audit_events` WHERE `id` = NEW.`id`)
BEGIN SELECT RAISE(ABORT, 'Audit events are append-only'); END;
