/**
 * Module: the schedule's own tables for plans, subjects, day changes and own times
 * Purpose: created at every start after migrate() instead of by a numbered
 *          migration. The fork and upstream number their migrations from the same
 *          sequence, so a number taken here would collide with the next upstream
 *          one. The prefix `schedule_x_` keeps a later upstream table from
 *          clashing; a build that does not know these tables ignores them.
 *          No column is added to an upstream table. A restored older backup gets
 *          them again, because the restore opens it through init().
 * Changing a shape: the guarded statements leave an existing table as it is.
 *          Change TABLES (what a fresh database gets) AND append a step to
 *          UPGRADES (what an existing one gets). The steps only add, and each
 *          is safe to repeat. The version reached is kept in schedule_x_schema,
 *          apart from upstream's schema_migrations.
 * Dependencies: db/tx.ts. Erasable TS syntax only.
 */
import { withTx } from './tx.ts';

type Database = {
  readonly inTransaction: boolean;
  exec(sql: string): unknown;
  prepare(sql: string): { get(...args: unknown[]): unknown; run(...args: unknown[]): unknown };
};
type Rows = {
  readonly inTransaction: boolean;
  exec(sql: string): unknown;
  prepare(sql: string): { get(...args: unknown[]): unknown; all(): unknown[]; run(...args: unknown[]): unknown };
};

const entryTimesTable = (name: string) => `
  CREATE TABLE IF NOT EXISTS ${name} (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    override_id INTEGER UNIQUE REFERENCES schedule_overrides(id) ON DELETE CASCADE,
    extra_id INTEGER UNIQUE REFERENCES schedule_extra_shifts(id) ON DELETE CASCADE,
    start_time TEXT,
    end_time TEXT,
    -- An override that keeps the day's lessons; may stand without own times.
    keep_lessons INTEGER NOT NULL DEFAULT 0,
    CHECK ((override_id IS NULL) <> (extra_id IS NULL)),
    CHECK ((start_time IS NULL) = (end_time IS NULL))
  );
`;

const TABLES = `
  CREATE TABLE IF NOT EXISTS schedule_x_schema (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    version INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS schedule_x_subjects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL COLLATE NOCASE,
    short_name TEXT,
    room TEXT,
    teacher TEXT,
    color TEXT,
    UNIQUE (user_id, name)
  );

  CREATE TABLE IF NOT EXISTS schedule_x_plans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    series_id INTEGER,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'timetable' CHECK (kind IN ('timetable', 'times')),
    weeks INTEGER NOT NULL DEFAULT 1 CHECK (weeks BETWEEN 1 AND 8),
    anchor_date TEXT NOT NULL,
    valid_from TEXT,
    valid_until TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    only_without_others INTEGER NOT NULL DEFAULT 0,
    pause_school_holidays INTEGER NOT NULL DEFAULT 0,
    pause_public_holidays INTEGER NOT NULL DEFAULT 0,
    counts_as_work INTEGER NOT NULL DEFAULT 0,
    -- Raised by every write of the plan; a save from an older copy is refused.
    revision INTEGER NOT NULL DEFAULT 1,
    -- The rotation this plan was converted from, so it is not converted twice.
    source_pattern_id INTEGER REFERENCES schedule_patterns(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS schedule_x_plan_blocks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    plan_id INTEGER NOT NULL REFERENCES schedule_x_plans(id) ON DELETE CASCADE,
    date_from TEXT NOT NULL,
    date_to TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS schedule_x_plan_periods (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    plan_id INTEGER NOT NULL REFERENCES schedule_x_plans(id) ON DELETE CASCADE,
    number INTEGER NOT NULL,
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL,
    UNIQUE (plan_id, number)
  );

  CREATE TABLE IF NOT EXISTS schedule_x_plan_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    plan_id INTEGER NOT NULL REFERENCES schedule_x_plans(id) ON DELETE CASCADE,
    week_index INTEGER,
    weekday INTEGER,
    date TEXT,
    period INTEGER,
    start_time TEXT,
    end_time TEXT,
    subject_id INTEGER REFERENCES schedule_x_subjects(id) ON DELETE SET NULL,
    title TEXT,
    label TEXT,
    room TEXT,
    teacher TEXT,
    color TEXT
  );

  CREATE TABLE IF NOT EXISTS schedule_x_day_changes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id INTEGER NOT NULL REFERENCES schedule_x_plan_items(id) ON DELETE CASCADE,
    date_key TEXT NOT NULL,
    cancelled INTEGER NOT NULL DEFAULT 0,
    subject_id INTEGER REFERENCES schedule_x_subjects(id) ON DELETE SET NULL,
    title TEXT,
    room TEXT,
    teacher TEXT,
    start_time TEXT,
    end_time TEXT,
    note TEXT,
    -- What the lesson showed before its substitute subject was deleted, where
    -- a title and a room cannot say it. A new write of the change drops both.
    kept_color TEXT,
    kept_no_room INTEGER NOT NULL DEFAULT 0,
    UNIQUE (item_id, date_key)
  );
${entryTimesTable('schedule_x_entry_times')}`;

