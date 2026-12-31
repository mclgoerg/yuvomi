/**
 * Test: schedule plans, subjects, day changes, own times and the conversion of a
 * rotation, through the routes and every server-side reader. Module rights
 * (read-only, no access) are held over the real server in
 * test-schedule-plans-gate.js.
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error express 5 ships no type declarations (TS7016)
import express from 'express';

const NOW = new Date('2027-01-04T05:00:00Z');
mock.timers.enable({ apis: ['Date'], now: NOW });

const dbmod = await import('../server/db.js');
const { default: scheduleRouter } = await import('../server/routes/schedule.js');
const { default: extrasRouter } = await import('../server/routes/schedule-extras.js');
const { default: plansRouter } = await import('../server/routes/schedule-plans.ts');
const { buildScheduleFeed } = await import('../server/services/schedule-ics.js');
const { syncScheduleRemindersForUser } = await import('../server/services/schedule-reminders.js');
const { scheduleOverviewSlice } = await import('../server/services/schedule-slices.ts');
const { removeUser } = await import('../server/services/user-removal.js');
const { defaultEmptyBody } = await import('../server/middleware/empty-body.js');
const { createErrorHandler } = await import('../server/middleware/error-handler.js');
// removeUser() ends the sessions; the table is created by the sign-in module.
await import('../server/auth.js');
const db = dbmod.get();

const run = (/** @type {any} */ sql, /** @type {any[]} */ ...args) => Number(db.prepare(sql).run(...args).lastInsertRowid);
const count = (/** @type {any} */ table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
const setting = (/** @type {any} */ key, /** @type {any} */ value) => run('INSERT INTO sync_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
setting('household_timezone', 'UTC');
setting('disabled_modules', '[]');

const user = (/** @type {any} */ name, role = 'member') => run("INSERT INTO users (username, display_name, password_hash, role, family_role) VALUES (?, ?, 'x', ?, 'parent')", name, name, role);
const admin = user('admin', 'admin');
const sam = user('sam');
const mia = user('mia');

let actor = admin;
const app = express();
app.use(express.json());
app.use(defaultEmptyBody);
app.use((/** @type {any} */ req, /** @type {any} */ _res, /** @type {any} */ next) => { req.authUserId = actor; req.authRole = actor === admin ? 'admin' : 'member'; req.sessionModuleAccess = actor === admin ? null : {}; req.authScopes = null; next(); });
app.use('/api/v1/schedule/extras', extrasRouter);
app.use('/api/v1/schedule', plansRouter);
app.use('/api/v1/schedule', scheduleRouter);
app.use(createErrorHandler({ warn: () => {}, error: () => {} }));
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.on('listening', resolve));
server.unref();

async function call(/** @type {any} */ method, /** @type {any} */ path, /** @type {any} */ body = undefined) {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/schedule${path}`, {
    method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: res.status === 204 ? null : await res.json() };
}
async function ok(/** @type {any} */ method, /** @type {any} */ path, /** @type {any} */ body = undefined) {
  const res = await call(method, path, body);
  assert.ok(res.status < 300, `${method} ${path} -> ${res.status} ${JSON.stringify(res.body)}`);
  return res.body?.data;
}
async function refused(/** @type {any} */ method, /** @type {any} */ path, /** @type {any} */ body, /** @type {any} */ status, /** @type {any} */ reason = undefined) {
  const res = await call(method, path, body);
  assert.equal(res.status, status, `${method} ${path} -> ${JSON.stringify(res.body)}`);
  if (reason) assert.equal(res.body.reason, reason, JSON.stringify(res.body));
}

beforeEach(() => {
  actor = admin;
  for (const table of ['schedule_x_day_changes', 'schedule_x_plans', 'schedule_x_subjects', 'schedule_extra_shifts', 'schedule_overrides',
    'schedule_patterns', 'schedule_reminder_entries', 'reminders', 'schedule_custom_field_values', 'schedule_shift_types', 'schedule_custom_fields', 'holiday_cache']) {
    db.exec(`DELETE FROM ${table}`);
  }
  db.exec("DELETE FROM sync_config WHERE key LIKE 'holiday_%'");
  db.exec('UPDATE users SET schedule_reminder_offset_minutes = NULL');
});

const entries = async (/** @type {any} */ from, to = from, userId = sam) => (await ok('GET', `/entries?from=${from}&to=${to}&user_id=${userId}`)).entries;
const titles = (/** @type {any} */ list) => list.map((/** @type {any} */ entry) => `${entry.date_key} ${entry.shift_type?.name ?? '-'}`);

const item = (/** @type {any} */ weekday, /** @type {any} */ title, extra = {}) => ({ weekday, title, start_time: '08:00', end_time: '09:00', ...extra });
const plan = (/** @type {any} */ body) => ok('POST', '/plans', { user_id: sam, name: 'School', category: 'school', anchor_date: '2027-01-04', ...body });
const type = (/** @type {any} */ name, /** @type {string | null} */ start = '06:00', /** @type {string | null} */ end = '14:00') => run('INSERT INTO schedule_shift_types (name, short_code, start_time, end_time, color) VALUES (?, ?, ?, ?, ?)', name, name[0], start, end, '#111111');
const rotation = (/** @type {any} */ userId, /** @type {any} */ typeId, { length = 7, positions = [0], anchor = '2027-01-04' } = {}) => {
  const id = run('INSERT INTO schedule_patterns (user_id, name, anchor_date, cycle_length) VALUES (?, ?, ?, ?)', userId, 'Rotation', anchor, length);
  for (const position of positions) run('INSERT INTO schedule_pattern_days (pattern_id, position, shift_type_id) VALUES (?, ?, ?)', id, position, typeId);
  return id;
};

async function school() {
  const maths = await ok('POST', '/subjects', { user_id: sam, name: 'Maths', short_name: 'Ma', room: 'B12', teacher: 'Weber', color: '#2563EB' });
  const art = await ok('POST', '/subjects', { user_id: sam, name: 'Art', short_name: 'Ar', room: 'A1', teacher: 'Klee', color: '#B45309' });
  const created = await plan({
    periods: [{ number: 1, start_time: '08:00', end_time: '08:45' }, { number: 2, start_time: '08:50', end_time: '09:35' }],
    items: [{ weekday: 1, period: 1, subject_id: maths.id }, { weekday: 1, period: 2, subject_id: art.id }],
  });
  return { maths, art, plan: created, first: created.items[0], second: created.items[1] };
}

test('a lesson carries the plan, the effective values and a shift-type shape', async () => {
  const { plan: created, first, maths } = await school();
  const [lesson] = await entries('2027-01-11');
  assert.deepEqual(lesson, {
    user_id: sam, date_key: '2027-01-11', source: 'plan', plan_id: created.id, plan_item_id: first.id, shift_type_id: null, note: null,
    is_free: false, counts_as_work: false, cancelled: false, change: null,
    plan: { name: 'School', category: 'school', kind: 'timetable' },
    lesson: { subject_id: maths.id, title: 'Maths', label: null, room: 'B12', teacher: 'Weber', period: 1, week_index: null },
    shift_type: { id: null, name: 'Maths', short_code: 'Ma', start_time: '08:00', end_time: '08:45', color: '#2563EB', icon: null, created_by: null, created_at: null, updated_at: null, fields: [] },
    crosses_midnight: false, field_values: {},
  });
});

test('two plans of one person run side by side, and only for that person', async () => {
  await plan({ items: [item(1, 'Lecture')] });
  await plan({ name: 'Job', category: 'work', kind: 'times', items: [item(1, 'Office', { start_time: '14:00', end_time: '18:00' })] });
  const list = await entries('2027-01-11');
  assert.deepEqual(titles(list), ['2027-01-11 Lecture', '2027-01-11 Office']);
  assert.deepEqual(list.map((/** @type {any} */ entry) => entry.counts_as_work), [false, true]);
  assert.deepEqual(await entries('2027-01-11', '2027-01-11', mia), []);
});

test('blocks keep a plan inside its date ranges, validity around them', async () => {
  await plan({ valid_from: '2027-01-11', valid_until: '2027-03-01', blocks: [{ from: '2027-01-04', to: '2027-01-17' }, { from: '2027-02-08', to: '2027-02-14' }], items: [item(1, 'Block')] });
  assert.deepEqual(titles(await entries('2027-01-01', '2027-03-31')), ['2027-01-11 Block', '2027-02-08 Block']);
});

test('a three-week rotation keeps counting over the year change', async () => {
  await plan({ weeks: 3, anchor_date: '2026-12-23', items: ['A', 'B', 'C'].map((name, week) => item(1, name, { week_index: week })) });
  assert.deepEqual(titles(await entries('2026-12-21', '2027-01-18')),
    ['2026-12-21 A', '2026-12-28 B', '2027-01-04 C', '2027-01-11 A', '2027-01-18 B']);
  assert.deepEqual(titles(await entries('2026-12-14')), ['2026-12-14 C'], 'before the anchor too');
});

test('a single date item happens once', async () => {
  await plan({ items: [{ date: '2027-01-15', title: 'Exam', start_time: '10:00', end_time: '12:00' }] });
  assert.deepEqual(titles(await entries('2027-01-01', '2027-02-01')), ['2027-01-15 Exam']);
});

test('school and public holidays pause the plans that ask for it, in the own region while switched on', async () => {
  setting('holiday_country', 'DE');
  setting('holiday_extra_regions', JSON.stringify([{ country: 'AT' }]));
  setting('holiday_show_public', '1');
  setting('holiday_show_school', '1');
  run("INSERT INTO holiday_cache (type, country, start_date, end_date, name, year) VALUES ('public', 'DE', '2027-01-11', '2027-01-11', 'Feast', 2027)");
  run("INSERT INTO holiday_cache (type, country, subdivision, start_date, end_date, name, year) VALUES ('school', 'DE', '', '2027-01-18', '2027-01-22', 'Break', 2027)");
  run("INSERT INTO holiday_cache (type, country, start_date, end_date, name, year) VALUES ('public', 'AT', '2027-01-25', '2027-01-25', 'Abroad', 2027)");
  await plan({ pause_public_holidays: true, pause_school_holidays: true, items: [item(1, 'Both')] });
  await plan({ name: 'P', pause_public_holidays: true, items: [item(1, 'Public')] });
  await plan({ name: 'Club', category: 'club', items: [item(1, 'Club')] });
  const range = async () => titles(await entries('2027-01-11', '2027-01-25')).map((/** @type {any} */ line) => line.slice(8));
  assert.deepEqual(await range(), ['11 Club', '18 Public', '18 Club', '25 Both', '25 Public', '25 Club']);
  setting('holiday_show_school', '0');
  assert.ok((await range()).includes('18 Both'), 'a layer that is off pauses nothing');
});

test('a fill-in plan applies only where no rotation shift and no other plan is', async () => {
  const early = type('Early');
  rotation(sam, early);
  await plan({ items: [item(2, 'Seminar')] });
  await plan({ name: 'Cafe', category: 'work', only_without_others: true, items: [1, 2, 3].map((weekday) => item(weekday, 'Cafe')) });
  await plan({ name: 'Club', category: 'club', only_without_others: true, items: [item(3, 'Club')] });
  const list = await entries('2027-01-11', '2027-01-13');
  assert.deepEqual(titles(list), ['2027-01-11 Early', '2027-01-12 Seminar', '2027-01-13 Cafe', '2027-01-13 Club']);
  const [seminar] = (await ok('GET', `/plans?user_id=${sam}`)).find((/** @type {any} */ row) => row.name === 'School').items;
  await ok('PUT', '/day-changes', { changes: [{ item_id: seminar.id, date_key: '2027-01-12', cancelled: true }] });
  assert.deepEqual(titles(await entries('2027-01-12')), ['2027-01-12 Seminar'], 'a cancelled lesson still counts');
});

test('a free rotation day does not hide lessons, an override replaces them', async () => {
  rotation(sam, type('Early'), { positions: [0] });
  await plan({ items: [item(2, 'Lesson')] });
  let list = await entries('2027-01-12', '2027-01-13');
  assert.deepEqual(list.map((/** @type {any} */ entry) => [entry.date_key, entry.source, entry.is_free]), [['2027-01-12', 'plan', false], ['2027-01-13', 'pattern', true]]);
  await ok('PUT', '/overrides/2027-01-12', { user_id: sam, shift_type_id: null, note: null, field_values: {} });
  list = await entries('2027-01-12');
  assert.deepEqual(list.map((/** @type {any} */ entry) => [entry.source, entry.is_free]), [['override', true]]);
});

test('cancel, substitute, other room, other time and note, and undo from the answer', async () => {
  const { first, second, art } = await school();
  const day = '2027-01-11';
  const written = await ok('PUT', '/day-changes', { changes: [
    { item_id: first.id, date_key: day, cancelled: true, room: 'ignored', note: 'Teacher ill' },
    { item_id: second.id, date_key: day, start_time: '10:00', end_time: '10:45', room: 'Hall' },
  ] });
  assert.equal(written.written, 2);
  assert.deepEqual(written.previous.map((/** @type {any} */ row) => row.change), [null, null]);
  let [cancelled, moved] = await entries(day);
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.note, 'Teacher ill');
  assert.equal(cancelled.lesson.room, 'B12');
  assert.equal(cancelled.change.room, null);
  assert.deepEqual([moved.shift_type.start_time, moved.lesson.room, moved.original.start_time, moved.original.room], ['10:00', 'Hall', '08:50', 'A1']);

  const again = await ok('PUT', '/day-changes', { changes: [{ item_id: first.id, date_key: day, subject_id: art.id }] });
  [cancelled] = await entries(day);
  assert.deepEqual([cancelled.lesson.title, cancelled.shift_type.short_code, cancelled.lesson.teacher, cancelled.lesson.room, cancelled.original.name], ['Art', 'Ar', 'Klee', 'A1', 'Maths']);
  assert.equal(cancelled.cancelled, false);

  // undo
  await ok('PUT', '/day-changes', { changes: again.previous.map((/** @type {any} */ { item_id, date_key, change }) => ({ item_id, date_key, ...change })) });
  assert.equal((await entries(day))[0].cancelled, true);

  await ok('PUT', '/day-changes', { changes: [{ item_id: first.id, date_key: day, title: 'Study hall' }, { item_id: second.id, date_key: day, note: 'Bring paint' }] });
  [cancelled, moved] = await entries(day);
  assert.deepEqual([cancelled.lesson.title, cancelled.lesson.subject_id, cancelled.lesson.teacher, cancelled.lesson.room], ['Study hall', null, null, 'B12']);
  assert.deepEqual([moved.note, moved.lesson.room, moved.shift_type.start_time], ['Bring paint', 'A1', '08:50']);

  const cleared = await ok('PUT', '/day-changes', { clear: [{ item_id: first.id, date_key: day }, { item_id: second.id, date_key: day }] });
  assert.equal(cleared.cleared, 2);
  assert.ok((await entries(day)).every((/** @type {any} */ entry) => entry.change === null));
});

test('a day change is refused when it names nothing, a date twice or a day without the lesson, and then writes nothing', async () => {
  const { first, second } = await school();
  const change = (/** @type {any} */ extra = {}) => ({ item_id: first.id, date_key: '2027-01-11', cancelled: true, ...extra });
  await refused('PUT', '/day-changes', { changes: [change({ cancelled: false })] }, 400, 'schedule_change_empty');
  await refused('PUT', '/day-changes', { changes: [change()], clear: [{ item_id: first.id, date_key: '2027-01-11' }] }, 400, 'schedule_change_duplicate');
  await refused('PUT', '/day-changes', { changes: [change(), { item_id: second.id, date_key: '2027-01-12', cancelled: true }] }, 400, 'schedule_change_no_occurrence');
  await refused('PUT', '/day-changes', { changes: [change({ item_id: 9999 })] }, 404, 'schedule_plan_item_not_found');
  await refused('PUT', '/day-changes', { changes: [change({ cancelled: false, start_time: '10:00' })] }, 400);
  assert.equal(count('schedule_x_day_changes'), 0);
});

test('saving a plan keeps item ids and day changes, and drops what no longer fits', async () => {
  const { plan: created, first, second } = await school();
  await ok('PUT', '/day-changes', { changes: [
    { item_id: first.id, date_key: '2027-01-11', cancelled: true },
    { item_id: second.id, date_key: '2027-01-11', cancelled: true },
  ] });
  const saved = await call('PUT', `/plans/${created.id}`, { items: [first, { ...second, weekday: 2 }, item(3, 'New')] });
  assert.equal(saved.body.ended_plan, null);
  assert.deepEqual(saved.body.data.items.slice(0, 2).map((/** @type {any} */ row) => row.id), [first.id, second.id]);
  assert.equal(count('schedule_x_day_changes'), 1, 'the change of the moved item is gone');
  await ok('PUT', `/plans/${created.id}`, { items: [{ ...second, weekday: 2 }] });
  assert.equal(count('schedule_x_day_changes'), 0, 'a deleted item takes its changes along');
});

test('a plan write is refused when the parts do not fit together', async () => {
  const { plan: created } = await school();
  const other = await ok('POST', '/subjects', { user_id: mia, name: 'Maths' });
  const put = (/** @type {any} */ body, /** @type {any} */ reason) => refused('PUT', `/plans/${created.id}`, body, 400, reason);
  await put({ items: [{ weekday: 1, title: 'x' }] }, 'schedule_plan_invalid_item');
  await put({ items: [{ weekday: 1, date: '2027-01-11', title: 'x', period: 1 }] }, 'schedule_plan_invalid_item');
  await put({ items: [{ weekday: 1, period: 1 }] }, 'schedule_plan_invalid_item');
  await put({ items: [{ weekday: 1, period: 1, title: 'x', week_index: 1 }] }, 'schedule_plan_invalid_item');
  await put({ items: [{ weekday: 1, period: 9, title: 'x' }] }, 'schedule_plan_period_missing');
  await put({ periods: [] }, 'schedule_plan_period_missing');
  await put({ items: [{ weekday: 1, period: 1, subject_id: other.id }] }, 'schedule_subject_not_found');
  await put({ items: [{ id: 9999, weekday: 1, period: 1, title: 'x' }] }, 'schedule_plan_item_not_found');
  await put({ valid_from: '2027-02-01', valid_until: '2027-01-01' }, 'range_reversed');
  await put({ effective_from: '2027-02-02' }, 'schedule_effective_from_not_monday');
  assert.equal((await ok('GET', `/plans/${created.id}`)).items.length, 2);
});

test('effective from splits the plan and later day changes move along', async () => {
  const { plan: created, first, second } = await school();
  await ok('PUT', `/plans/${created.id}`, { valid_until: '2027-06-30' });
  await ok('PUT', '/day-changes', { changes: [
    { item_id: first.id, date_key: '2027-01-11', cancelled: true },
    { item_id: first.id, date_key: '2027-02-08', cancelled: true },
    { item_id: second.id, date_key: '2027-02-08', cancelled: true },
  ] });
  const res = await call('PUT', `/plans/${created.id}`, { effective_from: '2027-02-01', items: [{ ...first, period: 2 }] });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const { data, ended_plan: ended } = res.body;
  assert.notEqual(data.id, created.id);
  assert.deepEqual([data.series_id, data.valid_from, data.valid_until, ended.id, ended.valid_until], [created.id, '2027-02-01', '2027-06-30', created.id, '2027-01-31']);
  assert.equal(ended.items.length, 2);
  assert.equal(data.items.length, 1);
  assert.notEqual(data.items[0].id, first.id);
  assert.deepEqual((await entries('2027-01-25')).map((/** @type {any} */ entry) => entry.shift_type.start_time), ['08:00', '08:50']);
  assert.deepEqual((await entries('2027-02-01')).map((/** @type {any} */ entry) => entry.shift_type.start_time), ['08:50']);
  assert.equal((await entries('2027-01-11'))[0].cancelled, true);
  assert.equal((await entries('2027-02-08'))[0].cancelled, true, 'moved to the new item');
  assert.equal(count('schedule_x_day_changes'), 2, 'the change of the dropped item is gone');

  await refused('PUT', `/plans/${created.id}`, { effective_from: '2027-03-01' }, 400, 'schedule_effective_from_outside');
  const whole = await call('PUT', `/plans/${data.id}`, { effective_from: '2027-02-01', name: 'Renamed' });
  assert.deepEqual([whole.body.data.id, whole.body.ended_plan], [data.id, null], 'from its first day there is nothing to split');
});

test('deleting a subject keeps lessons and changes as they looked', async () => {
  const { first, second, maths, art } = await school();
  await ok('PUT', '/day-changes', { changes: [{ item_id: second.id, date_key: '2027-01-11', subject_id: maths.id }] });
  const before = await entries('2027-01-11');
  await ok('DELETE', `/subjects/${maths.id}`);
  const after = await entries('2027-01-11');
  const seen = (/** @type {any} */ list) => list.map((/** @type {any} */ entry) => [entry.lesson.title, entry.lesson.room, entry.lesson.teacher, entry.shift_type.color]);
  assert.deepEqual(seen(after).map((/** @type {any} */ row) => row.slice(0, 3)), seen(before).map((/** @type {any} */ row) => row.slice(0, 3)));
  assert.equal(after[0].shift_type.color, '#2563EB');
  assert.equal(after[0].lesson.subject_id, null);
  assert.equal(after[1].lesson.title, 'Maths');
  await ok('DELETE', `/subjects/${art.id}`);
  assert.equal((await entries('2027-01-11')).length, 2);
  assert.equal(count('schedule_x_subjects'), 0);
  assert.equal(first.subject_id, maths.id);
});

test('subject names are unique per person regardless of case', async () => {
  const subject = await ok('POST', '/subjects', { user_id: sam, name: 'Ökologie' });
  await refused('POST', '/subjects', { user_id: sam, name: 'ökologie' }, 409, 'schedule_subject_name_taken');
  await ok('POST', '/subjects', { user_id: mia, name: 'Ökologie' });
  await ok('PUT', `/subjects/${subject.id}`, { name: 'ÖKOLOGIE' });
});

test('own times of an override and an extra reach entries, reminders, feed and dashboard', async () => {
  const early = type('Early');
  const holiday = type('Holiday', null, null);
  await ok('PUT', '/overrides/2027-01-05', { user_id: sam, shift_type_id: early, note: null, field_values: {} });
  const extra = await ok('POST', '/extras', { user_id: sam, date_key: '2027-01-05', shift_type_id: holiday, reminder_offset_minutes: 60 });
  run('UPDATE users SET schedule_reminder_offset_minutes = 30 WHERE id = ?', sam);
  await ok('PUT', '/overrides/2027-01-05/times', { user_id: sam, start_time: '07:00', end_time: '10:00' });
  await ok('PUT', `/extras/${extra.id}/times`, { start_time: '10:00', end_time: '14:00' });

  const [main, half] = await entries('2027-01-05');
  assert.deepEqual([main.own_times, main.shift_type.start_time, main.shift_type.end_time, main.type_times], [true, '07:00', '10:00', { start_time: '06:00', end_time: '14:00' }]);
  assert.deepEqual([half.shift_type.start_time, half.type_times], ['10:00', { start_time: null, end_time: null }]);
  assert.deepEqual(db.prepare('SELECT remind_at FROM reminders ORDER BY remind_at').all().map((/** @type {any} */ row) => row.remind_at), ['2027-01-05T06:30', '2027-01-05T09:00']);
  const feed = buildScheduleFeed(db, sam, NOW);
  assert.match(feed, /DTSTART:20270105T070000Z\r\nDTEND:20270105T100000Z/);
  assert.match(feed, /DTSTART:20270105T100000Z\r\nDTEND:20270105T140000Z/);
  const slice = scheduleOverviewSlice(db, /** @type {any} */ (null), { today: '2027-01-05', zone: 'UTC', now: NOW }, { userId: sam });
  assert.deepEqual(slice.myShiftsToday.map((row) => row.shift_type.start_time), ['07:00', '10:00']);

  // Saving the same shift again keeps them, another shift drops them.
  await ok('PUT', '/overrides/2027-01-05', { user_id: sam, shift_type_id: early, note: 'x', field_values: {} });
  assert.equal(count('schedule_x_entry_times'), 2);
  await ok('PUT', '/overrides/bulk', { user_id: sam, days: [{ date_key: '2027-01-05', shift_type_id: type('Late') }], clear: [] });
  assert.equal(count('schedule_x_entry_times'), 1);
  await ok('PUT', `/extras/${extra.id}`, { shift_type_id: early });
  assert.equal(count('schedule_x_entry_times'), 0);
});

test('own times go with their row and need a shift', async () => {
  const early = type('Early');
  await refused('PUT', '/overrides/2027-01-05/times', { user_id: sam, start_time: '07:00', end_time: '10:00' }, 404, 'schedule_override_not_found');
  await ok('PUT', '/overrides/2027-01-05', { user_id: sam, shift_type_id: null, note: null, field_values: {} });
  await refused('PUT', '/overrides/2027-01-05/times', { user_id: sam, start_time: '07:00', end_time: '10:00' }, 400, 'schedule_times_need_shift');
  await ok('PUT', '/overrides/2027-01-06', { user_id: sam, shift_type_id: early, note: null, field_values: {} });
  await ok('PUT', '/overrides/2027-01-06/times', { user_id: sam, start_time: '07:00', end_time: '10:00' });
  await ok('DELETE', `/overrides/2027-01-06/times?user_id=${sam}`);
  assert.equal((await entries('2027-01-06'))[0].own_times, undefined);
  await ok('PUT', '/overrides/2027-01-06/times', { user_id: sam, start_time: '07:00', end_time: '10:00' });
  await ok('DELETE', `/overrides/2027-01-06?user_id=${sam}`);
  const extra = await ok('POST', '/extras', { user_id: sam, date_key: '2027-01-07', shift_type_id: early });
  await ok('PUT', `/extras/${extra.id}/times`, { start_time: '07:00', end_time: '10:00' });
  await ok('DELETE', `/extras/${extra.id}`);
  assert.equal(count('schedule_x_entry_times'), 0);
  // Nothing else holds the type now.
  await ok('DELETE', '/overrides/2027-01-05?user_id=' + sam);
  await ok('DELETE', `/shift-types/${early}`);
});

test('lessons reach the feed and the dashboard, cancelled ones do not, and none reminds', async () => {
  const { first, second } = await school();
  run('UPDATE users SET schedule_reminder_offset_minutes = 30 WHERE id = ?', sam);
  await ok('PUT', '/day-changes', { changes: [{ item_id: first.id, date_key: '2027-01-04', cancelled: true }] });
  syncScheduleRemindersForUser(db, sam, NOW);
  assert.equal(count('reminders'), 0);
  const events = buildScheduleFeed(db, sam, NOW).split('BEGIN:VEVENT').slice(1);
  const of = (/** @type {any} */ dateKey, /** @type {any} */ itemId) => events.find((event) => event.includes(`UID:schedule-entry-${sam}-${dateKey}-plan-${itemId}@yuvomi`));
  assert.equal(of('2027-01-04', first.id), undefined);
  assert.match(/** @type {string} */ (of('2027-01-04', second.id)), /SUMMARY:Ar · Art\r\nLOCATION:A1\r\nDESCRIPTION:Klee/);
  assert.match(/** @type {string} */ (of('2027-01-11', first.id)), /DTSTART:20270111T080000Z/);
  const slice = scheduleOverviewSlice(db, /** @type {any} */ (null), { today: '2027-01-04', zone: 'UTC', now: NOW }, { userId: sam });
  assert.deepEqual(slice.myShiftsToday.map((row) => [row.source, row.shift_type.id, row.shift_type.name]), [['plan', -second.id, 'Art']]);
});

test('converting a timetable rotation keeps every lesson where and as it was', async () => {
  const subjectField = run("INSERT INTO schedule_custom_fields (name) VALUES ('Subject')");
  const roomField = run("INSERT INTO schedule_custom_fields (name) VALUES ('Room')");
  const first = type('1st', '08:00', '08:45');
  const second = type('2nd', '08:50', '09:35');
  const free = type('Trip', null, null);
  for (const typeId of [first, second]) {
    run('INSERT INTO schedule_shift_type_fields (shift_type_id, custom_field_id, position, show_in_overlay) VALUES (?, ?, 0, 1)', typeId, subjectField);
    run('INSERT INTO schedule_shift_type_fields (shift_type_id, custom_field_id, position, show_in_overlay) VALUES (?, ?, 1, 0)', typeId, roomField);
  }
  // Two weeks, anchored on a Wednesday.
  const patternId = rotation(sam, first, { length: 14, positions: [0, 5, 8], anchor: '2027-01-06' });
  run('INSERT INTO schedule_pattern_days (pattern_id, position, shift_type_id) VALUES (?, 0, ?)', patternId, second);
  run('INSERT INTO schedule_pattern_days (pattern_id, position, shift_type_id) VALUES (?, 1, ?)', patternId, free);
  const rows = db.prepare('SELECT * FROM schedule_pattern_days WHERE pattern_id = ? AND shift_type_id IN (?, ?) ORDER BY id').all(patternId, first, second);
  ['Maths', 'English', 'maths', 'Art'].forEach((name, index) => {
    run("INSERT INTO schedule_custom_field_values (entry_type, entry_id, custom_field_id, value) VALUES ('pattern_day', ?, ?, ?)", rows[index].id, subjectField, name);
    run("INSERT INTO schedule_custom_field_values (entry_type, entry_id, custom_field_id, value) VALUES ('pattern_day', ?, ?, ?)", rows[index].id, roomField, `R${index}`);
  });
  await ok('POST', '/subjects', { user_id: sam, name: 'English', short_name: 'En' });
  const lessons = async () => (await entries('2027-01-06', '2027-03-02'))
    .filter((/** @type {any} */ entry) => entry.shift_type?.start_time)
    .map((/** @type {any} */ entry) => `${entry.date_key} ${entry.shift_type.start_time} ${(entry.lesson?.title ?? entry.field_values[subjectField]).toLowerCase()} ${entry.lesson?.room ?? entry.field_values[roomField]}`)
    .sort();
  const before = await lessons();
  assert.ok(before.length >= 12);

  const preview = await ok('POST', `/patterns/${patternId}/convert`, { dry_run: true, room_field_id: roomField });
  assert.deepEqual([preview.mapping.subject_field_id, preview.skipped, preview.plan.weeks, preview.plan.periods.length, preview.plan.items.length], [subjectField, 1, 2, 2, 4]);
  assert.equal(preview.plan.id, undefined);
  assert.equal(count('schedule_x_plans'), 0);

  const done = await ok('POST', `/patterns/${patternId}/convert`, { room_field_id: roomField });
  assert.equal(db.prepare('SELECT is_active FROM schedule_patterns WHERE id = ?').get(patternId).is_active, 0);
  assert.deepEqual(await lessons(), before);
  assert.deepEqual((await ok('GET', `/subjects?user_id=${sam}`)).map((/** @type {any} */ row) => row.name), ['Art', 'English', 'Maths']);
  assert.equal(done.plan.category, 'school');
  await refused('POST', `/patterns/${patternId}/convert`, {}, 400, 'schedule_convert_inactive');
  await refused('POST', `/patterns/${rotation(sam, first, { length: 5 })}/convert`, {}, 400, 'schedule_convert_cycle_length');
  await refused('POST', `/patterns/${rotation(sam, free)}/convert`, {}, 400, 'schedule_convert_nothing');
});

test('a member writes only their own plans, subjects, changes and times; an admin anyone\'s; everyone reads', async () => {
  const { plan: created, first, maths } = await school();
  const early = type('Early');
  await ok('PUT', '/overrides/2027-01-05', { user_id: sam, shift_type_id: early, note: null, field_values: {} });
  const extra = await ok('POST', '/extras', { user_id: sam, date_key: '2027-01-05', shift_type_id: early });
  const patternId = rotation(sam, early);
  actor = mia;
  const times = { start_time: '07:00', end_time: '10:00' };
  for (const [method, path, body] of [
    ['POST', '/subjects', { user_id: sam, name: 'x' }],
    ['PUT', `/subjects/${maths.id}`, { name: 'x' }],
    ['DELETE', `/subjects/${maths.id}`],
    ['POST', '/plans', { user_id: sam, name: 'x', category: 'other' }],
    ['PUT', `/plans/${created.id}`, { name: 'x' }],
    ['DELETE', `/plans/${created.id}`],
    ['PUT', '/day-changes', { changes: [{ item_id: first.id, date_key: '2027-01-11', cancelled: true }] }],
    ['PUT', '/overrides/2027-01-05/times', { user_id: sam, ...times }],
    ['DELETE', `/overrides/2027-01-05/times?user_id=${sam}`],
    ['PUT', `/extras/${extra.id}/times`, times],
    ['DELETE', `/extras/${extra.id}/times`],
    ['POST', `/patterns/${patternId}/convert`, {}],
  ]) await refused(method, path, body, 403);
  assert.equal((await ok('GET', `/plans?user_id=${sam}`)).length, 1);
  assert.equal((await ok('GET', `/subjects?user_id=${sam}`)).length, 2);
  const own = await ok('POST', '/plans', { name: 'Mine', category: 'club', items: [item(1, 'Choir')] });
  assert.equal(own.user_id, mia);
  await ok('DELETE', `/plans/${own.id}`);
  actor = admin;
  await ok('PUT', `/plans/${created.id}`, { name: 'By the admin' });
});

test('deleting a plan or a person leaves no rows behind', async () => {
  const { plan: created, first } = await school();
  await ok('PUT', '/day-changes', { changes: [{ item_id: first.id, date_key: '2027-01-11', cancelled: true }] });
  await ok('DELETE', `/plans/${created.id}`);
  for (const table of ['schedule_x_plan_items', 'schedule_x_plan_periods', 'schedule_x_day_changes']) assert.equal(count(table), 0, table);

  db.exec('DELETE FROM schedule_x_subjects');
  const leaver = user('leaver');
  const subject = await ok('POST', '/subjects', { user_id: leaver, name: 'Maths' });
  const theirs = await ok('POST', '/plans', { user_id: leaver, name: 'P', category: 'school', blocks: [{ from: '2027-01-01', to: '2027-12-31' }], periods: [{ number: 1, start_time: '08:00', end_time: '09:00' }], items: [{ weekday: 1, period: 1, subject_id: subject.id }] });
  await ok('PUT', '/day-changes', { changes: [{ item_id: theirs.items[0].id, date_key: '2027-01-11', cancelled: true }] });
  const early = type('Early');
  await ok('PUT', '/overrides/2027-01-05', { user_id: leaver, shift_type_id: early, note: null, field_values: {} });
  await ok('PUT', '/overrides/2027-01-05/times', { user_id: leaver, start_time: '07:00', end_time: '10:00' });
  assert.equal(removeUser(db, leaver).outcome, 'deleted', 'a schedule of one\'s own is no trace');
  for (const table of ['schedule_x_subjects', 'schedule_x_plans', 'schedule_x_plan_blocks', 'schedule_x_plan_periods', 'schedule_x_plan_items', 'schedule_x_day_changes', 'schedule_x_entry_times']) {
    assert.equal(count(table), 0, table);
  }
  assert.deepEqual(db.pragma('foreign_key_check'), []);
});
