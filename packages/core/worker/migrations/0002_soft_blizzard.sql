CREATE TABLE `household_log` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`at` integer NOT NULL,
	`by` text NOT NULL,
	`action` text NOT NULL,
	`detail` text
);
--> statement-breakpoint
CREATE TABLE `household_settings` (
	`id` integer PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`timezone` text NOT NULL,
	`location_name` text NOT NULL,
	`lat` real NOT NULL,
	`lon` real NOT NULL,
	`calendar` text,
	`grocery_list` text,
	`updated_at` integer NOT NULL,
	`updated_by` text,
	CONSTRAINT "household_settings_singleton" CHECK("household_settings"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE `members` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`color` text NOT NULL,
	`email` text,
	`kid` integer DEFAULT false NOT NULL,
	`stars` integer DEFAULT false NOT NULL,
	`calendar` text,
	`position` integer DEFAULT 0 NOT NULL,
	`archived_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `members_email_unique` ON `members` (`email`);--> statement-breakpoint
CREATE INDEX `members_position` ON `members` (`position`);