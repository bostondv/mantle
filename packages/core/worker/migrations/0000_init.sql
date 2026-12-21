CREATE TABLE `albums` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`cover_photo_id` text,
	`created_at` integer NOT NULL,
	`created_by` text
);
--> statement-breakpoint
CREATE TABLE `auth_counters` (
	`key` text PRIMARY KEY NOT NULL,
	`window_start` integer NOT NULL,
	`count` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `chore_profiles` (
	`chore_id` text NOT NULL,
	`profile_id` text NOT NULL,
	PRIMARY KEY(`chore_id`, `profile_id`)
);
--> statement-breakpoint
CREATE TABLE `chores` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`emoji` text,
	`type` text NOT NULL,
	`up_for_grabs` integer DEFAULT false NOT NULL,
	`rrule` text,
	`start_date` text NOT NULL,
	`until_date` text,
	`time` text,
	`daypart` text,
	`stars` integer DEFAULT 0 NOT NULL,
	`notes` text,
	`created_by` text,
	`archived_at` integer
);
--> statement-breakpoint
CREATE TABLE `completions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`chore_id` text NOT NULL,
	`profile_id` text,
	`date` text NOT NULL,
	`completed_by` text,
	`completed_at` integer NOT NULL,
	`stars_awarded` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE INDEX `completions_chore_date` ON `completions` (`chore_id`,`date`);--> statement-breakpoint
CREATE TABLE `drafts` (
	`id` text PRIMARY KEY NOT NULL,
	`source_type` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`input_ref` text,
	`draft_json` text,
	`created_by` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `exceptions` (
	`chore_id` text NOT NULL,
	`date` text NOT NULL,
	`kind` text NOT NULL,
	`moved_to` text,
	PRIMARY KEY(`chore_id`, `date`)
);
--> statement-breakpoint
CREATE TABLE `ingredients` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`recipe_id` text NOT NULL,
	`position` integer NOT NULL,
	`raw` text NOT NULL,
	`qty` real,
	`unit` text,
	`item` text,
	`note` text,
	`grp` text
);
--> statement-breakpoint
CREATE INDEX `ingredients_recipe` ON `ingredients` (`recipe_id`,`position`);--> statement-breakpoint
CREATE TABLE `list_meta` (
	`list_id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`color` text,
	`emoji` text
);
--> statement-breakpoint
CREATE TABLE `login_codes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`email` text NOT NULL,
	`code_hash` text NOT NULL,
	`expires_at` integer NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`used_at` integer,
	`created_at` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE INDEX `login_codes_email` ON `login_codes` (`email`);--> statement-breakpoint
CREATE TABLE `mail_outbox` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`to` text NOT NULL,
	`subject` text NOT NULL,
	`text` text NOT NULL,
	`html` text,
	`sent_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `meal_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`date` text NOT NULL,
	`meal` text NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`recipe_id` text,
	`free_text` text,
	`servings` integer,
	`cooked_at` integer,
	`added_by` text
);
--> statement-breakpoint
CREATE INDEX `meal_entries_date` ON `meal_entries` (`date`,`meal`);--> statement-breakpoint
CREATE TABLE `mock_calendar_events` (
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
	`created_by` text,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `mock_task_lists` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`position` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `mock_tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`list_id` text NOT NULL,
	`title` text NOT NULL,
	`notes` text,
	`due` text,
	`completed` integer DEFAULT false NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `mock_tasks_list` ON `mock_tasks` (`list_id`);--> statement-breakpoint
CREATE TABLE `pairings` (
	`id` text PRIMARY KEY NOT NULL,
	`code_hash` text NOT NULL,
	`secret_hash` text NOT NULL,
	`status` text NOT NULL,
	`device_name` text,
	`approved_by` text,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`user_agent` text,
	`ip_hint` text
);
--> statement-breakpoint
CREATE TABLE `pantry_staples` (
	`item` text PRIMARY KEY NOT NULL
);
--> statement-breakpoint
CREATE TABLE `photos` (
	`id` text PRIMARY KEY NOT NULL,
	`album_id` text NOT NULL,
	`taken_at` integer,
	`width` integer,
	`height` integer,
	`display_key` text NOT NULL,
	`thumb_key` text NOT NULL,
	`uploaded_by` text,
	`created_at` integer NOT NULL,
	`caption` text
);
--> statement-breakpoint
CREATE INDEX `photos_album` ON `photos` (`album_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `photos_album_id` ON `photos` (`album_id`,`id`);--> statement-breakpoint
CREATE TABLE `recipes` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`source_url` text,
	`source_site` text,
	`photo_key` text,
	`emoji` text,
	`servings` integer,
	`yield_text` text,
	`prep_minutes` integer,
	`cook_minutes` integer,
	`tags` text DEFAULT '[]' NOT NULL,
	`favourite` integer DEFAULT false NOT NULL,
	`notes` text,
	`created_by` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `reward_profiles` (
	`reward_id` text NOT NULL,
	`profile_id` text NOT NULL,
	PRIMARY KEY(`reward_id`, `profile_id`)
);
--> statement-breakpoint
CREATE TABLE `rewards` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`emoji` text,
	`cost` integer NOT NULL,
	`repeatable` integer DEFAULT true NOT NULL,
	`archived_at` integer
);
--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`member_id` text,
	`device_name` text NOT NULL,
	`user_agent` text,
	`created_at` integer NOT NULL,
	`last_seen_at` integer NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `sessions_expires` ON `sessions` (`expires_at`);--> statement-breakpoint
CREATE TABLE `star_ledger` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`profile_id` text NOT NULL,
	`delta` integer NOT NULL,
	`reason` text NOT NULL,
	`ref_id` text,
	`at` integer NOT NULL,
	`by` text
);
--> statement-breakpoint
CREATE INDEX `star_ledger_profile` ON `star_ledger` (`profile_id`);--> statement-breakpoint
CREATE TABLE `steps` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`recipe_id` text NOT NULL,
	`position` integer NOT NULL,
	`text` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `steps_recipe` ON `steps` (`recipe_id`,`position`);