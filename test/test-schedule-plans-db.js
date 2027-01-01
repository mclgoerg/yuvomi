/**
 * Test: the tables of migration 336 on a database file - fresh, an installation
 * at migration 335 with data, and an older backup restored over a newer one.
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
const TABLES = ['schedule_day_changes', 'schedule_entry_times', 'schedule_plan_blocks', 'schedule_plan_items', 'schedule_plan_periods', 'schedule_plans', 'schedule_subjects'];
const TRIGGERS = ['trg_schedule_entry_times_extra_retyped', 'trg_schedule_entry_times_override_retyped'];
const present = (/** @type {string} */ type, /** @type {string[]} */ names) => dbmod.get()
  .prepare('SELECT name FROM sqlite_master WHERE type = ? AND name IN (SELECT value FROM json_each(?)) ORDER BY name')
  .all(type, JSON.stringify(names)).map((/** @type {any} */ row) => row.name);

const add = (/** @type {string} */ sql) => Number(dbmod.get().prepare(sql).run().lastInsertRowid);
const count = (/** @type {string} */ table) => dbmod.get().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;

// What an installation at migration 335 looks like: none of the tables, triggers or the booking.
function backToBefore336() {
  const db = dbmod.get();
  for (const trigger of TRIGGERS) db.exec(`DROP TRIGGER ${trigger}`);
  for (const table of ['schedule_entry_times', 'schedule_day_changes', 'schedule_plan_items', 'schedule_plan_periods', 'schedule_plan_blocks', 'schedule_plans', 'schedule_subjects']) db.exec(`DROP TABLE ${table}`);
  db.prepare('DELETE FROM schema_migrations WHERE version >= 336').run();
}

const shiftData = () => ['users', 'schedule_shift_types', 'schedule_overrides', 'schedule_extra_shifts']
  .map((table) => dbmod.get().prepare(`SELECT * FROM ${table} ORDER BY id`).all());

test.after(async () => { await dbmod.closeForShutdown(Date.now() + 1000); rmSync(dir, { recursive: true, force: true }); });

test('a fresh database has the tables and triggers', () => {
  dbmod.get();
  assert.deepEqual(present('table', TABLES), TABLES);
  assert.deepEqual(present('trigger', TRIGGERS), TRIGGERS);
});

test('an installation at migration 335 gets them at its next start and keeps its shifts', async () => {
  backToBefore336();
  const kim = add("INSERT INTO users (username, display_name, password_hash) VALUES ('kim', 'Kim', 'x')");
  add("INSERT INTO schedule_shift_types (id, name, short_code, color) VALUES (1, 'E', 'E', '#111111'), (2, 'L', 'L', '#222222')");
  add(`INSERT INTO schedule_overrides (id, user_id, date_key, shift_type_id) VALUES (1, ${kim}, '2027-01-05', 1)`);
  add(`INSERT INTO schedule_extra_shifts (id, user_id, date_key, shift_type_id) VALUES (1, ${kim}, '2027-01-05', 1)`);
  const before = shiftData();
  assert.deepEqual(present('table', TABLES), []);

  await dbmod.closeForShutdown(Date.now() + 1000);
  dbmod.init();
  assert.deepEqual(present('table', TABLES), TABLES);
  assert.deepEqual(present('trigger', TRIGGERS), TRIGGERS);
  assert.deepEqual(shiftData(), before);
  assert.deepEqual(dbmod.get().prepare('PRAGMA foreign_key_check').all(), []);
});

test('another shift type on a row drops its own times, the same one keeps them', () => {
  const db = dbmod.get();
  add("INSERT INTO schedule_entry_times (override_id, start_time, end_time) VALUES (1, '07:00', '10:00')");
  add("INSERT INTO schedule_entry_times (extra_id, start_time, end_time) VALUES (1, '10:00', '14:00')");
  db.exec('UPDATE schedule_overrides SET shift_type_id = 1 WHERE id = 1');
  db.exec('UPDATE schedule_extra_shifts SET shift_type_id = 1 WHERE id = 1');
  assert.equal(count('schedule_entry_times'), 2);
  db.exec('UPDATE schedule_overrides SET shift_type_id = 2 WHERE id = 1');
  assert.equal(count('schedule_entry_times'), 1);
  db.exec('UPDATE schedule_extra_shifts SET shift_type_id = 2 WHERE id = 1');
  assert.equal(count('schedule_entry_times'), 0);
});

test('deleting the account takes its plans and subjects along', () => {
  const db = dbmod.get();
  const lee = add("INSERT INTO users (username, display_name, password_hash) VALUES ('lee', 'Lee', 'x')");
  const subject = add(`INSERT INTO schedule_subjects (user_id, name) VALUES (${lee}, 'Maths')`);
  const plan = add(`INSERT INTO schedule_plans (user_id, name, category, anchor_date) VALUES (${lee}, 'School', 'school', '2027-01-04')`);
  add(`INSERT INTO schedule_plan_blocks (plan_id, date_from, date_to) VALUES (${plan}, '2027-01-04', '2027-01-08')`);
  add(`INSERT INTO schedule_plan_periods (plan_id, number, start_time, end_time) VALUES (${plan}, 1, '08:00', '09:00')`);
  const item = add(`INSERT INTO schedule_plan_items (plan_id, weekday, period, subject_id) VALUES (${plan}, 1, 1, ${subject})`);
  add(`INSERT INTO schedule_day_changes (item_id, date_key, cancelled) VALUES (${item}, '2027-01-11', 1)`);

  db.prepare('DELETE FROM users WHERE id = ?').run(lee);
  for (const table of TABLES) assert.equal(count(table), 0, table);
});

test('a backup from before the migration restores over a database with plans and is migrated', async () => {
  const kim = dbmod.get().prepare("SELECT id FROM users WHERE username = 'kim'").get().id;
  backToBefore336();
  const backup = path.join(dir, 'older.db');
  await dbmod.backupToFile(backup);
  // The running installation is newer again, with a plan the backup does not know.
  await dbmod.closeForShutdown(Date.now() + 1000);
  dbmod.init();
  add(`INSERT INTO schedule_plans (user_id, name, category, anchor_date) VALUES (${kim}, 'Later', 'work', '2027-01-04')`);

  await dbmod.restoreFromFile(backup);
  assert.deepEqual(present('table', TABLES), TABLES);
  assert.deepEqual(present('trigger', TRIGGERS), TRIGGERS);
  assert.equal(dbmod.currentVersion() >= 336, true);
  assert.equal(count('schedule_overrides'), 1);
  assert.equal(count('schedule_plans'), 0);
});
