ALTER TABLE `team_members` ADD `relay_generation_synced` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `team_members` ADD `removal_state` text DEFAULT 'active' NOT NULL;