-- The run list, newest first, read one page at a time in index order. A page of one status skips
-- the others inside the index.
CREATE INDEX `runs_owner_history_idx` ON `runs` (`owner_id`,`created_at`,`id`,`status`);
--> statement-breakpoint
-- Move the cached thread behind every other run column, keeping each value. Earlier migrations
-- appended small columns after it, so every list, status and event write followed the thread's
-- whole chain of overflow pages to reach them. SQLite appends an added column, so add it again,
-- copy it and drop the original; indexes, triggers and constraints stay in place.
ALTER TABLE `runs` RENAME COLUMN `thread_snapshot` TO `thread_snapshot_moved`;
--> statement-breakpoint
ALTER TABLE `runs` ADD `thread_snapshot` text;
--> statement-breakpoint
UPDATE `runs` SET `thread_snapshot` = `thread_snapshot_moved`, `thread_snapshot_moved` = NULL;
--> statement-breakpoint
ALTER TABLE `runs` DROP COLUMN `thread_snapshot_moved`;
