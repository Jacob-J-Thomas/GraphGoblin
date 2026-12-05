CREATE TABLE `chat_pending_inputs` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`audience_key` text NOT NULL,
	`conversation_id` text NOT NULL,
	`request_id` text NOT NULL,
	`request_hash` text NOT NULL,
	`position` integer NOT NULL,
	`dispatch_generation` integer DEFAULT 0 NOT NULL,
	`input` text,
	`actor` text NOT NULL,
	`state` text NOT NULL,
	`audio_id` text,
	`error` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `chat_pending_request_idx` ON `chat_pending_inputs` (`conversation_id`,`request_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `chat_pending_order_idx` ON `chat_pending_inputs` (`conversation_id`,`position`);--> statement-breakpoint
CREATE INDEX `chat_pending_dispatch_idx` ON `chat_pending_inputs` (`state`,`conversation_id`,`position`);--> statement-breakpoint
CREATE UNIQUE INDEX `chat_pending_audio_idx` ON `chat_pending_inputs` (`audio_id`);--> statement-breakpoint
ALTER TABLE `chat_conversations` ADD `last_input` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `chat_conversations` ADD `queue_continued_through` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `chat_conversations` ADD `queue_hold_token` text;--> statement-breakpoint
ALTER TABLE `chat_conversations` ADD `queue_hold_reason` text;--> statement-breakpoint
ALTER TABLE `chat_conversations` ADD `queue_held_turn_id` text;
