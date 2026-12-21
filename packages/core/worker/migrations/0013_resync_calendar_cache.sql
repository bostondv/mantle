-- The calendar cache is only a copy of Google: clearing it forces a full resync, which now leaves out Google's contact birthdays.
DELETE FROM cal_cache_events;
DELETE FROM cal_sync_state;
