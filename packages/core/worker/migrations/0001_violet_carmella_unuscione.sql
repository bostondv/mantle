CREATE TABLE `signin_links` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`member_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`used_at` integer
);
--> statement-breakpoint
DROP TABLE `login_codes`;--> statement-breakpoint
DROP TABLE `mail_outbox`;--> statement-breakpoint
ALTER TABLE `pairings` ADD `started_from` text DEFAULT 'pair' NOT NULL;--> statement-breakpoint
ALTER TABLE `pairings` ADD `kind` text;