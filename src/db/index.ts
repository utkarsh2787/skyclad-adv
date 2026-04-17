import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { config } from '../config';

let db: Database.Database;

export function getDb(): Database.Database {
  if (!db) {
    throw new Error('Database not initialised — call initDb() first');
  }
  return db;
}

export function initDb(): Database.Database {
  const dbPath = path.resolve(config.database.path);
  const dbDir = path.dirname(dbPath);

  if (!fs.existsSync(dbDir)) {
    fs.mkdirSync(dbDir, { recursive: true });
  }

  db = new Database(dbPath);

  // WAL mode for better concurrent read performance
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  runMigrations(db);
  return db;
}

function runMigrations(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      id          TEXT PRIMARY KEY,
      created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE TABLE IF NOT EXISTS extractions (
      id                  TEXT PRIMARY KEY,
      session_id          TEXT NOT NULL REFERENCES sessions(id),
      file_name           TEXT NOT NULL,
      file_hash           TEXT NOT NULL,

      -- Detection fields (flattened for queryability)
      document_type       TEXT,
      document_name       TEXT,
      applicable_role     TEXT,
      category            TEXT,
      confidence          TEXT,
      detection_reason    TEXT,
      is_required         INTEGER NOT NULL DEFAULT 1,

      -- Holder fields (flattened to allow identity cross-checks without JSON parsing)
      holder_name         TEXT,
      date_of_birth       TEXT,
      nationality         TEXT,
      sirb_number         TEXT,
      passport_number     TEXT,
      rank                TEXT,
      photo_present       TEXT,

      -- Structured blobs — dynamic/variable fields stored as JSON
      fields_json         TEXT NOT NULL DEFAULT '[]',
      validity_json       TEXT NOT NULL DEFAULT '{}',
      compliance_json     TEXT NOT NULL DEFAULT '{}',
      medical_data_json   TEXT NOT NULL DEFAULT '{}',
      flags_json          TEXT NOT NULL DEFAULT '[]',

      -- Derived / convenience
      is_expired          INTEGER NOT NULL DEFAULT 0,
      summary             TEXT,
      raw_llm_response    TEXT,
      processing_time_ms  INTEGER,
      prompt_version      TEXT,

      status              TEXT NOT NULL DEFAULT 'COMPLETE'
                              CHECK(status IN ('COMPLETE','FAILED','PROCESSING')),
      error_code          TEXT,

      created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE INDEX IF NOT EXISTS idx_extractions_session
      ON extractions(session_id);
    CREATE INDEX IF NOT EXISTS idx_extractions_hash_session
      ON extractions(file_hash, session_id);
    CREATE INDEX IF NOT EXISTS idx_extractions_document_type
      ON extractions(document_type);
    CREATE INDEX IF NOT EXISTS idx_extractions_expiry
      ON extractions(session_id, is_expired);

    CREATE TABLE IF NOT EXISTS jobs (
      id              TEXT PRIMARY KEY,
      session_id      TEXT REFERENCES sessions(id),
      extraction_id   TEXT REFERENCES extractions(id),

      status          TEXT NOT NULL DEFAULT 'QUEUED'
                          CHECK(status IN ('QUEUED','PROCESSING','COMPLETE','FAILED')),
      error_code      TEXT,
      error_message   TEXT,
      queue_position  INTEGER,

      -- Payload for async worker
      file_path       TEXT,
      file_name       TEXT,
      file_mime_type  TEXT,
      file_hash       TEXT,
      webhook_url     TEXT,

      queued_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      started_at      TEXT,
      completed_at    TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_jobs_status
      ON jobs(status, queued_at);
    CREATE INDEX IF NOT EXISTS idx_jobs_session
      ON jobs(session_id);

    CREATE TABLE IF NOT EXISTS validations (
      id          TEXT PRIMARY KEY,
      session_id  TEXT NOT NULL REFERENCES sessions(id),
      result_json TEXT NOT NULL,
      created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );

    CREATE INDEX IF NOT EXISTS idx_validations_session
      ON validations(session_id, created_at);
  `);
}

export { db };
