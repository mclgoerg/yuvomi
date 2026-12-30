// Mein Plan + Tag-Blatt: Rendering von Rotation / Ausnahme / frei, 24-h- und
// Nacht-Fortsetzung, Schnellzeile samt Rueckgaengig, "Zurueck zur Rotation".
// Modell und Markup sind reine Funktionen (public/pages/schedule/mine-plan.ts,
// day-sheet.js); geschrieben wird gegen einen Stub von /api.js.
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import { scheduleSource } from './schedule-source.js';
import assert from 'node:assert/strict';
import { readFileSync } from './read-source.js';
import { register } from 'node:module';

register('./test-browser-loader.mjs', import.meta.url);

const { __test: shell } = await import('../public/pages/schedule/index.ts');
const plan = await import('../public/pages/schedule/mine-plan.ts');
const sheet = await import('../public/pages/schedule/day-sheet.ts');

const EARLY = { id: 1, name: 'Early', short_code: 'E', color: '#0891b2', start_time: '06:00', end_time: '14:00', fields: [] };
const LATE = { id: 2, name: 'Late', short_code: 'L', color: '#c026d3', start_time: '14:00', end_time: '00:00', fields: [] };
const NIGHT = { id: 3, name: 'Night', short_code: 'N', color: '#2563eb', start_time: '22:00', end_time: '06:00', fields: [{ id: 7, name: 'Ward' }, { id: 8, name: 'Room' }] };
const DUTY = { id: 4, name: '24-h duty', short_code: '24', color: '#b45309', start_time: '08:00', end_time: '08:00', fields: [] };
const VACATION = { id: 5, name: 'Vacation', short_code: 'V', color: '#64748b', start_time: null, end_time: null, fields: [] };
const TYPES = [EARLY, LATE, NIGHT, DUTY, VACATION];

const entry = (/** @type {any} */ date_key, /** @type {any} */ type, source = 'override', extra = {}) => ({ user_id: 1, date_key, source, shift_type: type, shift_type_id: type?.id ?? null, is_free: !type, note: null, field_values: {}, ...extra });

function setUp(/** @type {any} */ { patterns = [], overrides = [], extras = [], me = 1, admin = false } = {}) {
  shell.setOwnerContext({ users: [{ id: 1, display_name: 'Alex' }, { id: 2, display_name: 'Mia' }], people: [{ id: 1, display_name: 'Alex' }, { id: 2, display_name: 'Mia' }], patterns, overrides, extras, me, mayManageOthers: admin });
  Object.assign(shell.scheduleState(), { types: TYPES, weekStartPref: 'monday' });
}

