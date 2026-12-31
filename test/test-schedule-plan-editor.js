/**
 * Modul: Plan-Editor - Speichern, Abbrechen, Konflikt, Ruecknahme und Doppeltipp der Plan-Seiten.
 * Zweck: Gemessen wird, was ein Tipp an die API schickt und was mit der Eingabe geschieht: die Revision, die Frage
 *        "ab wann", der 409 (nichts geht verloren, fremde Aenderungen bleiben), die Ruecknahme und ein Schreiben
 *        je Zeit. Dazu die reinen Regeln des Zusammenfuehrens und des Stundenrasters.
 * Ausfuehren: npm run test:schedule-plan-editor
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withSchedule, deferred } from './schedule-harness.js';
import { settle } from './overview-harness/stage.js';

const model = await import('../public/pages/schedule/plan-model.ts');
const merge = await import('../public/pages/schedule/plan-merge.ts');
const guard = await import('../public/utils/leave-guard.ts');
const shell = () => import('../public/pages/schedule/index.ts');

// The first import of the page registers the shell's own navigation over the harness's: get that over with.
await withSchedule({ answers: {} }, () => {});

const item = (/** @type {Record<string, unknown>} */ over) => ({
  week_index: null, weekday: 1, date: null, period: null, start_time: '08:00', end_time: '16:00', subject_id: null,
  title: 'Office', label: null, room: null, teacher: null, color: null, ...over,
});
/** A running plan of own times, as GET /schedule/plans answers it. */
const plan = (/** @type {Record<string, unknown>} */ over = {}) => ({
  id: 5, revision: 3, series_id: 5, user_id: 1, name: 'Office', category: 'work', kind: 'times', weeks: 1,
  anchor_date: '2026-10-05', valid_from: null, valid_until: null, active: true, only_without_others: false,
  pause_school_holidays: false, pause_public_holidays: true, counts_as_work: true, periods: [], blocks: [],
  items: [item({ id: 31, weekday: 1 }), item({ id: 32, weekday: 2 })], ...over,
});

const conflict = (/** @type {any} */ current, series = [current]) => Object.assign(new Error('changed'), {
  status: 409, data: { reason: 'schedule_plan_changed', data: { plan: current, series } },
});

/** The editor opened on the stored plan, as after a tap in the list. */
async function editing(/** @type {any} */ options, /** @type {(page: any) => unknown} */ fn) {
  const { answers = {}, stored = plan(), ...rest } = options;
  // A phone: the sheets are dialogs.
  return withSchedule({ path: '/schedule/plans', width: 390, // a phone unless the case says otherwise
    answers: { '/schedule/plans': { data: [stored] }, '/schedule/subjects': { data: [] }, ...answers }, ...rest }, async (page) => {
    await settle(20);
    await page.tap('[data-action="plan-open"]');
    await settle(20);
    assert.equal(page.navigated.at(-1), '/schedule/plan');
    await (await shell()).update({ path: '/schedule/plan' });
    await settle(20);
    await fn(page);
  });
}

const nameField = (/** @type {any} */ page) => page.container.querySelector('[name="plan-name"]');
async function rename(/** @type {any} */ page, /** @type {string} */ value) {
  const input = nameField(page);
  input.value = value;
  input.dispatchEvent(new globalThis.Event('change', { bubbles: true }));
  await settle(10);
}
/** Changes the end of the first appointment through its sheet. */
async function endAt(/** @type {any} */ page, /** @type {string} */ value) {
  await page.tap('[data-action="plan-item"][data-index="0"]');
  await page.dialog();
  page.doc.querySelector('.sv-panel [name="end"]').value = value;
  await page.tap('[data-panel="apply"]');
}
const writes = (/** @type {any} */ page) => page.bodies.map((/** @type {any[]} */ [method, path]) => `${method} ${path}`);

