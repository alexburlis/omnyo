ALTER TABLE `thread_owner_inputs` ADD `reserved_wait_id` text;--> statement-breakpoint
ALTER TABLE `thread_owner_inputs` ADD `reserved_generation` integer;--> statement-breakpoint
ALTER TABLE `thread_wait_results` ADD `handle_kind` text;--> statement-breakpoint
ALTER TABLE `thread_wait_results` ADD `correlation_id` text;--> statement-breakpoint
ALTER TABLE `thread_wait_results` ADD `producer_attempt` integer;--> statement-breakpoint
ALTER TABLE `thread_wait_results` ADD `producer_request_id` text;--> statement-breakpoint
ALTER TABLE `thread_wait_results` ADD `producer_turn_id` text;--> statement-breakpoint
ALTER TABLE `thread_wait_results` ADD `event_key` text;--> statement-breakpoint
ALTER TABLE `thread_wait_results` ADD `expires_at` integer;--> statement-breakpoint
ALTER TABLE `thread_wait_results` ADD `outcome` text;--> statement-breakpoint
ALTER TABLE `thread_wait_results` ADD `result_ref` text;--> statement-breakpoint
CREATE UNIQUE INDEX `thread_results_producer_idx` ON `thread_wait_results` (`thread_id`,`handle_kind`,`correlation_id`,`producer_attempt`) WHERE "thread_wait_results"."handle_kind" is not null;--> statement-breakpoint
CREATE INDEX `thread_results_event_idx` ON `thread_wait_results` (`event_key`,`outcome`);--> statement-breakpoint
CREATE INDEX `thread_results_request_idx` ON `thread_wait_results` (`source_thread_id`,`producer_request_id`);--> statement-breakpoint
ALTER TABLE `thread_waits` ADD `explicit_phase` text;--> statement-breakpoint
ALTER TABLE `thread_waits` ADD `owner_turn_id` text;--> statement-breakpoint
ALTER TABLE `thread_waits` ADD `yield_call_id` text;--> statement-breakpoint
ALTER TABLE `thread_waits` ADD `yield_request_key` text;--> statement-breakpoint
ALTER TABLE `thread_waits` ADD `yield_input_hash` text;--> statement-breakpoint
ALTER TABLE `thread_waits` ADD `yield_evidence` text;--> statement-breakpoint
ALTER TABLE `thread_waits` ADD `yield_response` text;--> statement-breakpoint
ALTER TABLE `thread_waits` ADD `explicit_delivery` text;--> statement-breakpoint
ALTER TABLE `thread_waits` ADD `migration_link` text;--> statement-breakpoint
CREATE UNIQUE INDEX `thread_waits_current_explicit_idx` ON `thread_waits` (`thread_id`) WHERE "thread_waits"."explicit_phase" in ('yielding','waiting','claimed');--> statement-breakpoint
CREATE UNIQUE INDEX `thread_waits_yield_request_idx` ON `thread_waits` (`thread_id`,`owner_turn_id`,`yield_request_key`) WHERE "thread_waits"."yield_request_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `thread_waits_yield_call_idx` ON `thread_waits` (`thread_id`,`owner_turn_id`,`yield_call_id`) WHERE "thread_waits"."yield_call_id" is not null;