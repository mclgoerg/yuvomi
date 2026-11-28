// Mein Plan + Tag-Blatt (WP-C): Rendering von Rotation / Ausnahme / frei, 24-h- und
// Nacht-Fortsetzung, Schnellzeile samt Rueckgaengig, "Zurueck zur Rotation".
// Modell und Markup sind reine Funktionen (public/pages/schedule/mine-plan.js,
// day-sheet.js); geschrieben wird gegen einen Stub von /api.js.
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';

register('./test-browser-loader.mjs', import.meta.url);

const { __test: shell } = await import('../public/pages/schedule.js');
const plan = await import('../public/pages/schedule/mine-plan.js');
const sheet = await import('../public/pages/schedule/day-sheet.js');

const EARLY = { id: 1, name: 'Early', short_code: 'E', color: '#0891b2', start_time: '06:00', end_time: '14:00', fields: [] };
const LATE = { id: 2, name: 'Late', short_code: 'L', color: '#c026d3', start_time: '14:00', end_time: '00:00', fields: [] };
const NIGHT = { id: 3, name: 'Night', short_code: 'N', color: '#2563eb', start_time: '22:00', end_time: '06:00', fields: [] };
const DUTY = { id: 4, name: '24-h duty', short_code: '24', color: '#b45309', start_time: '08:00', end_time: '08:00', fields: [] };
const VACATION = { id: 5, name: 'Vacation', short_code: 'V', color: '#64748b', start_time: null, end_time: null, fields: [] };
const TYPES = [EARLY, LATE, NIGHT, DUTY, VACATION];

const entry = (date_key, type, source = 'override', extra = {}) => ({ user_id: 1, date_key, source, shift_type: type, shift_type_id: type?.id ?? null, is_free: !type, note: null, field_values: {}, ...extra });

function setUp({ patterns = [], overrides = [], extras = [], me = 1, admin = false } = {}) {
  shell.setOwnerContext({ users: [{ id: 1, display_name: 'Alex' }, { id: 2, display_name: 'Mia' }], people: [{ id: 1, display_name: 'Alex' }, { id: 2, display_name: 'Mia' }], patterns, overrides, extras, me, mayManageOthers: admin });
  Object.assign(shell.scheduleState(), { types: TYPES, weekStartPref: 'monday' });
}

const plain = (html) => html.replaceAll('&quot;', '"');
const cellOf = (key, entries) => {
  const days = plan.__test.monthGridDays('2026-11');
  return plain(plan.__test.dayCellHtml(key, plan.__test.buildMonthModel(entries, days).get(key), { month: '2026-11', today: '2026-11-28', focusKey: '2026-11-01' }));
};

test('the month grid is full weeks in the household week start', () => {
  const monday = plan.__test.monthGridDays('2026-11', 'monday');
  assert.equal(monday[0], '2026-10-26');
  assert.equal(monday.at(-1), '2026-12-06');
  assert.equal(monday.length % 7, 0);
  const sunday = plan.__test.monthGridDays('2026-11', 'sunday');
  assert.equal(sunday[0], '2026-11-01');
  assert.equal(sunday.at(-1), '2026-12-05', 'Nov 30 is a Monday: the last Sunday-start week runs to Saturday Dec 5');
  assert.equal(plan.__test.shiftMonth('2026-12', 1), '2027-01');
  assert.equal(plan.__test.shiftMonth('2026-01', -1), '2025-12');
});