test('a saved plan sends the revision it read; a second tap while it writes sends nothing', async () => {
  const answer = deferred();
  await editing({ write: () => answer.promise }, async (page) => {
    await rename(page, 'Studio');
    await page.tap('[data-action="plan-done"]');
    await page.tap('[data-action="plan-done"]');
    assert.deepEqual(writes(page), ['PUT /schedule/plans/5']);
    assert.equal(page.bodies[0][2].revision, 3);
    assert.equal(page.bodies[0][2].name, 'Studio');
    assert.deepEqual(page.bodies[0][2].items.map((/** @type {any} */ i) => i.id), [31, 32], 'an item without its id would be deleted');
    answer.resolve({ data: plan({ name: 'Studio', revision: 4 }), ended_plan: null, dropped_day_changes: 0 });
    await settle(30);
    assert.equal(page.navigated.at(-1), '/schedule/plans');
  });
});

test('leaving with changes asks, and "no" keeps them; unchanged, nothing is asked or written', async () => {
  await editing({ confirm: false }, async () => {
    assert.equal(await guard.mayLeave('/calendar'), true, 'nothing to lose yet');
  });
  await editing({ confirm: false }, async (page) => {
    await rename(page, 'Studio');
    const before = page.navigated.length;
    await page.tap('[data-action="plan-cancel"]');
    assert.equal(page.confirms.length, 1);
    assert.equal(page.navigated.length, before, 'stays');
    assert.equal(await guard.mayLeave('/calendar'), false, 'every other way out asks too');
    assert.equal(nameField(page).value, 'Studio');
  });
  await editing({}, async (page) => {
    await page.tap('[data-action="plan-done"]');
    assert.equal(page.confirms.length, 0);
    assert.deepEqual(writes(page), []);
    assert.equal(page.navigated.at(-1), '/schedule/plans');
  });
});

test('a 409 keeps the input, shows both changes, and applying mine leaves theirs standing', async () => {
  const theirs = plan({ revision: 7, items: [item({ id: 31, weekday: 1, room: 'B2' }), item({ id: 32, weekday: 2 }), item({ id: 40, weekday: 3 })] });
  let calls = 0;
  const write = () => {
    calls += 1;
    if (calls === 1) throw conflict(theirs);
    return { data: { ...theirs, name: 'Studio', revision: 8 }, ended_plan: null, dropped_day_changes: 0 };
  };
  await editing({ write }, async (page) => {
    await rename(page, 'Studio');
    await page.tap('[data-action="plan-done"]');
    const sheet = await page.dialog();
    assert.match(sheet.textContent, /schedule\.plans\.theirChanges/);
    assert.match(sheet.textContent, /schedule\.plans\.myChanges/);
    assert.match(sheet.textContent, /B2/);
    await page.tap('[data-panel="back"]');
    assert.equal(nameField(page).value, 'Studio', 'closing the question loses nothing');
    assert.equal(calls, 1);
    calls = 0;
    await page.tap('[data-action="plan-done"]');
    await page.dialog();
    await page.tap('[data-panel="mine"]');
    const sent = page.bodies.at(-1)[2];
    assert.equal(sent.revision, 7);
    assert.equal(sent.name, 'Studio');
    assert.deepEqual(sent.items.map((/** @type {any} */ i) => [i.id, i.room ?? null]), [[31, 'B2'], [32, null], [40, null]], 'their lesson and room survive');
  });
});

test('a change to the times of a running plan asks from when; undoing the split says what it loses and restores', async () => {
  const made = plan({ id: 9, revision: 1, valid_from: '2026-10-12' });
  const ended = plan({ revision: 4, valid_until: '2026-10-11' });
  const write = (/** @type {string} */ method, /** @type {string} */ path, /** @type {any} */ body) =>
    (body?.effective_from ? { data: made, ended_plan: ended, dropped_day_changes: 0 } : { data: {} });
  await editing({ write }, async (page) => {
    await endAt(page, '14:00');
    await page.tap('[data-action="plan-done"]');
    await page.dialog();
    assert.deepEqual(writes(page), [], 'nothing before the answer');
    await page.tap('[data-panel="from"][data-from="2026-10-12"]');
    assert.equal(page.bodies[0][2].effective_from, '2026-10-12');
    const [message, , , undo] = page.toasts.at(-1);
    assert.match(String(message), /schedule\.plans\.savedFrom/, 'the offer names the loss');
    await undo();
    await settle(20);
    assert.deepEqual(writes(page).slice(1), ['DELETE /schedule/plans/9?revision=1', 'PUT /schedule/plans/5']);
    assert.deepEqual(page.bodies.at(-1)[2], { revision: 4, valid_until: null });
  });
});

