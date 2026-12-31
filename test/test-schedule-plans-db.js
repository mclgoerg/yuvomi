/**
 * Test: the schedule_x_ tables on a database file - fresh, one that never had
 * them, and an older backup restored over a database that does.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'yuvomi-schedule-plans-db-'));
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = path.join(dir, 'household.db');

const dbmod = await import('../server/db.js');
const { ensureScheduleTables, holdEntryTimes } = await import('../server/db/schedule-tables.ts');
const TABLES = ['schedule_x_day_changes', 'schedule_x_entry_times', 'schedule_x_plan_blocks', 'schedule_x_plan_items', 'schedule_x_plan_periods', 'schedule_x_plans', 'schedule_x_subjects'];
const TRIGGERS = ['schedule_x_trg_extra_retyped', 'schedule_x_trg_override_retyped'];
const named = (/** @type {string} */ type) => dbmod.get().prepare("SELECT name FROM sqlite_master WHERE type = ? AND name LIKE 'schedule\\_x\\_%' ESCAPE '\\' ORDER BY name").all(type).map((/** @type {any} */ row) => row.name);

test.after(async () => { await dbmod.closeForShutdown(Date.now() + 1000); rmSync(dir, { recursive: true, force: true }); });

test('a fresh database gets the tables and triggers', () => {
  dbmod.get();
  assert.deepEqual(named('table'), TABLES);
  assert.deepEqual(named('trigger'), TRIGGERS);
});

test('an older backup restored over it gets them again, without a migration of its own', async () => {
  const db = dbmod.get();
  const version = dbmod.currentVersion();
  db.prepare("INSERT INTO users (username, display_name, password_hash) VALUES ('kim', 'Kim', 'x')").run();
  // What a backup from before these tables, or from an upstream installation, looks like.
  for (const trigger of TRIGGERS) db.exec(`DROP TRIGGER ${trigger}`);
  for (const table of ['schedule_x_entry_times', 'schedule_x_day_changes', 'schedule_x_plan_items', 'schedule_x_plan_periods', 'schedule_x_plan_blocks', 'schedule_x_plans', 'schedule_x_subjects']) db.exec(`DROP TABLE ${table}`);
  const backup = path.join(dir, 'older.db');
  await dbmod.backupToFile(backup);
  assert.deepEqual(named('table'), []);

  await dbmod.restoreFromFile(backup);
  assert.deepEqual(named('table'), TABLES);
  assert.deepEqual(named('trigger'), TRIGGERS);
  assert.equal(dbmod.currentVersion(), version);
  assert.equal(dbmod.get().prepare("SELECT COUNT(*) AS n FROM users WHERE username = 'kim'").get().n, 1);
});

// What a later upstream migration may do to the two tables own times point at.
test('own times survive a rebuild of the shift tables with foreign keys on', async () => {
  const db = dbmod.get();
  const add = (/** @type {string} */ sql) => Number(db.prepare(sql).run().lastInsertRowid);
  const kim = db.prepare("SELECT id FROM users WHERE username = 'kim'").get().id;
  const shift = add("INSERT INTO schedule_shift_types (name, short_code, color) VALUES ('E', 'E', '#111111')");
  const override = add(`INSERT INTO schedule_overrides (user_id, date_key, shift_type_id) VALUES (${kim}, '2027-01-05', ${shift})`);
  const extra = add(`INSERT INTO schedule_extra_shifts (user_id, date_key, shift_type_id) VALUES (${kim}, '2027-01-05', ${shift})`);
  add(`INSERT INTO schedule_x_entry_times (override_id, start_time, end_time, keep_lessons) VALUES (${override}, '07:00', '10:00', 1)`);
  add(`INSERT INTO schedule_x_entry_times (extra_id, start_time, end_time) VALUES (${extra}, '10:00', '14:00')`);
  const times = () => dbmod.get().prepare('SELECT override_id, extra_id, start_time, keep_lessons FROM schedule_x_entry_times ORDER BY id').all();
  const before = times();

  const restore = holdEntryTimes(db);
  for (const table of ['schedule_overrides', 'schedule_extra_shifts']) {
    const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
    db.exec(sql.replace(table, `${table}_new`));
    db.exec(`INSERT INTO ${table}_new SELECT * FROM ${table}`);
    db.exec(`DROP TABLE ${table}`);
    db.exec(`ALTER TABLE ${table}_new RENAME TO ${table}`);
  }
  assert.deepEqual(times(), []);
  ensureScheduleTables(db);
  restore();
  assert.deepEqual(times(), before);
  assert.deepEqual(named('trigger'), TRIGGERS);
});

test('a start keeps own times as they are', async () => {
  const before = dbmod.get().prepare('SELECT * FROM schedule_x_entry_times ORDER BY id').all();
  await dbmod.closeForShutdown(Date.now() + 1000);
  dbmod.init();
  assert.deepEqual(dbmod.get().prepare('SELECT * FROM schedule_x_entry_times ORDER BY id').all(), before);
});
