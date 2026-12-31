/**
 * Test: the schedule_x_ tables on a database file - fresh, one that never had
 * them, and an older backup restored over a database that does.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'yuvomi-schedule-plans-db-'));
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = path.join(dir, 'household.db');

const dbmod = await import('../server/db.js');
const { ensureScheduleTables, holdEntryTimes } = await import('../server/db/schedule-tables.ts');
const TABLES = ['schedule_x_day_changes', 'schedule_x_entry_times', 'schedule_x_plan_blocks', 'schedule_x_plan_items', 'schedule_x_plan_periods', 'schedule_x_plans', 'schedule_x_schema', 'schedule_x_subjects'];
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
  for (const table of ['schedule_x_entry_times', 'schedule_x_day_changes', 'schedule_x_plan_items', 'schedule_x_plan_periods', 'schedule_x_plan_blocks', 'schedule_x_plans', 'schedule_x_subjects', 'schedule_x_schema']) db.exec(`DROP TABLE ${table}`);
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

// The tables as the first build created them, with a household's data in them.
const FIRST_SHAPE = readFileSync(new URL('./fixtures/schedule-x-712851640.sql', import.meta.url), 'utf8');
const OWN_TABLES = ['schedule_x_entry_times', 'schedule_x_day_changes', 'schedule_x_plan_items', 'schedule_x_plan_periods', 'schedule_x_plan_blocks', 'schedule_x_plans', 'schedule_x_subjects', 'schedule_x_schema'];

function backToFirstShape() {
  const db = dbmod.get();
  for (const trigger of TRIGGERS) db.exec(`DROP TRIGGER IF EXISTS ${trigger}`);
  for (const table of OWN_TABLES) db.exec(`DROP TABLE IF EXISTS ${table}`);
  db.exec(FIRST_SHAPE);
  db.exec(`
    DELETE FROM schedule_extra_shifts; DELETE FROM schedule_overrides; DELETE FROM schedule_shift_types;
    INSERT INTO schedule_shift_types (id, name, short_code, color) VALUES (1, 'E', 'E', '#111111'), (2, 'L', 'L', '#222222');
    INSERT INTO schedule_overrides (id, user_id, date_key, shift_type_id) SELECT 1, id, '2027-01-05', 1 FROM users WHERE username = 'kim';
    INSERT INTO schedule_extra_shifts (id, user_id, date_key, shift_type_id) SELECT 1, id, '2027-01-05', 1 FROM users WHERE username = 'kim';
    INSERT INTO schedule_x_plans (id, series_id, user_id, name, category, anchor_date) SELECT 1, 1, id, 'School', 'school', '2027-01-04' FROM users WHERE username = 'kim';
    INSERT INTO schedule_x_plan_items (id, plan_id, weekday, title, start_time, end_time) VALUES (1, 1, 1, 'Maths', '08:00', '09:00');
    INSERT INTO schedule_x_day_changes (item_id, date_key, cancelled, note) VALUES (1, '2027-01-11', 1, 'ill');
    INSERT INTO schedule_x_entry_times (override_id, start_time, end_time) VALUES (1, '07:00', '10:00');
    INSERT INTO schedule_x_entry_times (extra_id, start_time, end_time) VALUES (1, '10:00', '14:00');
  `);
}

function assertUpgradedWithData() {
  const db = dbmod.get();
  assert.deepEqual(named('table'), TABLES);
  assert.deepEqual(named('trigger'), TRIGGERS);
  assert.deepEqual(db.prepare('SELECT name, revision, source_pattern_id FROM schedule_x_plans').all(), [{ name: 'School', revision: 1, source_pattern_id: null }]);
  assert.deepEqual(db.prepare('SELECT note, kept_color, kept_no_room FROM schedule_x_day_changes').all(), [{ note: 'ill', kept_color: null, kept_no_room: 0 }]);
  assert.deepEqual(db.prepare('SELECT override_id, extra_id, start_time, end_time, keep_lessons FROM schedule_x_entry_times ORDER BY id').all(), [
    { override_id: 1, extra_id: null, start_time: '07:00', end_time: '10:00', keep_lessons: 0 },
    { override_id: null, extra_id: 1, start_time: '10:00', end_time: '14:00', keep_lessons: 0 },
  ]);
  assert.equal(db.prepare('SELECT version FROM schedule_x_schema').get().version, 2);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
}

test('a database of the first shape starts, keeps its data and works with the new columns', async () => {
  backToFirstShape();
  await dbmod.closeForShutdown(Date.now() + 1000);
  dbmod.init();
  assertUpgradedWithData();
  const db = dbmod.get();
  // Optional times beside keep_lessons, and the recreated trigger.
  db.prepare('UPDATE schedule_x_entry_times SET start_time = NULL, end_time = NULL, keep_lessons = 1 WHERE override_id = 1').run();
  db.prepare('UPDATE schedule_overrides SET shift_type_id = 2 WHERE id = 1').run();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM schedule_x_entry_times').get().n, 1);
});

test('a backup of the first shape restores and is upgraded', async () => {
  backToFirstShape();
  const backup = path.join(dir, 'first-shape.db');
  await dbmod.backupToFile(backup);
  dbmod.get().exec('DELETE FROM schedule_x_plans');
  await dbmod.restoreFromFile(backup);
  assertUpgradedWithData();
});

// The merged build before the version table has every column and no row.
test('the steps are safe to repeat on a database that already has their columns', () => {
  const db = dbmod.get();
  db.exec('UPDATE schedule_x_entry_times SET keep_lessons = 1 WHERE override_id = 1');
  db.exec('UPDATE schedule_x_plans SET revision = 3');
  const rows = () => [db.prepare('SELECT * FROM schedule_x_plans').all(), db.prepare('SELECT * FROM schedule_x_day_changes').all(), db.prepare('SELECT * FROM schedule_x_entry_times ORDER BY id').all()];
  const before = rows();
  db.exec('DELETE FROM schedule_x_schema');
  ensureScheduleTables(db);
  ensureScheduleTables(db);
  assert.deepEqual(rows(), before);
  assert.equal(db.prepare('SELECT version FROM schedule_x_schema').get().version, 2);
  assert.deepEqual(named('trigger'), TRIGGERS);
});
