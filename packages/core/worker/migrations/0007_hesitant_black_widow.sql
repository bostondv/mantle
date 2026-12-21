CREATE TABLE `cal_cache_events` (
	`calendar_id` text NOT NULL,
	`event_id` text NOT NULL,
	`ical_uid` text,
	`start_day` text NOT NULL,
	`end_day` text NOT NULL,
	`data` text NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`calendar_id`, `event_id`)
);
--> statement-breakpoint
CREATE INDEX `cal_cache_range` ON `cal_cache_events` (`start_day`,`end_day`);--> statement-breakpoint
CREATE TABLE `cal_sync_state` (
	`calendar_id` text PRIMARY KEY NOT NULL,
	`owner_member` text,
	`sync_token` text,
	`window_from` text,
	`window_to` text,
	`synced_at` integer,
	`error` text
);
--> statement-breakpoint
CREATE TABLE `chore_mirrors` (
	`member_id` text PRIMARY KEY NOT NULL,
	`google_list_id` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`error` text,
	`last_pulled_at` integer,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `item_links` (
	`item_id` text NOT NULL,
	`sync_id` text NOT NULL,
	`task_id` text NOT NULL,
	`google_updated` integer,
	`synced_at` integer,
	PRIMARY KEY(`item_id`, `sync_id`)
);
--> statement-breakpoint
CREATE INDEX `item_links_task` ON `item_links` (`sync_id`,`task_id`);--> statement-breakpoint
CREATE TABLE `list_items` (
	`id` text PRIMARY KEY NOT NULL,
	`list_id` text NOT NULL,
	`title` text NOT NULL,
	`notes` text,
	`completed` integer DEFAULT false NOT NULL,
	`position` real DEFAULT 0 NOT NULL,
	`created_by` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer
);
--> statement-breakpoint
CREATE INDEX `list_items_list` ON `list_items` (`list_id`,`deleted_at`,`position`);--> statement-breakpoint
CREATE TABLE `list_syncs` (
	`id` text PRIMARY KEY NOT NULL,
	`list_id` text NOT NULL,
	`member_id` text NOT NULL,
	`google_list_id` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`error` text,
	`last_pulled_at` integer,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `list_syncs_list_member` ON `list_syncs` (`list_id`,`member_id`);--> statement-breakpoint
CREATE TABLE `lists` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`kind` text DEFAULT 'todo' NOT NULL,
	`color` text,
	`emoji` text,
	`position` integer DEFAULT 0 NOT NULL,
	`created_by` text,
	`created_at` integer NOT NULL,
	`archived_at` integer
);
--> statement-breakpoint
CREATE TABLE `member_chore_links` (
	`member_id` text NOT NULL,
	`chore_id` text NOT NULL,
	`date` text NOT NULL,
	`task_id` text NOT NULL,
	`synced_at` integer,
	PRIMARY KEY(`member_id`, `chore_id`, `date`)
);
--> statement-breakpoint
CREATE INDEX `member_chore_links_task` ON `member_chore_links` (`member_id`,`task_id`);