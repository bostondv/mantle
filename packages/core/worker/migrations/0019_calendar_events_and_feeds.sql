CREATE TABLE `calendar_events` (
	`id` text PRIMARY KEY NOT NULL,
	`calendar_id` text NOT NULL,
	`title` text NOT NULL,
	`start` text NOT NULL,
	`end` text NOT NULL,
	`all_day` integer DEFAULT false NOT NULL,
	`member_ids` text DEFAULT '[]' NOT NULL,
	`location` text,
	`notes` text,
	`rrule` text,
	`exdates` text DEFAULT '[]' NOT NULL,
	`series_id` text,
	`original_date` text,
	`created_by` text,
	`updated_at` integer NOT NULL,
	`color_id` text,
	`meal_key` text
);
--> statement-breakpoint
CREATE INDEX `calendar_events_series` ON `calendar_events` (`series_id`);--> statement-breakpoint
CREATE TABLE `calendar_subscriptions` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`url_sealed` text NOT NULL,
	`host` text NOT NULL,
	`tail` text NOT NULL,
	`color` text,
	`member_ids` text DEFAULT '[]' NOT NULL,
	`added_by` text,
	`created_at` integer NOT NULL,
	`last_synced_at` integer,
	`last_error` text,
	`etag` text,
	`last_modified` text,
	`next_sync_at` integer DEFAULT 0 NOT NULL,
	`failures` integer DEFAULT 0 NOT NULL
);
