// GENERATED from migrations/*.sql by scripts/gen-migrations.ts (npm run db:generate -w @fd/worker). Do not edit by hand.
// Migrations are append-only: a schema change is a new drizzle migration, never an edit to one that has run.
export interface Migration {
  readonly name: string;
  readonly statements: readonly string[];
}

export const MIGRATIONS: readonly Migration[] = [
  {
    name: "0000_init",
    statements: [
      "CREATE TABLE `albums` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`name` text NOT NULL,\n\t`cover_photo_id` text,\n\t`created_at` integer NOT NULL,\n\t`created_by` text\n);",
      "CREATE TABLE `auth_counters` (\n\t`key` text PRIMARY KEY NOT NULL,\n\t`window_start` integer NOT NULL,\n\t`count` integer DEFAULT 0 NOT NULL\n);",
      "CREATE TABLE `chore_profiles` (\n\t`chore_id` text NOT NULL,\n\t`profile_id` text NOT NULL,\n\tPRIMARY KEY(`chore_id`, `profile_id`)\n);",
      "CREATE TABLE `chores` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`title` text NOT NULL,\n\t`emoji` text,\n\t`type` text NOT NULL,\n\t`up_for_grabs` integer DEFAULT false NOT NULL,\n\t`rrule` text,\n\t`start_date` text NOT NULL,\n\t`until_date` text,\n\t`time` text,\n\t`daypart` text,\n\t`stars` integer DEFAULT 0 NOT NULL,\n\t`notes` text,\n\t`created_by` text,\n\t`archived_at` integer\n);",
      "CREATE TABLE `completions` (\n\t`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,\n\t`chore_id` text NOT NULL,\n\t`profile_id` text,\n\t`date` text NOT NULL,\n\t`completed_by` text,\n\t`completed_at` integer NOT NULL,\n\t`stars_awarded` integer DEFAULT 0 NOT NULL\n);",
      "CREATE INDEX `completions_chore_date` ON `completions` (`chore_id`,`date`);",
      "CREATE TABLE `drafts` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`source_type` text NOT NULL,\n\t`status` text DEFAULT 'pending' NOT NULL,\n\t`input_ref` text,\n\t`draft_json` text,\n\t`created_by` text,\n\t`created_at` integer NOT NULL,\n\t`updated_at` integer NOT NULL\n);",
      "CREATE TABLE `exceptions` (\n\t`chore_id` text NOT NULL,\n\t`date` text NOT NULL,\n\t`kind` text NOT NULL,\n\t`moved_to` text,\n\tPRIMARY KEY(`chore_id`, `date`)\n);",
      "CREATE TABLE `ingredients` (\n\t`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,\n\t`recipe_id` text NOT NULL,\n\t`position` integer NOT NULL,\n\t`raw` text NOT NULL,\n\t`qty` real,\n\t`unit` text,\n\t`item` text,\n\t`note` text,\n\t`grp` text\n);",
      "CREATE INDEX `ingredients_recipe` ON `ingredients` (`recipe_id`,`position`);",
      "CREATE TABLE `list_meta` (\n\t`list_id` text PRIMARY KEY NOT NULL,\n\t`kind` text NOT NULL,\n\t`color` text,\n\t`emoji` text\n);",
      "CREATE TABLE `login_codes` (\n\t`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,\n\t`email` text NOT NULL,\n\t`code_hash` text NOT NULL,\n\t`expires_at` integer NOT NULL,\n\t`attempts` integer DEFAULT 0 NOT NULL,\n\t`used_at` integer,\n\t`created_at` integer DEFAULT 0 NOT NULL\n);",
      "CREATE INDEX `login_codes_email` ON `login_codes` (`email`);",
      "CREATE TABLE `mail_outbox` (\n\t`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,\n\t`to` text NOT NULL,\n\t`subject` text NOT NULL,\n\t`text` text NOT NULL,\n\t`html` text,\n\t`sent_at` integer NOT NULL\n);",
      "CREATE TABLE `meal_entries` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`date` text NOT NULL,\n\t`meal` text NOT NULL,\n\t`position` integer DEFAULT 0 NOT NULL,\n\t`recipe_id` text,\n\t`free_text` text,\n\t`servings` integer,\n\t`cooked_at` integer,\n\t`added_by` text\n);",
      "CREATE INDEX `meal_entries_date` ON `meal_entries` (`date`,`meal`);",
      "CREATE TABLE `mock_calendar_events` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`calendar_id` text NOT NULL,\n\t`title` text NOT NULL,\n\t`start` text NOT NULL,\n\t`end` text NOT NULL,\n\t`all_day` integer DEFAULT false NOT NULL,\n\t`member_ids` text DEFAULT '[]' NOT NULL,\n\t`location` text,\n\t`notes` text,\n\t`rrule` text,\n\t`created_by` text,\n\t`updated_at` integer NOT NULL\n);",
      "CREATE TABLE `mock_task_lists` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`title` text NOT NULL,\n\t`position` integer DEFAULT 0 NOT NULL\n);",
      "CREATE TABLE `mock_tasks` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`list_id` text NOT NULL,\n\t`title` text NOT NULL,\n\t`notes` text,\n\t`due` text,\n\t`completed` integer DEFAULT false NOT NULL,\n\t`position` integer DEFAULT 0 NOT NULL,\n\t`updated_at` integer NOT NULL\n);",
      "CREATE INDEX `mock_tasks_list` ON `mock_tasks` (`list_id`);",
      "CREATE TABLE `pairings` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`code_hash` text NOT NULL,\n\t`secret_hash` text NOT NULL,\n\t`status` text NOT NULL,\n\t`device_name` text,\n\t`approved_by` text,\n\t`created_at` integer NOT NULL,\n\t`expires_at` integer NOT NULL,\n\t`user_agent` text,\n\t`ip_hint` text\n);",
      "CREATE TABLE `pantry_staples` (\n\t`item` text PRIMARY KEY NOT NULL\n);",
      "CREATE TABLE `photos` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`album_id` text NOT NULL,\n\t`taken_at` integer,\n\t`width` integer,\n\t`height` integer,\n\t`display_key` text NOT NULL,\n\t`thumb_key` text NOT NULL,\n\t`uploaded_by` text,\n\t`created_at` integer NOT NULL,\n\t`caption` text\n);",
      "CREATE INDEX `photos_album` ON `photos` (`album_id`);",
      "CREATE UNIQUE INDEX `photos_album_id` ON `photos` (`album_id`,`id`);",
      "CREATE TABLE `recipes` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`title` text NOT NULL,\n\t`source_url` text,\n\t`source_site` text,\n\t`photo_key` text,\n\t`emoji` text,\n\t`servings` integer,\n\t`yield_text` text,\n\t`prep_minutes` integer,\n\t`cook_minutes` integer,\n\t`tags` text DEFAULT '[]' NOT NULL,\n\t`favourite` integer DEFAULT false NOT NULL,\n\t`notes` text,\n\t`created_by` text,\n\t`created_at` integer NOT NULL,\n\t`updated_at` integer NOT NULL\n);",
      "CREATE TABLE `reward_profiles` (\n\t`reward_id` text NOT NULL,\n\t`profile_id` text NOT NULL,\n\tPRIMARY KEY(`reward_id`, `profile_id`)\n);",
      "CREATE TABLE `rewards` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`name` text NOT NULL,\n\t`emoji` text,\n\t`cost` integer NOT NULL,\n\t`repeatable` integer DEFAULT true NOT NULL,\n\t`archived_at` integer\n);",
      "CREATE TABLE `sessions` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`kind` text NOT NULL,\n\t`member_id` text,\n\t`device_name` text NOT NULL,\n\t`user_agent` text,\n\t`created_at` integer NOT NULL,\n\t`last_seen_at` integer NOT NULL,\n\t`expires_at` integer NOT NULL\n);",
      "CREATE INDEX `sessions_expires` ON `sessions` (`expires_at`);",
      "CREATE TABLE `star_ledger` (\n\t`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,\n\t`profile_id` text NOT NULL,\n\t`delta` integer NOT NULL,\n\t`reason` text NOT NULL,\n\t`ref_id` text,\n\t`at` integer NOT NULL,\n\t`by` text\n);",
      "CREATE INDEX `star_ledger_profile` ON `star_ledger` (`profile_id`);",
      "CREATE TABLE `steps` (\n\t`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,\n\t`recipe_id` text NOT NULL,\n\t`position` integer NOT NULL,\n\t`text` text NOT NULL\n);",
      "CREATE INDEX `steps_recipe` ON `steps` (`recipe_id`,`position`);",
    ],
  },
  {
    name: "0001_violet_carmella_unuscione",
    statements: [
      "CREATE TABLE `signin_links` (\n\t`token_hash` text PRIMARY KEY NOT NULL,\n\t`member_id` text NOT NULL,\n\t`created_at` integer NOT NULL,\n\t`expires_at` integer NOT NULL,\n\t`used_at` integer\n);",
      "DROP TABLE `login_codes`;",
      "DROP TABLE `mail_outbox`;",
      "ALTER TABLE `pairings` ADD `started_from` text DEFAULT 'pair' NOT NULL;",
      "ALTER TABLE `pairings` ADD `kind` text;",
    ],
  },
  {
    name: "0002_soft_blizzard",
    statements: [
      "CREATE TABLE `household_log` (\n\t`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,\n\t`at` integer NOT NULL,\n\t`by` text NOT NULL,\n\t`action` text NOT NULL,\n\t`detail` text\n);",
      "CREATE TABLE `household_settings` (\n\t`id` integer PRIMARY KEY NOT NULL,\n\t`name` text NOT NULL,\n\t`timezone` text NOT NULL,\n\t`location_name` text NOT NULL,\n\t`lat` real NOT NULL,\n\t`lon` real NOT NULL,\n\t`calendar` text,\n\t`grocery_list` text,\n\t`updated_at` integer NOT NULL,\n\t`updated_by` text,\n\tCONSTRAINT \"household_settings_singleton\" CHECK(\"household_settings\".\"id\" = 1)\n);",
      "CREATE TABLE `members` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`name` text NOT NULL,\n\t`color` text NOT NULL,\n\t`email` text,\n\t`kid` integer DEFAULT false NOT NULL,\n\t`stars` integer DEFAULT false NOT NULL,\n\t`calendar` text,\n\t`position` integer DEFAULT 0 NOT NULL,\n\t`archived_at` integer\n);",
      "CREATE UNIQUE INDEX `members_email_unique` ON `members` (`email`);",
      "CREATE INDEX `members_position` ON `members` (`position`);",
    ],
  },
  {
    name: "0003_overrated_lord_tyger",
    statements: [
      "CREATE TABLE `chore_task_links` (\n\t`chore_id` text NOT NULL,\n\t`date` text NOT NULL,\n\t`list_id` text NOT NULL,\n\t`task_id` text NOT NULL,\n\t`synced_at` integer,\n\tPRIMARY KEY(`chore_id`, `date`)\n);",
      "CREATE INDEX `chore_task_links_task` ON `chore_task_links` (`list_id`,`task_id`);",
      "ALTER TABLE `household_settings` ADD `chores_list` text;",
      "ALTER TABLE `mock_tasks` ADD `removed_as` text;",
    ],
  },
  {
    name: "0004_silent_master_mold",
    statements: [
      "CREATE TABLE `meal_event_links` (\n\t`date` text NOT NULL,\n\t`meal` text NOT NULL,\n\t`calendar_id` text NOT NULL,\n\t`event_id` text,\n\t`synced_at` integer,\n\tPRIMARY KEY(`date`, `meal`)\n);",
      "CREATE INDEX `meal_event_links_pending` ON `meal_event_links` (`synced_at`);",
      "ALTER TABLE `household_settings` ADD `meals_to_calendar` integer DEFAULT false NOT NULL;",
      "ALTER TABLE `household_settings` ADD `meals_calendar_slots` text DEFAULT '[\"dinner\"]' NOT NULL;",
      "ALTER TABLE `household_settings` ADD `meal_times` text DEFAULT '{\"breakfast\":\"07:30\",\"lunch\":\"12:00\",\"dinner\":\"17:30\"}' NOT NULL;",
      "ALTER TABLE `household_settings` ADD `meals_color` text DEFAULT '10' NOT NULL;",
      "ALTER TABLE `mock_calendar_events` ADD `color_id` text;",
      "ALTER TABLE `mock_calendar_events` ADD `meal_key` text;",
    ],
  },
  {
    name: "0005_robust_shadowcat",
    statements: [
      "ALTER TABLE `pairings` ADD `next_path` text;",
    ],
  },
  {
    name: "0006_spooky_famine",
    statements: [
      "ALTER TABLE `household_settings` ADD `primary_member` text DEFAULT 'member' NOT NULL;",
      "ALTER TABLE `members` ADD `calendar_owner` text;",
      "-- existing member calendars are read and written with the primary's connection (the one Google account so far)\nUPDATE `members` SET `calendar_owner` = (SELECT `primary_member` FROM `household_settings` WHERE `id` = 1) WHERE `calendar` IS NOT NULL;",
    ],
  },
  {
    name: "0007_hesitant_black_widow",
    statements: [
      "CREATE TABLE `cal_cache_events` (\n\t`calendar_id` text NOT NULL,\n\t`event_id` text NOT NULL,\n\t`ical_uid` text,\n\t`start_day` text NOT NULL,\n\t`end_day` text NOT NULL,\n\t`data` text NOT NULL,\n\t`updated_at` integer NOT NULL,\n\tPRIMARY KEY(`calendar_id`, `event_id`)\n);",
      "CREATE INDEX `cal_cache_range` ON `cal_cache_events` (`start_day`,`end_day`);",
      "CREATE TABLE `cal_sync_state` (\n\t`calendar_id` text PRIMARY KEY NOT NULL,\n\t`owner_member` text,\n\t`sync_token` text,\n\t`window_from` text,\n\t`window_to` text,\n\t`synced_at` integer,\n\t`error` text\n);",
      "CREATE TABLE `chore_mirrors` (\n\t`member_id` text PRIMARY KEY NOT NULL,\n\t`google_list_id` text NOT NULL,\n\t`status` text DEFAULT 'active' NOT NULL,\n\t`error` text,\n\t`last_pulled_at` integer,\n\t`created_at` integer NOT NULL\n);",
      "CREATE TABLE `item_links` (\n\t`item_id` text NOT NULL,\n\t`sync_id` text NOT NULL,\n\t`task_id` text NOT NULL,\n\t`google_updated` integer,\n\t`synced_at` integer,\n\tPRIMARY KEY(`item_id`, `sync_id`)\n);",
      "CREATE INDEX `item_links_task` ON `item_links` (`sync_id`,`task_id`);",
      "CREATE TABLE `list_items` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`list_id` text NOT NULL,\n\t`title` text NOT NULL,\n\t`notes` text,\n\t`completed` integer DEFAULT false NOT NULL,\n\t`position` real DEFAULT 0 NOT NULL,\n\t`created_by` text,\n\t`created_at` integer NOT NULL,\n\t`updated_at` integer NOT NULL,\n\t`deleted_at` integer\n);",
      "CREATE INDEX `list_items_list` ON `list_items` (`list_id`,`deleted_at`,`position`);",
      "CREATE TABLE `list_syncs` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`list_id` text NOT NULL,\n\t`member_id` text NOT NULL,\n\t`google_list_id` text NOT NULL,\n\t`status` text DEFAULT 'active' NOT NULL,\n\t`error` text,\n\t`last_pulled_at` integer,\n\t`created_at` integer NOT NULL\n);",
      "CREATE UNIQUE INDEX `list_syncs_list_member` ON `list_syncs` (`list_id`,`member_id`);",
      "CREATE TABLE `lists` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`title` text NOT NULL,\n\t`kind` text DEFAULT 'todo' NOT NULL,\n\t`color` text,\n\t`emoji` text,\n\t`position` integer DEFAULT 0 NOT NULL,\n\t`created_by` text,\n\t`created_at` integer NOT NULL,\n\t`archived_at` integer\n);",
      "CREATE TABLE `member_chore_links` (\n\t`member_id` text NOT NULL,\n\t`chore_id` text NOT NULL,\n\t`date` text NOT NULL,\n\t`task_id` text NOT NULL,\n\t`synced_at` integer,\n\tPRIMARY KEY(`member_id`, `chore_id`, `date`)\n);",
      "CREATE INDEX `member_chore_links_task` ON `member_chore_links` (`member_id`,`task_id`);",
    ],
  },
  {
    name: "0008_square_blob",
    statements: [
      "CREATE TABLE `drawings` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`title` text,\n\t`image_key` text NOT NULL,\n\t`thumb_key` text NOT NULL,\n\t`width` integer NOT NULL,\n\t`height` integer NOT NULL,\n\t`created_by` text,\n\t`created_at` integer NOT NULL,\n\t`updated_at` integer NOT NULL\n);",
      "CREATE INDEX `drawings_recent` ON `drawings` (`created_at`);",
      "CREATE TABLE `notes` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`title` text DEFAULT '' NOT NULL,\n\t`body` text DEFAULT '' NOT NULL,\n\t`color` text,\n\t`pinned` integer DEFAULT false NOT NULL,\n\t`position` real DEFAULT 0 NOT NULL,\n\t`created_by` text,\n\t`updated_by` text,\n\t`created_at` integer NOT NULL,\n\t`updated_at` integer NOT NULL,\n\t`archived_at` integer\n);",
      "CREATE INDEX `notes_order` ON `notes` (`archived_at`,`pinned`,`updated_at`);",
    ],
  },
  {
    name: "0009_groovy_hairball",
    statements: [
      "CREATE TABLE `import_tokens` (\n\t`member_id` text PRIMARY KEY NOT NULL,\n\t`token_hash` text NOT NULL,\n\t`created_at` integer NOT NULL,\n\t`last_used_at` integer\n);",
      "CREATE UNIQUE INDEX `import_tokens_token_hash_unique` ON `import_tokens` (`token_hash`);",
    ],
  },
  {
    name: "0010_certain_mordo",
    statements: [
      "ALTER TABLE `recipes` ADD `heads_up` text;",
    ],
  },
  {
    name: "0011_blue_bug",
    statements: [
      "ALTER TABLE `members` ADD `birthday` text;",
    ],
  },
  {
    name: "0012_clear_legacy_family_calendar",
    statements: [
      "-- 'family' was a placeholder calendar in old household files; it is not a Google calendar. No calendar means nothing is synced or shown.\nUPDATE members SET calendar = NULL, calendar_owner = NULL WHERE calendar = 'family';",
    ],
  },
  {
    name: "0013_resync_calendar_cache",
    statements: [
      "-- The calendar cache is only a copy of Google: clearing it forces a full resync, which now leaves out Google's contact birthdays.\nDELETE FROM cal_cache_events;\nDELETE FROM cal_sync_state;",
    ],
  },
  {
    name: "0014_plain_metal_master",
    statements: [
      "ALTER TABLE `list_items` ADD `starred` integer DEFAULT false NOT NULL;",
      "ALTER TABLE `list_items` ADD `due` text;",
      "ALTER TABLE `lists` ADD `sort` text DEFAULT 'manual' NOT NULL;",
    ],
  },
  {
    name: "0015_productive_tigra",
    statements: [
      "CREATE TABLE `aisle_names` (\n\t`name` text PRIMARY KEY NOT NULL,\n\t`aisle` text NOT NULL,\n\t`source` text NOT NULL,\n\t`updated_at` integer NOT NULL\n);",
      "ALTER TABLE `list_items` ADD `aisle` text;",
      "ALTER TABLE `lists` ADD `aisle_order` text;",
    ],
  },
  {
    name: "0016_solid_scorpion",
    statements: [
      "ALTER TABLE `list_items` ADD `parent_id` text;",
      "CREATE INDEX `list_items_parent` ON `list_items` (`list_id`,`parent_id`);",
      "ALTER TABLE `mock_tasks` ADD `parent` text;",
    ],
  },
  {
    name: "0017_pantry_defaults",
    statements: [
      "-- Broader pantry defaults: things most kitchens already have (oils, spices, condiments, baking basics). Additive only: nothing is removed, edits in Settings stay.\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('salt');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('black pepper');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('white pepper');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('olive oil');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('extra-virgin olive oil');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('vegetable oil');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('canola oil');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('avocado oil');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('coconut oil');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('sesame oil');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('cooking spray');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('white vinegar');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('apple cider vinegar');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('balsamic vinegar');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('red wine vinegar');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('rice vinegar');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('sherry vinegar');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('soy sauce');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('tamari');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('worcestershire sauce');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('fish sauce');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('oyster sauce');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('hoisin sauce');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('hot sauce');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('sriracha');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('ketchup');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('mustard');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('dijon mustard');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('mayonnaise');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('ground cumin');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('ground coriander');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('paprika');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('smoked paprika');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('chili powder');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('cayenne');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('chili flakes');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('red pepper flakes');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('ground cinnamon');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('nutmeg');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('ground ginger');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('turmeric');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('garlic powder');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('onion powder');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('dried oregano');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('dried thyme');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('dried rosemary');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('dried basil');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('bay leaf');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('italian seasoning');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('curry powder');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('garam masala');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('allspice');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('ground cloves');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('ground cardamom');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('mustard powder');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('sesame seeds');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('everything bagel seasoning');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('flour');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('all-purpose flour');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('sugar');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('brown sugar');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('icing sugar');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('baking powder');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('baking soda');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('cornstarch');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('vanilla extract');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('cocoa powder');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('yeast');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('breadcrumbs');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('honey');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('maple syrup');\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('butter');",
    ],
  },
  {
    name: "0018_drop_primary_member_default",
    statements: [
      "-- Rebuilds household_settings to drop the primary_member default. No PRAGMA foreign_keys: this schema declares no foreign keys,\n-- and Durable Object SQLite cannot change that pragma inside a migration transaction.\nCREATE TABLE `__new_household_settings` (\n\t`id` integer PRIMARY KEY NOT NULL,\n\t`name` text NOT NULL,\n\t`timezone` text NOT NULL,\n\t`location_name` text NOT NULL,\n\t`lat` real NOT NULL,\n\t`lon` real NOT NULL,\n\t`calendar` text,\n\t`grocery_list` text,\n\t`primary_member` text NOT NULL,\n\t`chores_list` text,\n\t`meals_to_calendar` integer DEFAULT false NOT NULL,\n\t`meals_calendar_slots` text DEFAULT '[\"dinner\"]' NOT NULL,\n\t`meal_times` text DEFAULT '{\"breakfast\":\"07:30\",\"lunch\":\"12:00\",\"dinner\":\"17:30\"}' NOT NULL,\n\t`meals_color` text DEFAULT '10' NOT NULL,\n\t`updated_at` integer NOT NULL,\n\t`updated_by` text,\n\tCONSTRAINT \"household_settings_singleton\" CHECK(\"__new_household_settings\".\"id\" = 1)\n);",
      "INSERT INTO `__new_household_settings`(\"id\", \"name\", \"timezone\", \"location_name\", \"lat\", \"lon\", \"calendar\", \"grocery_list\", \"primary_member\", \"chores_list\", \"meals_to_calendar\", \"meals_calendar_slots\", \"meal_times\", \"meals_color\", \"updated_at\", \"updated_by\") SELECT \"id\", \"name\", \"timezone\", \"location_name\", \"lat\", \"lon\", \"calendar\", \"grocery_list\", \"primary_member\", \"chores_list\", \"meals_to_calendar\", \"meals_calendar_slots\", \"meal_times\", \"meals_color\", \"updated_at\", \"updated_by\" FROM `household_settings`;",
      "DROP TABLE `household_settings`;",
      "ALTER TABLE `__new_household_settings` RENAME TO `household_settings`;",
    ],
  },
  {
    name: "0019_calendar_events_and_feeds",
    statements: [
      "CREATE TABLE `calendar_events` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`calendar_id` text NOT NULL,\n\t`title` text NOT NULL,\n\t`start` text NOT NULL,\n\t`end` text NOT NULL,\n\t`all_day` integer DEFAULT false NOT NULL,\n\t`member_ids` text DEFAULT '[]' NOT NULL,\n\t`location` text,\n\t`notes` text,\n\t`rrule` text,\n\t`exdates` text DEFAULT '[]' NOT NULL,\n\t`series_id` text,\n\t`original_date` text,\n\t`created_by` text,\n\t`updated_at` integer NOT NULL,\n\t`color_id` text,\n\t`meal_key` text\n);",
      "CREATE INDEX `calendar_events_series` ON `calendar_events` (`series_id`);",
      "CREATE TABLE `calendar_subscriptions` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`name` text NOT NULL,\n\t`url_sealed` text NOT NULL,\n\t`host` text NOT NULL,\n\t`tail` text NOT NULL,\n\t`color` text,\n\t`member_ids` text DEFAULT '[]' NOT NULL,\n\t`added_by` text,\n\t`created_at` integer NOT NULL,\n\t`last_synced_at` integer,\n\t`last_error` text,\n\t`etag` text,\n\t`last_modified` text,\n\t`next_sync_at` integer DEFAULT 0 NOT NULL,\n\t`failures` integer DEFAULT 0 NOT NULL\n);",
    ],
  },
  {
    name: "0020_entitlements_and_usage",
    statements: [
      "CREATE TABLE `plan_state` (\n\t`id` integer PRIMARY KEY NOT NULL,\n\t`entitlements` text NOT NULL,\n\t`updated_at` integer NOT NULL\n);",
      "CREATE TABLE `usage_counters` (\n\t`key` text PRIMARY KEY NOT NULL,\n\t`value` integer DEFAULT 0 NOT NULL\n);",
      "ALTER TABLE `drawings` ADD `bytes` integer DEFAULT 0 NOT NULL;",
      "ALTER TABLE `photos` ADD `bytes` integer DEFAULT 0 NOT NULL;",
    ],
  },
  {
    name: "0021_pantry_milk_oil_vinegar",
    statements: [
      "-- \"oil\" and \"vinegar\" (like \"mustard\") cover every variety; milk joins the staples. Additive only.\nINSERT OR IGNORE INTO pantry_staples (item) VALUES ('milk');",
      "INSERT OR IGNORE INTO pantry_staples (item) VALUES ('oil');",
      "INSERT OR IGNORE INTO pantry_staples (item) VALUES ('vinegar');",
    ],
  },
  {
    name: "0022_clever_puma",
    statements: [
      "CREATE TABLE `mcp_tokens` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`member_id` text NOT NULL,\n\t`name` text NOT NULL,\n\t`scope` text NOT NULL,\n\t`token_hash` text NOT NULL,\n\t`created_at` integer NOT NULL,\n\t`last_used_at` integer\n);",
      "CREATE UNIQUE INDEX `mcp_tokens_token_hash_unique` ON `mcp_tokens` (`token_hash`);",
      "CREATE INDEX `mcp_tokens_member` ON `mcp_tokens` (`member_id`);",
    ],
  },
  {
    name: "0023_worthless_husk",
    statements: [
      "CREATE TABLE `oauth_grants` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`member_id` text NOT NULL,\n\t`client_id` text NOT NULL,\n\t`client_name` text NOT NULL,\n\t`redirect_host` text NOT NULL,\n\t`scope` text NOT NULL,\n\t`access_hash` text NOT NULL,\n\t`access_expires_at` integer NOT NULL,\n\t`refresh_hash` text NOT NULL,\n\t`expires_at` integer NOT NULL,\n\t`created_at` integer NOT NULL,\n\t`last_used_at` integer\n);",
      "CREATE UNIQUE INDEX `oauth_grants_access_hash_unique` ON `oauth_grants` (`access_hash`);",
      "CREATE UNIQUE INDEX `oauth_grants_refresh_hash_unique` ON `oauth_grants` (`refresh_hash`);",
      "CREATE INDEX `oauth_grants_member` ON `oauth_grants` (`member_id`);",
      "CREATE TABLE `oauth_used_refresh` (\n\t`hash` text PRIMARY KEY NOT NULL,\n\t`grant_id` text NOT NULL,\n\t`used_at` integer NOT NULL\n);",
    ],
  },
  {
    name: "0024_third_vance_astro",
    statements: [
      "CREATE TABLE `push_devices` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`member_id` text NOT NULL,\n\t`session_id` text,\n\t`platform` text NOT NULL,\n\t`token` text NOT NULL,\n\t`device_name` text,\n\t`created_at` integer NOT NULL,\n\t`updated_at` integer NOT NULL\n);",
      "CREATE UNIQUE INDEX `push_devices_token` ON `push_devices` (`token`);",
      "CREATE INDEX `push_devices_member` ON `push_devices` (`member_id`);",
      "CREATE TABLE `push_prefs` (\n\t`member_id` text PRIMARY KEY NOT NULL,\n\t`enabled` integer DEFAULT true NOT NULL,\n\t`calendar` integer DEFAULT true NOT NULL,\n\t`chores` integer DEFAULT true NOT NULL,\n\t`meals` integer DEFAULT true NOT NULL,\n\t`lists` integer DEFAULT false NOT NULL,\n\t`updated_at` integer NOT NULL\n);",
    ],
  },
  {
    name: "0025_rich_robin_chapel",
    statements: [
      "ALTER TABLE `push_prefs` ADD `notice_channel` text DEFAULT 'both' NOT NULL;",
    ],
  },
  {
    name: "0026_quick_lady_bullseye",
    statements: [
      "ALTER TABLE `household_settings` ADD `nav` text;",
    ],
  },
  {
    name: "0027_wooden_squirrel_girl",
    statements: [
      "ALTER TABLE `household_settings` ADD `frame_family_settings` integer DEFAULT true NOT NULL;",
    ],
  },
  {
    name: "0028_famous_tiger_shark",
    statements: [
      "ALTER TABLE `meal_entries` ADD `note` text;",
    ],
  },
];
