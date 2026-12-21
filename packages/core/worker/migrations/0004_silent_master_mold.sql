CREATE TABLE `meal_event_links` (
	`date` text NOT NULL,
	`meal` text NOT NULL,
	`calendar_id` text NOT NULL,
	`event_id` text,
	`synced_at` integer,
	PRIMARY KEY(`date`, `meal`)
);
--> statement-breakpoint
CREATE INDEX `meal_event_links_pending` ON `meal_event_links` (`synced_at`);--> statement-breakpoint
ALTER TABLE `household_settings` ADD `meals_to_calendar` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `household_settings` ADD `meals_calendar_slots` text DEFAULT '["dinner"]' NOT NULL;--> statement-breakpoint
ALTER TABLE `household_settings` ADD `meal_times` text DEFAULT '{"breakfast":"07:30","lunch":"12:00","dinner":"17:30"}' NOT NULL;--> statement-breakpoint
ALTER TABLE `household_settings` ADD `meals_color` text DEFAULT '10' NOT NULL;--> statement-breakpoint
ALTER TABLE `mock_calendar_events` ADD `color_id` text;--> statement-breakpoint
ALTER TABLE `mock_calendar_events` ADD `meal_key` text;