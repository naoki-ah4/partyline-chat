CREATE TABLE `attachments` (
	`id` text PRIMARY KEY NOT NULL,
	`message_id` text,
	`uploader_id` text NOT NULL,
	`filename` text NOT NULL,
	`content_type` text NOT NULL,
	`size` integer NOT NULL,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`uploader_id`) REFERENCES `participants`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `attachments_by_message` ON `attachments` (`message_id`);--> statement-breakpoint
CREATE TABLE `mentions` (
	`participant_id` text NOT NULL,
	`message_id` text NOT NULL,
	PRIMARY KEY(`participant_id`, `message_id`),
	FOREIGN KEY (`participant_id`) REFERENCES `participants`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `messages` (
	`id` text PRIMARY KEY NOT NULL,
	`room_id` text NOT NULL,
	`author_id` text NOT NULL,
	`audience` text DEFAULT 'room' NOT NULL,
	`body` text NOT NULL,
	FOREIGN KEY (`room_id`) REFERENCES `rooms`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`author_id`) REFERENCES `participants`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "messages_audience" CHECK("messages"."audience" IN ('room', 'agents'))
);
--> statement-breakpoint
CREATE INDEX `messages_by_room` ON `messages` (`room_id`,`id`);--> statement-breakpoint
CREATE TABLE `participants` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`role` text DEFAULT 'member' NOT NULL,
	`handle` text NOT NULL,
	`access_sub` text,
	`email` text,
	`disabled_at` integer,
	CONSTRAINT "participants_kind" CHECK("participants"."kind" IN ('human', 'agent', 'system')),
	CONSTRAINT "participants_role" CHECK("participants"."role" IN ('admin', 'member')),
	CONSTRAINT "participants_admin_is_human" CHECK("participants"."role" <> 'admin' OR "participants"."kind" = 'human')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `participants_handle_unique` ON `participants` (`handle`);--> statement-breakpoint
CREATE UNIQUE INDEX `participants_access_sub_unique` ON `participants` (`access_sub`);--> statement-breakpoint
CREATE UNIQUE INDEX `participants_email_unique` ON `participants` (`email`);--> statement-breakpoint
CREATE TABLE `profiles` (
	`participant_id` text PRIMARY KEY NOT NULL,
	`display_name` text NOT NULL,
	`description` text,
	`avatar_url` text,
	FOREIGN KEY (`participant_id`) REFERENCES `participants`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `room_members` (
	`room_id` text NOT NULL,
	`participant_id` text NOT NULL,
	`last_read_id` text,
	`wake_tokens` real,
	`wake_updated_at` integer,
	PRIMARY KEY(`room_id`, `participant_id`),
	FOREIGN KEY (`room_id`) REFERENCES `rooms`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`participant_id`) REFERENCES `participants`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`last_read_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `rooms` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`paused_at` integer,
	`archived_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `rooms_name_unique` ON `rooms` (`name`);--> statement-breakpoint
CREATE TABLE `settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `tokens` (
	`id` text PRIMARY KEY NOT NULL,
	`participant_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`label` text,
	`revoked_at` integer,
	FOREIGN KEY (`participant_id`) REFERENCES `participants`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tokens_token_hash_unique` ON `tokens` (`token_hash`);