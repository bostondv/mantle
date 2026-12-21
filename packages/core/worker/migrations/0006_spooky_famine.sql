ALTER TABLE `household_settings` ADD `primary_member` text DEFAULT 'member' NOT NULL;--> statement-breakpoint
ALTER TABLE `members` ADD `calendar_owner` text;--> statement-breakpoint
-- existing member calendars are read and written with the primary's connection (the one Google account so far)
UPDATE `members` SET `calendar_owner` = (SELECT `primary_member` FROM `household_settings` WHERE `id` = 1) WHERE `calendar` IS NOT NULL;
