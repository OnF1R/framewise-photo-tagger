import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function createDatabase(fileName = ':memory:') {
  if (fileName !== ':memory:') {
    mkdirSync(path.dirname(path.resolve(fileName)), { recursive: true });
  }

  const db = new DatabaseSync(fileName);
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  if (fileName !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL');
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS photos (
      id TEXT PRIMARY KEY,
      storage_id TEXT UNIQUE,
      original_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size INTEGER NOT NULL,
      status TEXT NOT NULL,
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      auto_tagged_at TEXT
    );

    CREATE TABLE IF NOT EXISTS tags (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      normalized_name TEXT NOT NULL UNIQUE,
      color TEXT NOT NULL,
      source TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS photo_tags (
      photo_id TEXT NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
      tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
      source TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (photo_id, tag_id)
    );

    CREATE TABLE IF NOT EXISTS tag_suggestions (
      photo_id TEXT NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      normalized_name TEXT NOT NULL,
      confidence REAL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (photo_id, normalized_name)
    );

    CREATE TABLE IF NOT EXISTS auto_tag_jobs (
      id TEXT PRIMARY KEY,
      photo_id TEXT NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
      prompt_id TEXT,
      status TEXT NOT NULL,
      error TEXT,
      result_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS photo_tags_photo_idx ON photo_tags(photo_id);
    CREATE INDEX IF NOT EXISTS suggestions_photo_idx ON tag_suggestions(photo_id);
    CREATE INDEX IF NOT EXISTS jobs_photo_idx ON auto_tag_jobs(photo_id, created_at DESC);
  `);

  return db;
}
