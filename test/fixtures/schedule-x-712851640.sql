-- The schedule_x_ tables as commit 712851640 created them.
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
    counts_as_work INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS schedule_x_idx_plans_user ON schedule_x_plans(user_id);

  CREATE TABLE IF NOT EXISTS schedule_x_plan_blocks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    plan_id INTEGER NOT NULL REFERENCES schedule_x_plans(id) ON DELETE CASCADE,
    date_from TEXT NOT NULL,
    date_to TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS schedule_x_idx_blocks_plan ON schedule_x_plan_blocks(plan_id);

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
  CREATE INDEX IF NOT EXISTS schedule_x_idx_items_plan ON schedule_x_plan_items(plan_id);
  CREATE INDEX IF NOT EXISTS schedule_x_idx_items_subject ON schedule_x_plan_items(subject_id);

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
    UNIQUE (item_id, date_key)
  );
  CREATE INDEX IF NOT EXISTS schedule_x_idx_changes_subject ON schedule_x_day_changes(subject_id);

  CREATE TABLE IF NOT EXISTS schedule_x_entry_times (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    override_id INTEGER UNIQUE REFERENCES schedule_overrides(id) ON DELETE CASCADE,
    extra_id INTEGER UNIQUE REFERENCES schedule_extra_shifts(id) ON DELETE CASCADE,
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL,
    CHECK ((override_id IS NULL) <> (extra_id IS NULL))
  );

  -- Own times belong to the shift they were set for: another type on the same
  -- row (override upsert, month editor, extra edit) drops them.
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