// After the upgrade steps: an index may name a column a step adds.
const INDEXES_AND_TRIGGERS = `
  CREATE INDEX IF NOT EXISTS schedule_x_idx_plans_user ON schedule_x_plans(user_id);
  CREATE INDEX IF NOT EXISTS schedule_x_idx_blocks_plan ON schedule_x_plan_blocks(plan_id);
  CREATE INDEX IF NOT EXISTS schedule_x_idx_items_plan ON schedule_x_plan_items(plan_id);
  CREATE INDEX IF NOT EXISTS schedule_x_idx_items_subject ON schedule_x_plan_items(subject_id);
  CREATE INDEX IF NOT EXISTS schedule_x_idx_changes_subject ON schedule_x_day_changes(subject_id);

  -- Own times and keep_lessons belong to the shift they were set for: another
  -- type on the same row (override upsert, month editor, extra edit) drops them.
  CREATE TRIGGER IF NOT EXISTS schedule_x_trg_override_retyped
    AFTER UPDATE OF shift_type_id ON schedule_overrides
    WHEN OLD.shift_type_id IS NOT NEW.shift_type_id
  BEGIN
    DELETE FROM schedule_x_entry_times WHERE override_id = OLD.id;
  END;
  CREATE TRIGGER IF NOT EXISTS schedule_x_trg_extra_retyped
    AFTER UPDATE OF shift_type_id ON schedule_extra_shifts
    WHEN OLD.shift_type_id IS NOT NEW.shift_type_id
  BEGIN
    DELETE FROM schedule_x_entry_times WHERE extra_id = OLD.id;
  END;
`;

/**
 * A migration that rebuilds schedule_overrides or schedule_extra_shifts with
 * foreign keys on deletes, by cascade, every own time of that table. So they are
 * read before migrate() and put back for the rows that are still there after.
 * @returns the step that puts them back, to run after ensureScheduleTables()
 */
export function holdEntryTimes(database: Rows): () => void {
  if (!hasScheduleTables(database)) return () => {};
  const held = database.prepare('SELECT * FROM schedule_x_entry_times').all() as Record<string, unknown>[];
  return () => {
    const restore = database.prepare(`INSERT OR IGNORE INTO schedule_x_entry_times (id, override_id, extra_id, start_time, end_time, keep_lessons)
      SELECT @id, @override_id, @extra_id, @start_time, @end_time, @keep_lessons
      WHERE EXISTS (SELECT 1 FROM schedule_overrides WHERE id = @override_id)
         OR EXISTS (SELECT 1 FROM schedule_extra_shifts WHERE id = @extra_id)`);
    // Rows held before an upgrade lack the columns it added.
    withTx(database, () => { for (const row of held) restore.run({ keep_lessons: 0, ...row }); });
  };
}

const hasColumn = (database: Database, table: string, column: string): boolean =>
  database.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?').get(table, column) !== undefined;

function addColumn(database: Database, table: string, column: string, definition: string): void {
  if (!hasColumn(database, table, column)) database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

/** Ordered by version. Version 1 is the first shape, the one without a schedule_x_schema row. */
const UPGRADES: { version: number; run(database: Database): void }[] = [
  {
    version: 2,
    run(database) {
      addColumn(database, 'schedule_x_plans', 'revision', 'INTEGER NOT NULL DEFAULT 1');
      addColumn(database, 'schedule_x_plans', 'source_pattern_id', 'INTEGER REFERENCES schedule_patterns(id) ON DELETE SET NULL');
      addColumn(database, 'schedule_x_day_changes', 'kept_color', 'TEXT');
      addColumn(database, 'schedule_x_day_changes', 'kept_no_room', 'INTEGER NOT NULL DEFAULT 0');
      if (hasColumn(database, 'schedule_x_entry_times', 'keep_lessons')) return;
      // Own times become optional beside keep_lessons, which SQLite cannot alter
      // in place. The triggers name the table, so they go first and come back
      // with INDEXES_AND_TRIGGERS.
      database.exec(`
        DROP TRIGGER IF EXISTS schedule_x_trg_override_retyped;
        DROP TRIGGER IF EXISTS schedule_x_trg_extra_retyped;
        ${entryTimesTable('schedule_x_entry_times_new')}
        INSERT INTO schedule_x_entry_times_new (id, override_id, extra_id, start_time, end_time)
          SELECT id, override_id, extra_id, start_time, end_time FROM schedule_x_entry_times;
        DROP TABLE schedule_x_entry_times;
        ALTER TABLE schedule_x_entry_times_new RENAME TO schedule_x_entry_times;
      `);
    },
  },
];

export function ensureScheduleTables(database: Database): void {
  withTx(database, () => {
    database.exec(TABLES);
    const stored = (database.prepare('SELECT version FROM schedule_x_schema WHERE id = 1').get() as { version: number } | undefined)?.version ?? 1;
    for (const step of UPGRADES) {
      if (step.version > stored) step.run(database);
    }
    database.exec(INDEXES_AND_TRIGGERS);
    // Never lowered: an older build leaves a newer database's version alone.
    database.prepare('INSERT INTO schedule_x_schema (id, version) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET version = MAX(version, excluded.version)')
      .run(UPGRADES[UPGRADES.length - 1].version);
  });
}

/** False for a schema built from the migrations alone (tools, hand-built test databases). */
export function hasScheduleTables(database: Pick<Database, 'prepare'>): boolean {
  return database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schedule_x_entry_times'").get() !== undefined;
}
