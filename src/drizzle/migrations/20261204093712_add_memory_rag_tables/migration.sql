CREATE TABLE `memory_embedding_config` (
	`id` text PRIMARY KEY,
	`provider_name` text NOT NULL,
	`base_url` text NOT NULL,
	`api_key` text NOT NULL,
	`model_id` text NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `memory_vectors` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`scope_key` text NOT NULL,
	`bucket` text NOT NULL,
	`file` text NOT NULL,
	`model_id` text NOT NULL,
	`content_hash` text NOT NULL,
	`dimension` integer NOT NULL,
	`embedding` blob NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_memory_vectors_key` ON `memory_vectors` (`scope_key`,`bucket`,`file`);