test('a rotation day is the receded plan variant, an override is solid, a free override is the free unit', () => {
  setUp();
  const rotation = cellOf('2026-11-03', [entry('2026-11-03', EARLY, 'pattern', { pattern_id: 9 })]);
  assert.match(rotation, /schedule-shift--block schedule-shift--plan/);
  const changed = cellOf('2026-11-04', [entry('2026-11-04', LATE)]);
  assert.match(changed, /schedule-shift--block"/);
  assert.doesNotMatch(changed, /schedule-shift--plan/);
  const off = cellOf('2026-11-05', [entry('2026-11-05', null)]);
  assert.match(off, /schedule-shift--free/);
  assert.doesNotMatch(off, /schedule-shift--plan/);
  const rotationOff = cellOf('2026-11-06', [entry('2026-11-06', null, 'pattern', { pattern_id: 9 })]);
  assert.match(rotationOff, /schedule-shift--free schedule-shift--plan/);
});

test('a free marker disappears when the day carries a real shift; extras show as a small "+ code"', () => {
  setUp();
  const html = cellOf('2026-11-10', [entry('2026-11-10', null, 'pattern'), entry('2026-11-10', EARLY, 'pattern'), entry('2026-11-10', LATE, 'extra', { extra_id: 1 })]);
  assert.doesNotMatch(html, /schedule-shift--free/);
  assert.match(html, /<span class="mine-day__extra"[^>]*>\+ L<\/span>/);
});

test('a 24-h duty and a night shift continue quietly on the next day, a late shift ending at midnight does not', () => {
  setUp();
  const entries = [entry('2026-11-14', DUTY), entry('2026-11-20', NIGHT), entry('2026-11-22', LATE)];
  const duty = cellOf('2026-11-15', entries);
  assert.match(duty, /class="mine-day__cont"[^>]*>schedule\.mine\.until\{"time":"08:00"\}</, '"bis 08:00"');
  assert.match(duty, /mine-day--cont/);
  const night = cellOf('2026-11-21', entries);
  assert.match(night, /schedule\.mine\.until\{"time":"06:00"\}/);
  assert.doesNotMatch(cellOf('2026-11-23', entries), /mine-day__cont/);
  assert.doesNotMatch(cellOf('2026-11-14', entries), /mine-day__cont/, 'the start day itself carries the shift, not the continuation');
});

test('a night shift on the day before the grid still continues into its first cell', () => {
  setUp();
  const html = cellOf('2026-10-26', [entry('2026-10-25', NIGHT)]);
  assert.match(html, /mine-day__cont/);
});

test('today is the accent circle, outside days recede, weekends get the well, every cell is a keyboard cell', () => {
  setUp();
  const today = cellOf('2026-11-28', []);
  assert.match(today, /mine-day--today/);
  assert.match(today, /aria-current="date"/);
  assert.match(cellOf('2026-11-28', []), /mine-day--weekend/);
  assert.match(cellOf('2026-10-30', []), /mine-day--outside/);
  assert.doesNotMatch(cellOf('2026-11-12', []), /mine-day--today|mine-day--outside|mine-day--weekend/);
  const focus = cellOf('2026-11-01', []);
  assert.match(focus, /role="gridcell"[^>]*tabindex="0"|tabindex="0"[^>]*role="gridcell"/, 'roving tab stop on the focus day');
  assert.match(cellOf('2026-11-02', []), /tabindex="-1"/);
  assert.match(cellOf('2026-11-02', []), /data-action="mine-open-day" data-date="2026-11-02"/);
});

test('grid keys: arrows move by day and week, Home/End by week, Enter opens, PageDown steps the month', () => {
  setUp();
  const moves = [];
  const calls = { open: [], step: [] };
  const press = (key, date = '2026-11-11') => {
    let prevented = false;
    const handled = plan.__test.onGridKey({ key, target: { closest: () => ({ dataset: { date } }) }, preventDefault: () => { prevented = true; } }, { open: (d) => calls.open.push(d), focus: (d) => moves.push(d), step: (d) => calls.step.push(d) });
    return { handled, prevented };
  };
  press('ArrowRight'); press('ArrowLeft'); press('ArrowDown'); press('ArrowUp'); press('Home'); press('End');
  assert.deepEqual(moves, ['2026-11-12', '2026-11-10', '2026-11-18', '2026-11-04', '2026-11-09', '2026-11-15']);
  assert.equal(press('Enter').handled, true);
  assert.deepEqual(calls.open, ['2026-11-11']);
  press('PageDown'); press('PageUp');
  assert.deepEqual(calls.step, ['next', 'prev']);
  assert.equal(press('x').handled, false);
});

test('the next shift skips what is over today, absences and the past, and keeps a night that is still to come', () => {
  const now = { hour: 15, minute: 0 };
  const today = '2026-11-28';
  const upcoming = [
    entry(today, EARLY), entry(today, VACATION), entry('2026-11-27', EARLY),
    entry('2026-11-29', NIGHT), entry('2026-11-29', EARLY),
  ];
  const next = plan.__test.nextShift(upcoming, { today, now });
  assert.equal(next.date_key, '2026-11-29');
  assert.equal(next.shift_type.id, 1, 'two shifts on one day: the earlier start');
  assert.equal(plan.__test.nextShift([entry(today, NIGHT)], { today, now }).shift_type.id, 3, 'a night starting tonight is still ahead');
  assert.equal(plan.__test.nextShift([entry(today, EARLY)], { today, now: { hour: 9, minute: 0 } }).shift_type.id, 1, 'a running shift counts');
  assert.equal(plan.__test.nextShift([], { today, now }), null);
});

test('the rotation is the one active plan valid today; its strip lists the cycle days', () => {
  const pattern = { id: 9, user_id: 1, name: 'Early week', cycle_length: 7, is_active: 1, valid_from: null, valid_until: null, days: [0, 1, 2].map((position) => ({ position, shift_type_id: 1 })) };
  setUp({ patterns: [pattern, { ...pattern, id: 10, is_active: 0, name: 'old' }] });
  const rotation = plan.__test.rotationFor(1, shell.scheduleState().patterns, '2026-11-28');
  assert.equal(rotation.pattern.id, 9);
  assert.equal(rotation.strip.length, 7);
  assert.deepEqual(rotation.strip.map((type) => type?.id ?? null), [1, 1, 1, null, null, null, null]);
  assert.equal(plan.__test.rotationFor(2, shell.scheduleState().patterns, '2026-11-28'), null);
  const expired = plan.__test.rotationFor(1, [{ ...pattern, valid_until: '2026-11-01' }], '2026-11-28');
  assert.equal(expired.pattern.id, 9, 'an expired plan is still the one to set up, rather than "no rhythm"');
});

test('changes are grouped by calendar week and only weeks with overrides appear', () => {
  const days = plan.__test.monthGridDays('2026-11');
  const model = plan.__test.buildMonthModel([], days);
  const overrides = [
    { user_id: 1, date_key: '2026-11-03' }, { user_id: 1, date_key: '2026-11-05' },
    { user_id: 1, date_key: '2026-11-17' }, { user_id: 2, date_key: '2026-11-10' }, { user_id: 1, date_key: '2026-12-01' },
  ];
  const weeks = plan.__test.changesByWeek(1, '2026-11', days, model, overrides);
  assert.deepEqual(weeks.map((week) => [week.from, week.to, week.changed.length]), [['2026-11-02', '2026-11-08', 2], ['2026-11-16', '2026-11-22', 1]]);
  assert.equal(weeks[0].days.length, 7);
});

test('the quick row offers the pattern types, then recent ones, then every absence', () => {
  const patterns = [{ id: 9, user_id: 1, is_active: 1, days: [{ position: 0, shift_type_id: 1 }, { position: 1, shift_type_id: 1 }] }];
  const overrides = [
    { user_id: 1, date_key: '2026-11-01', shift_type_id: 2 }, { user_id: 1, date_key: '2026-11-09', shift_type_id: 3 },
    { user_id: 2, date_key: '2026-11-10', shift_type_id: 4 }, { user_id: 1, date_key: '2026-11-05', shift_type_id: null },
  ];
  assert.deepEqual(sheet.quickTypes(1, { types: TYPES, patterns, overrides }).map((type) => type.id), [1, 3, 2, 5]);
  assert.deepEqual(sheet.quickTypes(7, { types: TYPES, patterns, overrides }).map((type) => type.id), [1, 2, 3, 4, 5], 'a new person gets the first types of the household');
});

test('the day sheet names the origin and offers the right footer action', () => {
  const pattern = { id: 9, user_id: 1, name: 'Early week', cycle_length: 7, is_active: 1, days: [] };
  setUp({ patterns: [pattern], overrides: [{ id: 5, user_id: 1, date_key: '2026-11-04', shift_type_id: 2 }] });
  const html = (entries, date = '2026-11-03') => plain(sheet.daySheetHtml({ userId: 1, dateKey: date, entries }));
  const fromRotation = html([entry('2026-11-03', EARLY, 'pattern', { pattern_id: 9 })]);
  assert.match(fromRotation, /schedule\.day\.originRotation\{"name":"Early week"\}/);
  assert.doesNotMatch(fromRotation, /data-day-action="revert"/, 'nothing to revert on a rotation day');
  const changed = html([entry('2026-11-04', LATE)], '2026-11-04');
  assert.match(changed, /schedule\.day\.originChanged/);
  assert.match(changed, /data-day-action="revert"[^>]*>.*schedule\.mine\.backToRotation/s);
  setUp({ patterns: [], overrides: [{ id: 5, user_id: 1, date_key: '2026-11-04', shift_type_id: 2 }] });
  const entered = html([entry('2026-11-04', LATE)], '2026-11-04');
  assert.match(entered, /schedule\.day\.originEntered/);
  assert.match(entered, /data-day-action="revert"[^>]*>.*schedule\.day\.clearDay/s, 'no rotation: "Tag leeren"');
  assert.match(html([], '2026-11-06'), /schedule\.day\.originNone/);
});

test('the day sheet shows the end day of a night / 24-h shift and the custom field values as tags', () => {
  setUp();
  const type = { ...DUTY, fields: [{ id: 7, name: 'Ward' }] };
  const html = plain(sheet.daySheetHtml({ userId: 1, dateKey: '2026-11-14', entries: [entry('2026-11-14', type, 'override', { field_values: { 7: '3B' } })] }));
  assert.match(html, /schedule\.day\.endsOn/);
  assert.match(html, /day-sheet__tag">Ward: 3B</);
  assert.doesNotMatch(sheet.daySheetHtml({ userId: 1, dateKey: '2026-11-03', entries: [entry('2026-11-03', EARLY)] }), /schedule\.day\.endsOn/);
});

test('a foreign person is read-only: no quick row, no revert, only Close', () => {
  setUp({ overrides: [{ id: 5, user_id: 2, date_key: '2026-11-04', shift_type_id: 2 }], me: 1 });
  const html = sheet.daySheetHtml({ userId: 2, dateKey: '2026-11-04', entries: [entry('2026-11-04', LATE, 'override', { user_id: 2 })] });
  assert.doesNotMatch(html, /data-day-action/);
  assert.match(html, /data-action="close-modal"/);
  assert.match(plan.__test.renderMine(), /<section class="mine"/);
  const own = sheet.daySheetHtml({ userId: 1, dateKey: '2026-11-04', entries: [] });
  assert.match(own, /data-day-action="change"/);
  setUp({ me: 1, admin: true });
  assert.match(sheet.daySheetHtml({ userId: 2, dateKey: '2026-11-04', entries: [] }), /data-day-action="change"/, 'an admin may change others');
});

// ---------------------------------------------------------------- Schreiben

function stubWrites() {
  const writes = [];
  let undo = null;
  globalThis.__apiStub = { put: async (path, body) => { writes.push({ path, body }); return { data: { written: 1, cleared: 0 } }; } };
  globalThis.window = { yuvomi: { showToast: (message, type, duration, action) => { undo = typeof action === 'function' ? action : action?.onClick; return true; } } };
  return { writes, undo: () => undo };
}
const done = () => { delete globalThis.__apiStub; delete globalThis.window; };

test('one tap on a rotation day writes one bulk day; Undo clears it again (the rotation is back)', async () => {
  setUp();
  const { writes, undo } = stubWrites();
  try {
    await sheet.changeDay({ userId: 1, dateKey: '2026-11-03', typeId: 2, refresh: async () => {} });
    assert.deepEqual(writes, [{ path: '/schedule/overrides/bulk', body: { user_id: 1, days: [{ date_key: '2026-11-03', shift_type_id: 2 }], clear: [] } }]);
    await undo()();
    assert.deepEqual(writes[1].body, { user_id: 1, days: [], clear: ['2026-11-03'] });
  } finally { done(); }
});

test('Undo on a day that already had an override writes the previous type back, including "free"', async () => {
  setUp({ overrides: [{ id: 5, user_id: 1, date_key: '2026-11-04', shift_type_id: 3 }, { id: 6, user_id: 1, date_key: '2026-11-05', shift_type_id: null }] });
  const { writes, undo } = stubWrites();
  try {
    await sheet.changeDay({ userId: 1, dateKey: '2026-11-04', typeId: null, refresh: async () => {} });
    assert.equal(writes[0].body.days[0].shift_type_id, null, 'one tap on "Frei" writes a null type');
    await undo()();
    assert.deepEqual(writes[1].body, { user_id: 1, days: [{ date_key: '2026-11-04', shift_type_id: 3 }], clear: [] });
    await sheet.changeDay({ userId: 1, dateKey: '2026-11-05', typeId: 1, refresh: async () => {} });
    await undo()();
    assert.deepEqual(writes[3].body.days, [{ date_key: '2026-11-05', shift_type_id: null }], 'a previous free override comes back as free, not as the rotation');
  } finally { done(); }
});

test('a failed write shows nothing as saved and offers no Undo', async () => {
  setUp();
  let offered = false;
  globalThis.__apiStub = { put: async () => { throw new Error('boom'); } };
  globalThis.window = { yuvomi: { showToast: () => { offered = true; return true; } } };
  try {
    await assert.rejects(sheet.changeDay({ userId: 1, dateKey: '2026-11-03', typeId: 2, refresh: async () => {} }), /boom/);
    assert.equal(offered, false);
  } finally { done(); }
});

test('"Back to rotation" clears the overrides in one bulk call and can be undone; notes ask first', async () => {
  const pattern = { id: 9, user_id: 1, name: 'Early week', cycle_length: 7, is_active: 1, days: [] };
  setUp({ patterns: [pattern] });
  const rows = [{ user_id: 1, date_key: '2026-11-04', shift_type_id: 2, note: null, field_values: {} }, { user_id: 1, date_key: '2026-11-05', shift_type_id: null, note: null, field_values: {} }];
  const { writes, undo } = stubWrites();
  try {
    let asked = 0;
    assert.equal(await sheet.revertDays({ userId: 1, rows, refresh: async () => {}, ask: async () => { asked += 1; return true; } }), true);
    assert.equal(asked, 0, 'nothing is lost: no question');
    assert.deepEqual(writes[0].body, { user_id: 1, days: [], clear: ['2026-11-04', '2026-11-05'] });
    await undo()();
    assert.deepEqual(writes[1].body.days, [{ date_key: '2026-11-04', shift_type_id: 2 }, { date_key: '2026-11-05', shift_type_id: null }]);
    const withNote = [{ ...rows[0], note: 'swap with Mia' }];
    assert.equal(await sheet.revertDays({ userId: 1, rows: withNote, refresh: async () => {}, ask: async () => { asked += 1; return false; } }), false);
    assert.equal(asked, 1, 'a note goes with the override: ask');
    assert.equal(writes.length, 2, 'declined: nothing written');
    assert.equal(await sheet.revertDays({ userId: 1, rows, confirm: true, refresh: async () => {}, ask: async () => false }), false, 'a week always asks');
    assert.equal(writes.length, 2);
  } finally { done(); }
});

test('the view descriptor wires the new tab and keeps action names unique', () => {
  const view = shell.VIEWS.mine;
  for (const hook of ['render', 'renderNav', 'activate', 'reload', 'reset', 'afterRender']) assert.equal(typeof view[hook], 'function', hook);
  assert.ok(view.actions['mine-open-day'] && view.actions['mine-fill-month'] && view.actions['mine-revert-week']);
  for (const name of ['mine-open-day', 'mine-month', 'mine-retry', 'mine-go-setup']) assert.ok(view.readSafeActions.includes(name), `${name} reads only`);
  for (const name of ['mine-fill-month', 'mine-revert-week']) assert.ok(!view.readSafeActions.includes(name), `${name} writes`);
  const css = readFileSync(new URL('../public/styles/schedule-mine.css', import.meta.url), 'utf8');
  assert.match(css, /@container schedule-page \(min-width: 900px\)/, 'the rail moves beside the calendar by container width');
});
