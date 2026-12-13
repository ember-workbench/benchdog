-- Benchdog Migrate: the ledger. These tables hold the phase, the jobs, the checks, the
-- writers and the events of each migration. Benchdog wrote this file.

CREATE TABLE `benchdog_migrations` (
  `id` varchar(255) NOT NULL PRIMARY KEY,
  `plan_hash` varchar(64) NOT NULL,
  `spec_version` int NOT NULL,
  `shape` varchar(255) NOT NULL,
  `phase` varchar(255) NOT NULL,
  `status` varchar(255) NOT NULL DEFAULT 'active',
  `phase_entered_at` datetime(6) NOT NULL,
  `sync_mode` varchar(255) NOT NULL,
  `flag_key` varchar(255) NOT NULL,
  `owner` varchar(255) NOT NULL,
  `deadline` date NULL,
  `finalized_by` varchar(255) NULL,
  `blocked_by` varchar(255) NULL,
  `last_audit_hash` varchar(255) NULL,
  `read_percent` int NOT NULL DEFAULT 0,
  `created_at` datetime(6) NOT NULL,
  `updated_at` datetime(6) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `benchdog_migration_jobs` (
  `id` bigint NOT NULL AUTO_INCREMENT PRIMARY KEY,
  `migration_id` varchar(255) NOT NULL,
  `kind` varchar(255) NOT NULL,
  `status` varchar(255) NOT NULL DEFAULT 'pending',
  `cursor` text NULL,
  `batch_size` int NOT NULL,
  `rows_total` bigint NULL,
  `rows_done` bigint NOT NULL DEFAULT 0,
  `attempts` int NOT NULL DEFAULT 0,
  `throttle_reason` varchar(255) NULL,
  `last_error` text NULL,
  `started_at` datetime(6) NULL,
  `finished_at` datetime(6) NULL,
  `updated_at` datetime(6) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_bdm_jobs_migration_id_kind` ON `benchdog_migration_jobs` (`migration_id`, `kind`);
--> statement-breakpoint
CREATE TABLE `benchdog_migration_checks` (
  `id` bigint NOT NULL AUTO_INCREMENT PRIMARY KEY,
  `migration_id` varchar(255) NOT NULL,
  `kind` varchar(255) NOT NULL,
  `direction` varchar(255) NOT NULL,
  `name` varchar(255) NULL,
  `rows_compared` bigint NOT NULL DEFAULT 0,
  `mismatches` bigint NOT NULL DEFAULT 0,
  `sample_keys` text NULL,
  `ran_at` datetime(6) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_bdm_checks_migration_id_kind_direction` ON `benchdog_migration_checks` (`migration_id`, `kind`, `direction`);
--> statement-breakpoint
CREATE TABLE `benchdog_migration_counters` (
  `id` bigint NOT NULL AUTO_INCREMENT PRIMARY KEY,
  `migration_id` varchar(255) NOT NULL,
  `kind` varchar(255) NOT NULL,
  `direction` varchar(255) NOT NULL,
  `bucket_at` datetime(6) NOT NULL,
  `compared` bigint NOT NULL DEFAULT 0,
  `mismatches` bigint NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_bdm_counters_migration_id_kind_direction_bucket_at` ON `benchdog_migration_counters` (`migration_id`, `kind`, `direction`, `bucket_at`);
--> statement-breakpoint
CREATE TABLE `benchdog_migration_writers` (
  `id` bigint NOT NULL AUTO_INCREMENT PRIMARY KEY,
  `migration_id` varchar(255) NOT NULL,
  `service` varchar(255) NOT NULL,
  `build` varchar(255) NOT NULL,
  `dual_write_ready` tinyint(1) NOT NULL DEFAULT 0,
  `last_seen_at` datetime(6) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_bdm_writers_migration_id_service_build` ON `benchdog_migration_writers` (`migration_id`, `service`, `build`);
--> statement-breakpoint
CREATE TABLE `benchdog_migration_events` (
  `id` bigint NOT NULL AUTO_INCREMENT PRIMARY KEY,
  `migration_id` varchar(255) NOT NULL,
  `action` varchar(255) NOT NULL,
  `from_phase` varchar(255) NULL,
  `to_phase` varchar(255) NOT NULL,
  `from_status` varchar(255) NULL,
  `to_status` varchar(255) NOT NULL,
  `actor_kind` varchar(255) NOT NULL,
  `actor_id` varchar(255) NOT NULL,
  `approved_by` varchar(255) NULL,
  `reason` text NULL,
  `hash` varchar(64) NOT NULL,
  `at` datetime(6) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_bdm_events_migration_id_at` ON `benchdog_migration_events` (`migration_id`, `at`);
--> statement-breakpoint
CREATE TABLE `benchdog_migration_tombstones` (
  `id` bigint NOT NULL AUTO_INCREMENT PRIMARY KEY,
  `migration_id` varchar(255) NOT NULL,
  `key` varchar(255) NOT NULL,
  `deleted_at` datetime(6) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_bdm_tombstones_migration_id_key` ON `benchdog_migration_tombstones` (`migration_id`, `key`);
