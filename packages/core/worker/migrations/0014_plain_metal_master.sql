ALTER TABLE `list_items` ADD `starred` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `list_items` ADD `due` text;--> statement-breakpoint
ALTER TABLE `lists` ADD `sort` text DEFAULT 'manual' NOT NULL;