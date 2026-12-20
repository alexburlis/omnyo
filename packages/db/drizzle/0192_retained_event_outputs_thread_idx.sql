ALTER TABLE `retained_event_outputs` ADD `thread_id` text;--> statement-breakpoint
UPDATE `retained_event_outputs` SET `thread_id` = (SELECT `events`.`thread_id` FROM `events` WHERE `events`.`id` = `retained_event_outputs`.`event_id`) WHERE `thread_id` IS NULL;--> statement-breakpoint
CREATE INDEX `retained_event_outputs_thread_event_idx` ON `retained_event_outputs` (`thread_id`,`event_id`);