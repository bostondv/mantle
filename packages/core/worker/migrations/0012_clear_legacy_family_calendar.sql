-- 'family' was a placeholder calendar in old household files; it is not a Google calendar. No calendar means nothing is synced or shown.
UPDATE members SET calendar = NULL, calendar_owner = NULL WHERE calendar = 'family';
