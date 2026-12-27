ALTER TABLE `messages` ADD `retracted_at` integer;--> statement-breakpoint
CREATE INDEX `messages_by_retracted` ON `messages` (`retracted_at`) WHERE "messages"."retracted_at" IS NOT NULL;