test('mergePlan: only what both changed is decided for mine', () => {
  const before = plan();
  const current = plan({ revision: 4, name: 'Theirs', counts_as_work: false, items: [item({ id: 31, weekday: 1, room: 'B2' }), item({ id: 33, weekday: 4 })] });
  const draft = plan({ name: 'Mine', items: [item({ id: 31, weekday: 1 }), item({ id: 32, weekday: 2, end_time: '12:00' }), item({ weekday: 4, title: 'Lab' })] });
  const out = merge.mergePlan(/** @type {any} */ (before), /** @type {any} */ (current), /** @type {any} */ (draft));
  assert.equal(out.name, 'Mine');
  assert.equal(out.counts_as_work, false, 'their switch stays');
  assert.equal(out.revision, 4);
  assert.deepEqual(out.items.map((i) => [i.id, i.title, i.room, i.end_time]), [
    [31, 'Office', 'B2', '16:00'],
    [undefined, 'Office', null, '12:00'],
    [undefined, 'Lab', null, '16:00'],
  ], 'what they removed and I changed comes back; my new lesson replaces theirs in the same place');
});

test('the lesson grid: another subject takes its own room; a single week splits off and keeps the id', () => {
  const grid = plan({ kind: 'timetable', weeks: 2, items: [item({ id: 31, start_time: null, end_time: null, period: 1, title: null, subject_id: 1, room: 'Aula' })] });
  const out = model.setCell(/** @type {any} */ (grid), 1, 1, 1, 2);
  assert.deepEqual(out.items.map((i) => [i.id, i.week_index, i.subject_id, i.room]), [[31, 0, 1, 'Aula'], [undefined, 1, 2, null]]);
  assert.deepEqual(model.setCell(out, 0, 1, 1, null).items.map((i) => i.week_index), [1]);
});

test('a pause without holidays in the household says so and links to the setting', async () => {
  await editing({}, async (page) => {
    assert.ok(page.container.querySelector('[data-action="plan-holiday-settings"]'));
  });
  await editing({ answers: { '/preferences': { data: { holiday_country: 'DE', holiday_show_public: true } } } }, async (page) => {
    assert.equal(page.container.querySelector('[data-action="plan-holiday-settings"]'), null);
  });
});

test('in the column, the next cell takes over the picker: it is not left empty', async () => {
  const stored = plan({ kind: 'timetable', periods: [{ number: 1, start_time: '08:00', end_time: '08:45' }], items: [] });
  const subjects = { data: [{ id: 1, user_id: 1, name: 'Maths', short_name: null, room: 'R1', teacher: null, color: null }] };
  await editing({ stored, width: 1440, answers: { '/schedule/subjects': subjects } }, async (page) => {
    await page.tap('[data-action="plan-cell"][data-day="1"]');
    await page.tap('[data-action="plan-cell"][data-day="2"]');
    const column = page.container.querySelector('.sv-rail');
    assert.ok(column.querySelector('[data-panel="subject"][data-id="1"]'), 'the picker of the second cell is drawn');
    await page.tap('[data-panel="subject"][data-id="1"]');
    assert.equal(page.container.querySelector('[data-action="plan-cell"][data-day="2"]').getAttribute('aria-pressed'), 'true');
    assert.match(page.container.querySelector('[data-action="plan-cell"][data-day="2"]').textContent, /Maths/);
  });
});
