CREATE TABLE `aisle_names` (
	`name` text PRIMARY KEY NOT NULL,
	`aisle` text NOT NULL,
	`source` text NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `list_items` ADD `aisle` text;--> statement-breakpoint
ALTER TABLE `lists` ADD `aisle_order` text;