ALTER TABLE `list_items` ADD `parent_id` text;--> statement-breakpoint
CREATE INDEX `list_items_parent` ON `list_items` (`list_id`,`parent_id`);--> statement-breakpoint
ALTER TABLE `mock_tasks` ADD `parent` text;