const plain = (/** @type {any} */ html) => html.replaceAll('&quot;', '"');
const cellOf = (/** @type {any} */ key, /** @type {any} */ entries) => {
  const days = plan.__test.monthGridDays('2026-11');
  return plain(plan.__test.dayCellHtml(key, /** @type {any} */ (plan.__test.buildMonthModel(entries, days).get(key)), { month: '2026-11', today: '2026-11-28', focusKey: '2026-11-01' }));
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

// Review T1: das Fach steht in der Zelle und im Screenreader-Namen des Tages.
test('a timetable subject is the label of the cell and part of the day\'s screen-reader name', () => {
  setUp();
  const subject = { id: 6, name: '1. Stunde', short_code: '1', color: '#0e7490', start_time: '08:00', end_time: '08:45', fields: [{ id: 11, name: 'Fach', position: 0, show_in_overlay: 1 }] };
  const cell = cellOf('2026-11-04', [entry('2026-11-04', subject, 'pattern', { field_values: { 11: 'Mathe' } })]);
  assert.match(cell, /schedule-shift__label">Mathe<\/span>/, 'the cell shows the subject');
  assert.match(cell, /sr-only">[^<]*1\. Stunde, Mathe</, 'the screen reader hears it');
  assert.doesNotMatch(cellOf('2026-11-05', [entry('2026-11-05', subject, 'pattern')]), /schedule-shift__label/, 'no value, no label');
});

// Runde N: wo der Wert eingetragen wird - die Aktion heisst "Notiz & Felder", die Karte zeigt das Feld auch ohne Wert.
test('the day sheet: "Note & fields" when the type has fields, "Note" otherwise; an attached field without a value shows as "Ward: -"', () => {
  setUp();
  const sheetFor = (/** @type {any} */ entries, key = '2026-11-04') => sheet.daySheetHtml({ userId: 1, dateKey: key, entries });
  const withFields = sheetFor([entry('2026-11-04', NIGHT, 'override')]);
  assert.match(withFields, /data-day-action="note">[^]*?schedule\.day\.noteAndFields/, 'a type with fields: Notiz & Felder');
  assert.match(sheetFor([entry('2026-11-04', EARLY, 'override')]), /data-day-action="note">[^]*?schedule\.note</, 'no fields: Notiz');
  assert.doesNotMatch(sheetFor([entry('2026-11-04', EARLY, 'override')]), /noteAndFields/);
  assert.match(withFields, /day-sheet__tag day-sheet__tag--empty">Ward: \u2013</, 'the attached field is there without a value');
  assert.match(withFields, /day-sheet__tag day-sheet__tag--empty">Room: \u2013</);
  const filled = sheetFor([entry('2026-11-04', NIGHT, 'override', { field_values: { 7: 'ICU' } })]);
  assert.match(filled, /day-sheet__tag">Ward: ICU</, 'a value shows as before');
  assert.match(filled, /tag--empty">Room: \u2013</, 'the other field still shows empty');
  assert.doesNotMatch(sheetFor([entry('2026-11-04', EARLY, 'override')]), /class="day-sheet__tag[ "]/, 'a type without fields: no tags');
  assert.doesNotMatch(sheetFor([entry('2026-11-04', NIGHT, 'override'), entry('2026-11-04', EARLY, 'override')]), /data-day-action="note"/, 'a multi-entry day still hides the note');
});

// Runde O: Mein Plan "Woche" - die Liste der sieben Tage.
test('the week list: seven day cards, today highlighted with the now badge, free days compact, extras marked, a continuation shown', () => {
  setUp();
  plan.__test.mine.weekCursor = '2026-11-25'; // Mittwoch
  assert.deepEqual(plan.__test.weekDays().map((d) => d.slice(8)), ['23', '24', '25', '26', '27', '28', '29'], 'the week of the household week start');
  const subject = (/** @type {any} */ id, /** @type {any} */ start_time, /** @type {any} */ end_time) => ({ id, name: `${id}. Stunde`, short_code: String(id), color: '#0e7490', start_time, end_time, fields: [{ id: 11, name: 'Fach', position: 0, show_in_overlay: 1 }, { id: 12, name: 'Raum', position: 1, show_in_overlay: 1 }] });
  const lesson = (/** @type {any} */ day, /** @type {any} */ id, /** @type {any} */ start, /** @type {any} */ end, /** @type {any} */ fach, /** @type {any} */ raum) => entry(day, subject(id, start, end), 'pattern', { field_values: { 11: fach, 12: raum } });
  const entries = [
    lesson('2026-11-25', 1, '08:00', '08:45', 'Mathe', 'R12'), lesson('2026-11-25', 2, '09:55', '10:40', 'Englisch', 'R7'), lesson('2026-11-25', 3, '10:45', '11:30', 'Bio', 'R12'),
    entry('2026-11-26', EARLY, 'override'),
    entry('2026-11-27', LATE, 'extra', { extra_id: 4 }),
    entry('2026-11-23', NIGHT, 'pattern'),
  ];
  const html = plain(plan.__test.weekListHtml(entries, { today: '2026-11-25', nowMinutes: 9 * 60 + 58 }));
  assert.equal((html.match(/class="mine-wday[ "]/g) || []).length, 7, 'seven day cards');
  assert.match(html, /mine-wday is-today"[^>]*data-date="2026-11-25"/, 'today is highlighted');
  assert.match(html, /mine-wrow mine-wrow--now[^]*?Englisch[^]*?mine-wrow__badge">schedule\.today\.badge/, 'the running lesson has the badge');
  assert.match(html, /mine-wrow--past[^]*?Mathe/);
  assert.match(html, /mine-wrow__title">Englisch<[^]*?mine-wrow__meta">R7</, 'subject as title, room as meta');
  assert.match(html, /mine-wday is-free"[^>]*data-date="2026-11-28"/, 'a free day is compact');
  assert.match(html, /mine-wrow__title">Late<span class="mine-wrow__extra">schedule\.extraBadgeLabel/, 'an extra is marked');
  assert.match(html, /data-date="2026-11-24"[^]*?mine-wrow--plain[^]*?schedule\.mine\.until/, 'the night of Monday continues on Tuesday: until 06:00');
  assert.match(html, /aria-label="[^"]*1\. Stunde|aria-label="[^"]*Mathe/, 'the card name lists the entries');
  assert.doesNotMatch(plain(plan.__test.weekListHtml(entries, { today: '2026-12-31', nowMinutes: 600 })), /mine-wday is-today|mine-wrow--now/, 'no today in another week');
});

// Runde P: ein Eintrag ist ein Chip in einer umbrechenden Zeile; Zeit am Nicht-Stundenplan-Tag, Spanne im Tageskopf am Stundenplan-Tag.
test('the week list: entries are inline chips - times on a non-timetable day ("Early 6-14 · Ward"), none on a timetable day; the spoken name stays complete', () => {
  setUp();
  plan.__test.mine.weekCursor = '2026-11-25';
  const ward = { ...EARLY, fields: [{ id: 21, name: 'Ward', position: 0, show_in_overlay: 1 }] };
  const subject = (/** @type {any} */ id, /** @type {any} */ start_time, /** @type {any} */ end_time) => ({ id, name: `${id}. Stunde`, short_code: String(id), color: '#0e7490', start_time, end_time, fields: [{ id: 11, name: 'Fach', position: 0, show_in_overlay: 1 }] });
  const entries = [
    entry('2026-11-25', ward, 'pattern', { field_values: { 21: '3B' } }),
    entry('2026-11-26', subject(1, '08:00', '08:45'), 'pattern', { field_values: { 11: 'Mathe' } }),
    entry('2026-11-26', subject(2, '08:50', '09:35'), 'pattern', { field_values: { 11: 'Deutsch' } }),
  ];
  const html = plain(plan.__test.weekListHtml(entries, { today: '2026-12-31', nowMinutes: null }));
  const day = (/** @type {any} */ key) => html.split('<button').find((/** @type {any} */ chunk) => chunk.includes('data-date="' + key + '"'));
  assert.match(day('2026-11-25'), /mine-wrow__title">Early<\/span><span class="mine-wrow__time">6[\u2013-]14<\/span><span class="mine-wrow__meta">3B</, 'chip: title, compact time, meta');
  assert.match(day('2026-11-25'), /aria-label="[^"]*Early[^"]*schedule\.day\.|aria-label="[^"]*Early /, 'the spoken name has the type name');
  assert.doesNotMatch(day('2026-11-26'), /mine-wrow__time/, 'timetable day: no time on the chips');
  assert.match(day('2026-11-26'), /mine-wday__summary">[^<]*calendar\.monthDayEntries/, 'the head carries count and span');
  assert.match(day('2026-11-26'), /aria-label="[^"]*1\. Stunde, Mathe[^"]*2\. Stunde, Deutsch/, 'every entry is in the name');
});

test('the week chips wrap and the view segment keeps its natural width', async () => {
  const { eachRule } = await import('./css-rules.js');
  const rules = [...eachRule(readFileSync(new URL('../public/styles/schedule-mine.css', import.meta.url), 'utf8'))].filter((r) => !r.at.length);
  const body = (/** @type {any} */ sel) => rules.filter((r) => r.selector.split(',').some((p) => p.trim() === sel)).map((r) => r.body).join(';');
  assert.match(body('.mine-wday__rows'), /flex-wrap:\s*wrap/, 'the chips wrap');
  assert.match(body('.mine-wrow'), /display:\s*inline-flex/, 'a chip is one inline unit');
  assert.match(body('.mine-view'), /justify-self:\s*start/, 'the segment is not stretched across the column');
});

test('the week range loads one day before the week, and the view segment offers Monat | Woche', () => {
  setUp();
  plan.__test.mine.weekCursor = '2026-11-25';
  assert.deepEqual(plan.__test.weekRange(), { from: '2026-11-22', to: '2026-11-29' });
  plan.__test.mine.view = 'week';
  const html = plain(plan.__test.renderMine());
  plan.__test.mine.view = 'month';
  assert.match(html, /mine mine--week/);
  assert.match(html, /data-action="mine-view" data-view="month" aria-pressed="false"/);
  assert.match(html, /data-action="mine-view" data-view="week" aria-pressed="true"/);
  assert.match(plain(plan.__test.renderMine()), /data-view="month" aria-pressed="true"/, 'Monat is the default');
});

test('narrow month cells show only the code: the subject label hides below the container width (the name keeps it)', async () => {
  const { eachRule } = await import('./css-rules.js');
  const rules = [...eachRule(readFileSync(new URL('../public/styles/schedule-mine.css', import.meta.url), 'utf8'))];
  const rule = rules.find((r) => r.selector.trim() === '.mine-day .schedule-shift__label' && r.at.some((a) => /schedule-page \(max-width:\s*599px\)/.test(a)));
  assert.match(rule?.body ?? '', /display:\s*none/, 'the label yields in the narrow container');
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
  assert.match(duty, /mine-day__cont-code">24<\/span><span class="mine-day__cont-text">schedule\.mine\.until\{"time":"08:00"\}</, '"24 bis 08:00": Kuerzel und Ende (m10)');
  assert.match(duty, /class="mine-day__cont" style="--shift-color:#b45309"/, 'im Ton der Schicht');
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
  const /** @type {any[]} */ moves = [];
  const /** @type {Record<string, any[]>} */ calls = { open: [], step: [] };
  const press = (/** @type {any} */ key, date = '2026-11-11') => {
    let prevented = false;
    const handled = plan.__test.onGridKey(/** @type {any} */ ({ key, target: { closest: () => ({ dataset: { date } }) }, preventDefault: () => { prevented = true; } }), { open: (d) => calls.open.push(d), focus: (d) => moves.push(d), step: (d, target) => calls.step.push([d, target]) });
    return { handled, prevented };
  };
  press('ArrowRight'); press('ArrowLeft'); press('ArrowDown'); press('ArrowUp'); press('Home'); press('End');
  assert.deepEqual(moves, ['2026-11-12', '2026-11-10', '2026-11-18', '2026-11-04', '2026-11-09', '2026-11-15']);
  assert.equal(press('Enter').handled, true);
  assert.deepEqual(calls.open, ['2026-11-11']);
  press('PageDown'); press('PageUp'); press('PageDown', '2026-01-31');
  assert.deepEqual(calls.step, [['next', '2026-12-11'], ['prev', '2026-10-11'], ['next', '2026-02-28']], 'the page keys name the same day in the other month (31 Jan -> 28 Feb)');
  assert.equal(plan.__test.sameDayInMonth('2026-03-31', -1), '2026-02-28');
  assert.equal(plan.__test.sameDayInMonth('2026-12-15', 1), '2027-01-15');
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
  assert.equal(plan.__test.nextShift([entry(today, LATE)], { today, now: { hour: 16, minute: 0 } }).shift_type.id, 2, 'a late shift 14-00 is not over at 16:00: its end 00:00 is 1440 minutes, not 0');
  assert.equal(plan.__test.nextShift([entry(today, LATE), entry('2026-11-29', EARLY)], { today, now: { hour: 23, minute: 59 } }).shift_type.id, 2);
  assert.equal(plan.__test.nextShift([], { today, now }), null);
});

test('the rotation is the one active plan valid today; its strip lists the cycle days', () => {
  const pattern = { id: 9, user_id: 1, name: 'Early week', cycle_length: 7, is_active: 1, valid_from: null, valid_until: null, days: [0, 1, 2].map((position) => ({ position, shift_type_id: 1 })) };
  setUp({ patterns: [pattern, /** @type {any} */ ({ ...pattern, id: 10, is_active: 0, name: 'old' })] });
  const rotation = plan.__test.rotationFor(1, shell.scheduleState().patterns, '2026-11-28');
  assert.equal(/** @type {any} */ (rotation).pattern.id, 9);
  assert.equal(/** @type {any} */ (rotation).strip.length, 7);
  assert.deepEqual(/** @type {any} */ (rotation).strip.map((/** @type {any} */ type) => type?.id ?? null), [1, 1, 1, null, null, null, null]);
  assert.equal(plan.__test.rotationFor(2, shell.scheduleState().patterns, '2026-11-28'), null);
  const expired = plan.__test.rotationFor(1, [/** @type {any} */ ({ ...pattern, valid_until: '2026-11-01' })], '2026-11-28');
  assert.equal(/** @type {any} */ (expired).pattern.id, 9, 'an expired plan is still the one to set up, rather than "no rhythm"');
});

test('a rotation with only a start or only an end date says "ab ..." / "bis ..."', () => {
  assert.match(plan.__test.validityText(/** @type {any} */ ({ valid_from: '2026-11-02', valid_until: null })), /^schedule\.mine\.fromDate/);
  assert.match(plan.__test.validityText(/** @type {any} */ ({ valid_from: null, valid_until: '2026-12-31' })), /^schedule\.mine\.untilDate/);
  assert.match(plan.__test.validityText(/** @type {any} */ ({ valid_from: '2026-11-02', valid_until: '2026-12-31' })), /^calendar|2026|\d/);
  assert.equal(plan.__test.validityText(/** @type {any} */ ({})), 'schedule.mine.unlimited');
});

test('changes are grouped by calendar week and only weeks with overrides appear', () => {
  const days = plan.__test.monthGridDays('2026-11');
  const model = plan.__test.buildMonthModel([], days);
  const overrides = [
    { user_id: 1, date_key: '2026-11-03' }, { user_id: 1, date_key: '2026-11-05' },
    { user_id: 1, date_key: '2026-11-17' }, { user_id: 2, date_key: '2026-11-10' }, { user_id: 1, date_key: '2026-12-01' },
  ];
  const weeks = plan.__test.changesByWeek(1, '2026-11', days, model, /** @type {any} */ (overrides));
  assert.deepEqual(weeks.map((week) => [week.from, week.to, week.changed.length]), [['2026-11-02', '2026-11-08', 2], ['2026-11-16', '2026-11-22', 1], ['2026-11-30', '2026-12-06', 1]], 'the week of Nov 30 shows Dec 1: label, tiles and revert cover the same seven days');
  assert.equal(weeks[0].days.length, 7);
});

test('the quick row offers the pattern types, then recent ones, then every absence', () => {
  const patterns = [{ id: 9, user_id: 1, is_active: 1, days: [{ position: 0, shift_type_id: 1 }, { position: 1, shift_type_id: 1 }] }];
  const overrides = [
    { user_id: 1, date_key: '2026-11-01', shift_type_id: 2, updated_at: '2026-11-20T10:00:00Z' }, { user_id: 1, date_key: '2026-11-09', shift_type_id: 3, updated_at: '2026-11-10T10:00:00Z' },
    { user_id: 2, date_key: '2026-11-10', shift_type_id: 4, updated_at: '2026-11-25T10:00:00Z' }, { user_id: 1, date_key: '2026-11-05', shift_type_id: null },
  ];
  assert.deepEqual(sheet.quickTypes(1, /** @type {any} */ ({ types: TYPES, patterns, overrides })).map((type) => type.id), [1, 2, 3, 5], '"recently used" is by when the day was entered, not by its date');
  assert.deepEqual(sheet.quickTypes(7, /** @type {any} */ ({ types: TYPES, patterns, overrides })).map((type) => type.id), [1, 2, 3, 4, 5], 'a new person gets the first types of the household');
});

test('the day sheet names the origin and offers the right footer action', () => {
  const pattern = { id: 9, user_id: 1, name: 'Early week', cycle_length: 7, is_active: 1, days: [] };
  setUp({ patterns: [pattern], overrides: [/** @type {any} */ ({ id: 5, user_id: 1, date_key: '2026-11-04', shift_type_id: 2 })] });
  const html = (/** @type {any} */ entries, date = '2026-11-03') => plain(sheet.daySheetHtml({ userId: 1, dateKey: date, entries }));
  const fromRotation = html([entry('2026-11-03', EARLY, 'pattern', { pattern_id: 9 })]);
  assert.match(fromRotation, /schedule\.day\.originRotation\{"name":"Early week"\}/);
  assert.doesNotMatch(fromRotation, /data-day-action="revert"/, 'nothing to revert on a rotation day');
  const changed = html([entry('2026-11-04', LATE)], '2026-11-04');
  assert.match(changed, /schedule\.day\.originChanged/);
  assert.match(changed, /data-day-action="revert"[^>]*>.*schedule\.mine\.backToRotation/s);
  setUp({ patterns: [], overrides: [/** @type {any} */ ({ id: 5, user_id: 1, date_key: '2026-11-04', shift_type_id: 2 })] });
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

test('the read-only sheet is the detail view: origin, shift with times, note, field values and extras - and nothing to change', () => {
  const pattern = { id: 9, user_id: 2, name: 'Early week', cycle_length: 7, is_active: 1, days: [] };
  setUp({ patterns: [pattern], overrides: [/** @type {any} */ ({ id: 5, user_id: 2, date_key: '2026-11-04', shift_type_id: 1 })], me: 1 });
  const type = { ...EARLY, fields: [{ id: 7, name: 'Ward' }] };
  const html = plain(sheet.daySheetHtml({
    userId: 2,
    dateKey: '2026-11-04',
    entries: [
      entry('2026-11-04', type, 'override', { user_id: 2, note: 'swap with Mia', field_values: { 7: '3B' } }),
      entry('2026-11-04', LATE, 'extra', { user_id: 2, extra_id: 3, note: 'on call' }),
    ],
  }));
  assert.match(html, /schedule\.day\.originChanged/, 'origin');
  assert.match(plain(sheet.daySheetHtml({ userId: 2, dateKey: '2026-11-06', entries: [entry('2026-11-06', EARLY, 'pattern', { user_id: 2, pattern_id: 9 })] })), /schedule\.day\.originRotationRead\{"name":"Early week"\}/, 'a viewer reads no "a change only applies to this day"');
  assert.match(html, /day-sheet__shift-time">calendar\.dayRangeLabel\{"from":"06:00","to":"14:00"\}/, 'the shift with its times');
  assert.match(html, /day-sheet__note">swap with Mia</, 'the note');
  assert.match(html, /day-sheet__tag">Ward: 3B</, 'the custom field values');
  assert.match(html, /day-sheet__extras/, 'extras');
  assert.match(html, /day-sheet__note">on call</, 'the extra shift note');
  assert.doesNotMatch(html, /data-day-action|btn--danger-outline|day-sheet__quick/, 'no quick row, no actions, no danger action');
  assert.match(html, /data-action="close-modal"/);
  const free = plain(sheet.daySheetHtml({ userId: 2, dateKey: '2026-11-06', entries: [entry('2026-11-06', null, 'pattern', { user_id: 2, pattern_id: 9 })] }));
  assert.match(free, /schedule\.day\.originRotationRead\{"name":"Early week"\}/);
  assert.doesNotMatch(free, /data-day-action/);
});

test('the shift card names the shift without repeating the code its tile already shows', () => {
  setUp();
  const html = sheet.daySheetHtml({ userId: 1, dateKey: '2026-11-03', entries: [entry('2026-11-03', EARLY)] });
  assert.match(html, /day-sheet__shift-name">Early</);
  assert.doesNotMatch(html, /day-sheet__shift-name">E \u00b7/);
});

// Endpruefung M5: die Zelle sagte "bis 08:00", das Blatt "Freier Tag". Das Blatt zeigt die Fortsetzung von gestern nach derselben Regel.
test('the day sheet shows what continues from yesterday: night and 24-h duty yes, a shift ending at midnight no', () => {
  setUp();
  const fromYesterday = (/** @type {any} */ type) => [entry('2026-11-13', type)];
  const html = (/** @type {any} */ previous) => sheet.daySheetHtml({ userId: 1, dateKey: '2026-11-14', entries: [], previous });
  assert.match(html(fromYesterday(DUTY)), /day-sheet__shift--cont/, '24-h duty continues');
  assert.match(html(fromYesterday(DUTY)), /schedule\.day\.continuesFrom/);
  assert.match(html(fromYesterday(DUTY)), /schedule\.mine\.until\{[^}]*08:00/, 'with its end');
  assert.match(html(fromYesterday(NIGHT)), /day-sheet__shift--cont/, 'a night continues');
  assert.doesNotMatch(html(fromYesterday(LATE)), /day-sheet__shift--cont/, 'ending at 00:00 is no continuation');
  assert.doesNotMatch(html(fromYesterday(EARLY)), /day-sheet__shift--cont/);
  assert.doesNotMatch(html([]), /day-sheet__shift--cont/);
});

// Endpruefung m4/m5: der Wochenstreifen zeigt auch die weiteren Eintraege eines Stundenplan-Tags, und was aus der Rotation kommt, ist ueberall
// zurueckgenommen (gestrichelt), auch im Tagesblatt und im Streifen von Einrichten.
test('the rotation strip keeps every entry of a timetable day; rotation shifts are dashed in the sheet and in Setup', () => {
  const pattern = { id: 9, user_id: 1, name: 'School', cycle_length: 7, is_active: 1, days: [{ position: 1, shift_type_id: 1 }, { position: 1, shift_type_id: 2 }] };
  setUp({ patterns: [pattern] });
  const rotation = plan.__test.rotationFor(1, shell.scheduleState().patterns, '2026-11-28');
  assert.deepEqual(/** @type {any} */ (rotation).also[1].map((/** @type {any} */ type) => type.id), [2], 'the second entry of day 2 is kept');
  assert.match(plan.__test.rotationCard(1), /mine-multi__plus">\+1</, 'the strip marks the extra entry');
  assert.match(plan.__test.rotationCard(1), /aria-label="[^"]*Early \+ [^"]*Late/, 'and names both');
  const fromPlan = sheet.daySheetHtml({ userId: 1, dateKey: '2026-11-04', entries: [entry('2026-11-04', EARLY, 'pattern')] });
  assert.match(fromPlan, /schedule-shift--tile schedule-shift--plan/, 'the sheet draws a rotation shift dashed');
  const entered = sheet.daySheetHtml({ userId: 1, dateKey: '2026-11-04', entries: [entry('2026-11-04', EARLY, 'override')] });
  assert.doesNotMatch(entered, /schedule-shift--plan/, 'an entered shift is solid');
  assert.match(shell.rotationStripHtml(pattern), /schedule-shift--plan/, 'Setup draws the rotation strip dashed');
});

// x2: die Gruppierung entscheidet, wie viele Zeilen Bearbeiten und Loeschen treffen - ein falscher Verbund loescht fremde Tage.
test('extraGroups(): consecutive identical days merge; a different note, type, offset, field value or a gap splits; same-day extras never merge', () => {
  const row = (/** @type {any} */ id, /** @type {any} */ dateKey, patch = {}) => ({ id, user_id: 7, date_key: dateKey, shift_type_id: 3, note: 'On call', reminder_offset_minutes: 60, field_values: { 1: 'R101' }, ...patch });
  const groups = (/** @type {any} */ rows) => sheet.__test.extraGroups(rows, []);
  assert.deepEqual(groups([row(1, '2027-03-01'), row(2, '2027-03-02'), row(3, '2027-03-03')]).map((g) => [g.from, g.to, g.ids]), [['2027-03-01', '2027-03-03', [1, 2, 3]]]);
  assert.equal(groups([row(1, '2027-03-01'), row(2, '2027-03-01')]).length, 2, 'two extras on one day are a split shift');
  assert.equal(groups([row(1, '2027-03-01'), row(2, '2027-03-02', { note: 'Other' })]).length, 2, 'a different note splits (it would delete the other note\'s days)');
  assert.equal(groups([row(1, '2027-03-01'), row(2, '2027-03-02', { shift_type_id: 4 })]).length, 2, 'a different type splits');
  assert.equal(groups([row(1, '2027-03-01'), row(2, '2027-03-02', { reminder_offset_minutes: 15 })]).length, 2, 'a different reminder offset splits');
  assert.equal(groups([row(1, '2027-03-01'), row(2, '2027-03-02', { field_values: { 1: 'R202' } })]).length, 2, 'different field values split');
  assert.equal(groups([row(1, '2027-03-01'), row(2, '2027-03-03')]).length, 2, 'a gap day splits');
  assert.equal(groups([row(1, '2027-03-01'), row(2, '2027-03-02', { user_id: 8 })]).length, 2, 'another person never merges');
});

// m2: die Tageszahl der Zelle steht in den Ziffern der Sprache, wie die Uhrzeit daneben.
test('the day number of a cell comes from the language numbering helper', () => {
  assert.match(scheduleSource('mine-plan'), /mine-day__num">' \+ esc\(dayNumberText\(date\.getDate\(\)\)\)/);
});

// P1a: Mein Plans Rotationsstreifen folgt der EINEN Regel (rotationOn): bei zwei gueltigen Plaenen gewinnt der juengere Beginn.
test('the rotation card follows the shared lookup: of two valid plans the newer start wins', () => {
  const plan1 = { id: 1, user_id: 1, name: 'Old', cycle_length: 7, is_active: 1, valid_from: '2026-01-01', valid_until: null, anchor_date: '2026-11-02', days: [{ position: 0, shift_type_id: 1 }] };
  const plan2 = { ...plan1, id: 2, name: 'New', valid_from: '2026-11-01', days: [{ position: 0, shift_type_id: 2 }] };
  setUp({ patterns: [plan1, plan2] });
  const rotation = plan.__test.rotationFor(1, shell.scheduleState().patterns, '2026-11-28');
  assert.equal(/** @type {any} */ (rotation).pattern.id, 2);
  assert.equal(/** @type {any} */ (rotation).strip[0].id, 2);
});

test('a foreign person is read-only: no quick row, no revert, only Close', () => {
  setUp({ overrides: [/** @type {any} */ ({ id: 5, user_id: 2, date_key: '2026-11-04', shift_type_id: 2 })], me: 1 });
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

function stubWrites({ failPut = null } = {}) {
  const /** @type {any[]} */ writes = [];
  let /** @type {any} */ undo = null;
  /** @type {any} */ (globalThis).__apiStub = /** @type {any} */ ({
    put: async (/** @type {any} */ path, /** @type {any} */ body) => {
      writes.push({ path, body });
      if (/** @type {any} */ (failPut)?.(path, body)) throw new Error('boom');
      return { data: { written: 1, cleared: 0 } };
    },
  });
  globalThis.window = /** @type {any} */ ({ yuvomi: /** @type {any} */ ({ showToast: (/** @type {any} */ message, /** @type {any} */ type, /** @type {any} */ duration, /** @type {any} */ action) => { undo = typeof action === 'function' ? action : action?.onClick; return true; } }) });
  return { writes, undo: () => undo };
}
const done = () => { delete /** @type {any} */ (globalThis).__apiStub; delete /** @type {any} */ (globalThis).window; };
const refreshed = () => { const calls = { n: 0 }; /** @type {any} */ (calls).fn = async () => { calls.n += 1; }; return calls; };

// Endpruefung M2: Werte eines abgehaengten Feldes (hier 9) kehren nie zum Server zurueck, ein gescheiterter Tag bricht den Rest
// nicht ab, und "x von y" steht in EINEM Toast zusammen mit dem Fehler und einem gescheiterten Neuladen.
test('Undo drops values of detached fields, restores the other days after a failed one and reports once', async () => {
  const rows = [
    { id: 5, user_id: 1, date_key: '2026-11-04', shift_type_id: 3, note: null, field_values: { 7: '3B', 9: 'stale' } },
    { id: 6, user_id: 1, date_key: '2026-11-05', shift_type_id: 3, note: 'n', field_values: {} },
    { id: 7, user_id: 1, date_key: '2026-11-06', shift_type_id: 3, note: null, field_values: {} },
  ];
  setUp({ overrides: /** @type {any} */ (rows) });
  const { writes, undo } = stubWrites({ failPut: /** @type {any} */ ((/** @type {any} */ path) => path.endsWith('2026-11-05')) });
  const /** @type {any[]} */ toasts = [];
  try {
    await sheet.revertDays({ userId: 1, rows, refresh: async () => { throw new Error('offline'); }, ask: async () => true });
    const showToast = globalThis.window.yuvomi.showToast;
    globalThis.window.yuvomi.showToast = (message, type, duration, action) => { if (!action) toasts.push([message, type]); return showToast(message, type, duration, action); };
    await undo()();
    assert.deepEqual(writes.filter((w) => w.path.startsWith('/schedule/overrides/2')).map((w) => w.path), ['/schedule/overrides/2026-11-04', '/schedule/overrides/2026-11-05', '/schedule/overrides/2026-11-06'], 'the rest is restored after the failed day');
    assert.deepEqual(writes.find((w) => w.path.endsWith('2026-11-04')).body.field_values, { 7: '3B' }, 'the detached field 9 is not sent back');
    assert.equal(toasts.length, 1, 'ONE toast');
    assert.match(toasts[0][0], /schedule\.day\.restoredPartial\{[^}]*"restored":2[^}]*"total":3/, 'x of y');
    assert.match(toasts[0][0], /common\.savedReloadFailed/, 'with the failed reload in the same sentence');
  } finally { done(); }
});

const PREVIOUS = { id: 5, user_id: 1, date_key: '2026-11-04', shift_type_id: 3, note: 'swap with Mia', field_values: { 7: '3B', 8: 'x' } };

test('one tap on a rotation day writes one bulk day; Undo clears it again (the rotation is back)', async () => {
  setUp();
  const { writes, undo } = stubWrites();
  try {
    await sheet.changeDay({ userId: 1, dateKey: '2026-11-03', typeId: 2, refresh: async () => {} });
    assert.deepEqual(writes, [{ path: '/schedule/overrides/bulk', body: { user_id: 1, days: [{ date_key: '2026-11-03', shift_type_id: 2 }], clear: [] } }]);
    await undo()();
    assert.deepEqual(writes[1], { path: '/schedule/overrides/bulk', body: { user_id: 1, days: [], clear: ['2026-11-03'] } });
    assert.equal(writes.length, 2, 'a rotation day has nothing else to restore');
  } finally { done(); }
});

test('Undo on a day that had an override restores it EXACTLY: type, note and field values, via the single-day write', async () => {
  setUp({ overrides: [PREVIOUS, /** @type {any} */ ({ id: 6, user_id: 1, date_key: '2026-11-05', shift_type_id: null, note: null, field_values: {} })] });
  const { writes, undo } = stubWrites();
  try {
    await sheet.changeDay({ userId: 1, dateKey: '2026-11-04', typeId: null, refresh: async () => {} });
    assert.equal(writes[0].body.days[0].shift_type_id, null, 'one tap on "Frei" writes a null type');
    await undo()();
    assert.deepEqual(writes[1], { path: '/schedule/overrides/2026-11-04', body: { user_id: 1, shift_type_id: 3, note: 'swap with Mia', field_values: { 7: '3B', 8: 'x' } } });
    assert.equal(writes.length, 2, 'no bulk call: the bulk write would clear note and field values');
    await sheet.changeDay({ userId: 1, dateKey: '2026-11-05', typeId: 1, refresh: async () => {} });
    await undo()();
    assert.deepEqual(writes[3], { path: '/schedule/overrides/2026-11-05', body: { user_id: 1, shift_type_id: null, note: null, field_values: {} } }, 'a previous free override comes back as free, not as the rotation');
  } finally { done(); }
});

test('a failed reload keeps Undo: the app shows ONE feedback toast, so the error must not replace it', async () => {
  setUp();
  const { writes } = stubWrites();
  // Wie der echte Toast: hoechstens einer steht, ein neuer ersetzt den alten.
  let current = null;
  globalThis.window.yuvomi.showToast = (message, type, duration, action, { handle } = {}) => {
    current = { message, type, undo: typeof action === 'function' ? action : action?.onClick };
    const shown = current;
    if (handle) handle.setMessage = (/** @type {any} */ text) => { shown.message = text; };
    return true;
  };
  try {
    await sheet.changeDay({ userId: 1, dateKey: '2026-11-03', typeId: 2, refresh: async () => { throw new Error('reload failed'); } });
    assert.equal(writes.length, 1);
    assert.equal(typeof /** @type {any} */ (current)?.undo, 'function', 'the toast that stands still carries Undo');
    assert.notEqual(/** @type {any} */ (current).type, 'danger', 'no error toast replaced it');
    assert.match(/** @type {any} */ (current).message, /schedule\.day\.changed/, 'the Undo text is still the action');
    assert.ok(/** @type {any} */ (current).message.length > /** @type {any} */ (current).message.indexOf('}') + 1, 'and carries the error sentence after it');
    await /** @type {any} */ (current).undo();
    assert.equal(writes.length, 2, 'Undo still works after the failed reload');
  } finally { done(); }
});

test('a failed write shows nothing as saved and offers no Undo', async () => {
  setUp();
  let offered = false;
  /** @type {any} */ (globalThis).__apiStub = /** @type {any} */ ({ put: async () => { throw new Error('boom'); } });
  globalThis.window = /** @type {any} */ ({ yuvomi: /** @type {any} */ ({ showToast: () => { offered = true; return true; } }) });
  try {
    await assert.rejects(sheet.changeDay({ userId: 1, dateKey: '2026-11-03', typeId: 2, refresh: async () => {} }), /boom/);
    assert.equal(offered, false);
  } finally { done(); }
});

test('"Back to rotation" on one day asks nothing and Undo restores note and field values; a week always asks', async () => {
  const pattern = { id: 9, user_id: 1, name: 'Early week', cycle_length: 7, is_active: 1, days: [] };
  setUp({ patterns: [pattern] });
  const rows = [PREVIOUS, { id: 6, user_id: 1, date_key: '2026-11-05', shift_type_id: null, note: null, field_values: {} }];
  const { writes, undo } = stubWrites();
  const reload = refreshed();
  try {
    let asked = 0;
    const ask = async (/** @type {any} */ title, /** @type {any} */ options) => { asked += 1; /** @type {any} */ (ask).last = options; return ask.answer; };
    assert.equal(await sheet.revertDays({ userId: 1, rows: [PREVIOUS], refresh: /** @type {any} */ (reload).fn, ask }), true);
    assert.equal(asked, 0, 'a single day: Undo instead of a question');
    assert.deepEqual(writes[0], { path: '/schedule/overrides/bulk', body: { user_id: 1, days: [], clear: ['2026-11-04'] } });
    await undo()();
    assert.deepEqual(writes[1], { path: '/schedule/overrides/2026-11-04', body: { user_id: 1, shift_type_id: 3, note: 'swap with Mia', field_values: { 7: '3B', 8: 'x' } } });

    ask.answer = false;
    assert.equal(await sheet.revertDays({ userId: 1, rows, confirm: true, detail: 'two days', refresh: /** @type {any} */ (reload).fn, ask }), false);
    assert.equal(asked, 1);
    assert.equal(/** @type {any} */ (ask).last.detail, 'two days', 'the question names how many days it touches');
    assert.equal(writes.length, 2, 'declined: nothing written');
    ask.answer = true;
    assert.equal(await sheet.revertDays({ userId: 1, rows, confirm: true, refresh: /** @type {any} */ (reload).fn, ask }), true);
    assert.deepEqual(writes[2].body, { user_id: 1, days: [], clear: ['2026-11-04', '2026-11-05'] });
    await undo()();
    assert.deepEqual(writes.slice(3).map((write) => write.path), ['/schedule/overrides/2026-11-04', '/schedule/overrides/2026-11-05']);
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
