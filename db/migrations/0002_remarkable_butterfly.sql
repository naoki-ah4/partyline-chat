-- drizzle-kit は rooms を作り直す SQL を出すが、他の表から参照されているので、Durable Object では外部キーのエラーになる。
ALTER TABLE `rooms` ADD `kind` text DEFAULT 'room' NOT NULL CONSTRAINT "rooms_kind" CHECK(`kind` IN ('room', 'dm'));
