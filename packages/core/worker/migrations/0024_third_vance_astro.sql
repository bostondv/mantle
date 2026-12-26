CREATE TABLE `push_devices` (
	`id` text PRIMARY KEY NOT NULL,
	`member_id` text NOT NULL,
	`session_id` text,
	`platform` text NOT NULL,
	`token` text NOT NULL,
	`device_name` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `push_devices_token` ON `push_devices` (`token`);--> statement-breakpoint
CREATE INDEX `push_devices_member` ON `push_devices` (`member_id`);--> statement-breakpoint
CREATE TABLE `push_prefs` (
	`member_id` text PRIMARY KEY NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`calendar` integer DEFAULT true NOT NULL,
	`chores` integer DEFAULT true NOT NULL,
	`meals` integer DEFAULT true NOT NULL,
	`lists` integer DEFAULT false NOT NULL,
	`updated_at` integer NOT NULL
);
