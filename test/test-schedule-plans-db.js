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
