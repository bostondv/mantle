-- Rebuilds household_settings to drop the primary_member default. No PRAGMA foreign_keys: this schema declares no foreign keys,
-- and Durable Object SQLite cannot change that pragma inside a migration transaction.
CREATE TABLE `__new_household_settings` (
	`id` integer PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`timezone` text NOT NULL,
	`location_name` text NOT NULL,
	`lat` real NOT NULL,
	`lon` real NOT NULL,
	`calendar` text,
	`grocery_list` text,
	`primary_member` text NOT NULL,
	`chores_list` text,
	`meals_to_calendar` integer DEFAULT false NOT NULL,
	`meals_calendar_slots` text DEFAULT '["dinner"]' NOT NULL,
	`meal_times` text DEFAULT '{"breakfast":"07:30","lunch":"12:00","dinner":"17:30"}' NOT NULL,
	`meals_color` text DEFAULT '10' NOT NULL,
	`updated_at` integer NOT NULL,
	`updated_by` text,
	CONSTRAINT "household_settings_singleton" CHECK("__new_household_settings"."id" = 1)
);
--> statement-breakpoint
INSERT INTO `__new_household_settings`("id", "name", "timezone", "location_name", "lat", "lon", "calendar", "grocery_list", "primary_member", "chores_list", "meals_to_calendar", "meals_calendar_slots", "meal_times", "meals_color", "updated_at", "updated_by") SELECT "id", "name", "timezone", "location_name", "lat", "lon", "calendar", "grocery_list", "primary_member", "chores_list", "meals_to_calendar", "meals_calendar_slots", "meal_times", "meals_color", "updated_at", "updated_by" FROM `household_settings`;--> statement-breakpoint
DROP TABLE `household_settings`;--> statement-breakpoint
ALTER TABLE `__new_household_settings` RENAME TO `household_settings`;
