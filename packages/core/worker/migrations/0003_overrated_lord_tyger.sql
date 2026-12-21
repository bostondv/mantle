CREATE TABLE `chore_task_links` (
	`chore_id` text NOT NULL,
	`date` text NOT NULL,
	`list_id` text NOT NULL,
	`task_id` text NOT NULL,
	`synced_at` integer,
	PRIMARY KEY(`chore_id`, `date`)
);
--> statement-breakpoint
CREATE INDEX `chore_task_links_task` ON `chore_task_links` (`list_id`,`task_id`);--> statement-breakpoint
ALTER TABLE `household_settings` ADD `chores_list` text;--> statement-breakpoint
ALTER TABLE `mock_tasks` ADD `removed_as` text;