"use strict";

const { Pool } = require("pg");

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is not configured.");
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 5,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
});

pool.on("error", (error) => {
  console.error("PostgreSQL connection error:", error.message);
});

async function query(sql, params = []) {
  return pool.query(sql, params);
}

async function transaction(callback) {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const result = await callback(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function initializeDatabase() {
  await transaction(async (client) => {
    await client.query(`
      CREATE TABLE IF NOT EXISTS jobs (
        id SERIAL PRIMARY KEY,
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        skills TEXT NOT NULL,
        is_open INTEGER NOT NULL DEFAULT 1,
        location TEXT NOT NULL DEFAULT '',
        employment_type TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS email_settings (
        id INTEGER PRIMARY KEY CHECK(id = 1),
        sender TEXT NOT NULL,
        hr_inbox TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS applications (
        id SERIAL PRIMARY KEY,
        job_id INTEGER NOT NULL REFERENCES jobs(id),
        name TEXT NOT NULL,
        email TEXT NOT NULL,
        phone TEXT NOT NULL,
        resume_pdf BYTEA NOT NULL,
        submitted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP::TEXT,
        source TEXT NOT NULL DEFAULT 'form'
      );

      CREATE TABLE IF NOT EXISTS cv_screenings (
        application_id INTEGER PRIMARY KEY
          REFERENCES applications(id) ON DELETE CASCADE,
        result TEXT,
        problem TEXT
      );

      CREATE TABLE IF NOT EXISTS application_counter (
        slot INTEGER PRIMARY KEY,
        last_id INTEGER NOT NULL
      );

      INSERT INTO application_counter (slot, last_id)
      SELECT 1, COALESCE(MAX(id), 0)
      FROM applications
      ON CONFLICT (slot) DO NOTHING;

      CREATE TABLE IF NOT EXISTS hr_approvals (
        application_id INTEGER PRIMARY KEY
          REFERENCES applications(id) ON DELETE CASCADE,
        approved_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP::TEXT
      );

      CREATE TABLE IF NOT EXISTS screening_email_receipts (
        application_id INTEGER NOT NULL
          REFERENCES applications(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (
          kind IN (
            'candidate_pass',
            'hr_pass',
            'candidate_fail'
          )
        ),
        sent_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP::TEXT,
        PRIMARY KEY(application_id, kind)
      );

      CREATE TABLE IF NOT EXISTS mail_activation (
        id INTEGER PRIMARY KEY,
        after_id INTEGER NOT NULL
      );

      INSERT INTO mail_activation (id, after_id)
      VALUES (1, 0)
      ON CONFLICT (id) DO NOTHING;

      CREATE TABLE IF NOT EXISTS mail_attempts (
        application_id INTEGER NOT NULL
          REFERENCES applications(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        PRIMARY KEY(application_id, kind)
      );

      CREATE INDEX IF NOT EXISTS idx_applications_job_id
        ON applications(job_id);

      CREATE INDEX IF NOT EXISTS idx_mail_attempts_status
        ON mail_attempts(status);
    `);
  });

  console.log("PostgreSQL database initialized successfully.");
}

async function checkConnection() {
  await pool.query("SELECT 1");
  console.log("PostgreSQL connected successfully.");
}

module.exports = {
  pool,
  query,
  transaction,
  checkConnection,
  initializeDatabase
};