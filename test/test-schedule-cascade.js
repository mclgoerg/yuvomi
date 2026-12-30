/**
 * Tests: der Schichtplan, gemessen an der Kaskade des gezeichneten Markups (R8, Phase 4).
 * Modul: public/styles/schedule*.css (samt typography.css) an den Abzuegen des
 *        Seiten-Golden-Masters und, wo kein Abzug den Stand traegt, an der Seite aus test/schedule-harness.js
 *
 * WARUM: Diese Zusagen standen als Regex auf Regeltext in test-schedule.js. Eine Regel galt dort als
 * eingehalten, wenn sie im Blatt STAND; ob sie das gezeichnete Element trifft und gewinnt, blieb offen.
 * Das Verhalten der Seite messen test-schedule-page.js und test-schedule-dialogs.js.
 *
 * GRENZE: kein Layout. Gerechnet wird nur, was sich aus einer Breite und den geltenden Laengen ergibt.
 *
 * Ausfuehren: node --loader ./test/test-browser-loader.mjs --test test/test-schedule-cascade.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appCss, live, masters, one, snapshot, within } from './drawn-app.js';
import { DESKTOP, PHONE, at, elementOf, parseHtml, px, sheet } from './css-cascade.js';
import { scheduleDoor as __test } from './schedule-door.js';
import { shiftTypeRow, withSchedule } from './schedule-harness.js';

/** @typedef {Awaited<ReturnType<typeof masters>>[number]} Master */
/** @typedef {typeof PHONE} Env */
const ALL = await masters((/** @type {string} */ state) => state.startsWith('admin'));
/** @param {string} page @param {string} state @returns {Master} */
const master = (page, state) => {
  const m = ALL.find((x) => x.page === page && x.state === state);
  if (!m) throw new Error(`kein Abzug ${page}/${state}`);
  return m;
};
const MINE = master('schedule', 'admin-mine');
const WEEK = master('schedule', 'admin-week');
const SETUP = master('schedule', 'admin-setup');
const STATISTICS = master('schedule', 'admin-statistics');
const CSS = appCss(WEEK.sheet);
/** Die Abzuege aendern sich nicht: die Kaskade merkt sich ihre Antworten. Wer am Baum dreht, nimmt `live()`. */
const STILL = snapshot();
/**
 * Der geltende Wert am Element. `containers` sagt, wie breit die benannten Container sind.
 * @param {any} el @param {string} prop @param {Env} [base]
 * @param {{ css?: typeof CSS, containers?: Record<string, number | null>, state?: any, pseudo?: string }} [more]
 */
const read = (el, prop, base = DESKTOP, { css = CSS, containers, state = STILL, pseudo } = {}) =>
  css.value(el, prop, { env: within(css, base, containers), state, pseudo });
/** @param {any} el @param {string} prop @param {Env} [base] @param {Parameters<typeof read>[3]} [more] */
const shown = (el, prop, base, more) => read(el, prop, base, { state: live(), ...more });
/** `live()`, das `:empty` an diesem Element vom Baum beantworten laesst (Text zaehlt, die Marken von lit nicht). @param {any} el */
const emptiness = (el) => live(new Map([[el, new Set(el.matches(':empty') ? ['empty'] : [])]]));
const TABLET = at(DESKTOP, { width: 768 });
const PLAN = { '/schedule/patterns': { data: [{ id: 5, user_id: 1, name: 'W', cycle_length: 7, anchor_date: '2026-10-12', is_active: 1 }] }, '/schedule/patterns/5/days': { data: [] } };

// ------------------------------------------------------------------
// Haushalt und Geruest
// ------------------------------------------------------------------

test('R22 D6: der Tageskopf des Haushalts sieht aus wie in der Kalender-Woche', () => {
  const calendar = master('calendar', 'admin-week');
  const css = appCss(calendar.sheet);
  /** @type {Array<[string, string[]]>} */
  const parts = [
    ['.week-view__day-num', ['font-size', 'font-weight']],
    ['.week-view__day-num--today', ['background-color', 'color', 'border-radius', 'display']],
  ];
  for (const env of [PHONE, DESKTOP]) {
    for (const [sel, props] of parts) {
      const ours = WEEK.root.querySelector(sel);
      const theirs = calendar.root.querySelector(sel);
      assert.ok(ours && theirs, `Vorbedingung: beide Wochen zeichnen ${sel}`);
      const values = props.map((prop) => read(theirs, prop, env, { css }));
      assert.ok(values.every((v) => v != null), `Vorbedingung: ${sel} traegt im Kalender jede Eigenschaft: ${values}`);
      assert.deepEqual(props.map((prop) => read(ours, prop, env)), values, `${sel} bei ${env.viewport}px`);
    }
  }
});

// Die Stundenachse gehoert dem Kalender; der Schichtplan zeichnet keine mehr,
// der Waechter bleibt an der Kalender-Woche.
test('the hour axis stands closer to the grid on phones (#3821)', () => {
  const calendar = master('calendar', 'admin-week');
  const css = appCss(calendar.sheet);
  const slot = calendar.root.querySelector('.week-view__time-slot');
  const end = (/** @type {Env} */ env) => read(slot, 'padding-inline-end', env, { css });
  assert.equal(end(PHONE), read(slot, '--space-1', PHONE, { css }) ?? '4px');
  assert.notEqual(end(PHONE), end(DESKTOP));
});

test('R24 S7b: die Seite ist gedeckelt, jeder Reiter rollt in seinem Port', () => {
  for (const env of [PHONE, DESKTOP]) {
    const where = `${env.viewport}px`;
    const page = one(WEEK.root, '.schedule-page');
    assert.deepEqual([read(page, 'overflow', env), read(page, 'block-size', env)], ['hidden', '100%'], where);
    assert.equal(read(one(WEEK.root, '.schedule-body'), 'min-block-size', env), '0', `${where}: der Inhalt nimmt den Rest unter dem Kopf`);
    for (const m of [MINE, WEEK, SETUP, STATISTICS]) assert.equal(read(one(m.root, '.schedule-content'), 'overflow-y', env), 'auto', `${where} ${m.state}`);
    const margin = read(one(WEEK.root, '.schedule-toolbar'), 'margin-block-end', env);
    assert.ok(margin == null || px(margin) >= 0, `${where}: der Inhalt rueckt unter den Kopf (${margin})`);
  }
});

test('ein leerer Warnungs-Slot nimmt keine Zeile, ein gefuellter schon', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/setup' }, async ({ container }) => {
    const slot = one(container, '.schedule-today-slot');
    for (const env of [PHONE, DESKTOP]) assert.equal(shown(slot, 'display', env, { state: emptiness(slot) }), 'none', 'ohne Warnung');
    slot.insertAdjacentHTML('beforeend', '<p>x</p>');
    for (const env of [PHONE, DESKTOP]) assert.notEqual(shown(slot, 'display', env, { state: emptiness(slot) }), 'none', 'mit Warnung');
  });
});

test('der Feiertag des Haushalts traegt den Punkt in seiner Farbe und keine Kante', async () => {
  const holiday = { name: 'Tag X', color: '#16A34A', start_date: '2026-10-14', end_date: '2026-10-14' };
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/household', answers: { ...PLAN, '/calendar/holidays': { data: [holiday] } } }, async ({ container }) => {
    const row = one(container, '.schedule-household__holiday');
    assert.equal(shown(one(row, 'span'), 'background', DESKTOP, { pseudo: 'before' }), '#16A34A', 'der Punkt');
    assert.equal(shown(row, 'border-inline-start-width'), null, 'der Feiertag bleibt ohne Kante');
  });
});

// ------------------------------------------------------------------
// Kopf und Werkzeuge
// ------------------------------------------------------------------

test('R16/R22: mobil EINE Werkzeugzeile unter den Reitern, Heute liegt auf dem Wert, der Zeitraum wird nie gekuerzt (#4073)', async () => {
  const nav = one(WEEK.root, '.schedule-nav');
  const tabs = one(WEEK.root, '.schedule-tabs');
  const stepper = one(nav, '.schedule-overview__stepper');
  const label = one(stepper, '.schedule-overview__week-label');
  const reset = one(stepper, '.period-stepper__reset');
  for (const width of [320, 390, 767]) {
    const env = at(PHONE, { width });
    assert.deepEqual([read(nav, 'flex-grow', env), read(nav, 'flex-basis', env)], ['1', '100%'], `${width}px: eine ganze Zeile`);
    const bar = tabs.closest('.page-toolbar__bar') ?? tabs;
    assert.ok(Number(read(nav, 'order', env)) > Number(read(bar, 'order', env) ?? 0), `${width}px: hinter der Reiterleiste`);
    assert.deepEqual([read(reset, 'position', env), read(reset, 'color', env)], ['absolute', 'transparent'], `${width}px: Heute liegt auf dem Wert`);
    assert.equal(read(stepper, 'min-width', env), '0', `${width}px: der Zeitraum darf schrumpfen`);
    assert.notEqual(read(label, 'min-inline-size', env), '0', `${width}px: der Wert behaelt ein Mindestmass`);
    // Er misst sich an seinem Text (keine Basis 0, keine Eindaemmung): passt er nicht neben die Werkzeuge, bricht die Zeile.
    assert.deepEqual([read(nav, 'flex-wrap', env), read(stepper, 'flex-basis', env), read(stepper, 'contain', env), read(label, 'flex-basis', env)], ['wrap', 'auto', null, 'auto'], `${width}px`);
    assert.deepEqual([read(label, 'text-overflow', env), read(label, 'overflow', env), read(label, 'white-space', env)], [null, null, 'normal'], `${width}px`);
    const tools = one(nav, '.schedule-overview__tools');
    assert.deepEqual([read(tools, 'display', env), tools.children.length], ['flex', 2], `${width}px: Raster | Leisten und Personen bleiben beieinander`);
  }
  for (const env of [PHONE, DESKTOP]) assert.equal(read(one(WEEK.root, '.schedule-household'), 'grid-template-columns', env), 'minmax(0, 1fr)', 'die Sektion waechst nicht mit ihrem Inhalt');
  for (const env of [TABLET, DESKTOP]) assert.deepEqual([read(one(nav, '.schedule-overview__tools'), 'display', env), read(label, 'white-space', env)], ['contents', 'nowrap'], 'ab 768px steht alles in der Titelzeile');
  assert.notEqual(read(nav, 'flex-basis', TABLET), '100%', 'ab 768px teilt der Zeitraum die Zeile mit dem Titel');
  const wide = at(DESKTOP, { width: 1440 });
  assert.deepEqual([px(read(label, 'font-size', wide)), read(label, 'font-weight', wide)], [16, '600'], 'ab 1440px der Zeitraum 16 halbfett wie im Budget (G1-Schichtplan-P3-3)');
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/setup' }, async ({ container }) => {
    const empty = one(container, '.schedule-nav');
    for (const env of [PHONE, DESKTOP]) assert.equal(shown(empty, 'display', env, { state: emptiness(empty) }), 'none', 'Einrichten hat keine Werkzeuge: der leere Slot oeffnet keine Zeile');
  });
});

test('My plan on phones: the period is never cut, Today lies on the value (#4105)', () => {
  const stepper = one(MINE.root, '.mine-stepper');
  const label = one(stepper, '.mine-stepper__label');
  const reset = one(stepper, '.period-stepper__reset');
  for (const width of [320, 390, 767]) {
    const env = at(PHONE, { width });
    assert.deepEqual([read(label, 'text-overflow', env), read(label, 'overflow', env), read(label, 'white-space', env)], [null, null, 'normal'], `${width}px`);
    // As a column of its own the button took the room of the period, even while hidden.
    assert.deepEqual([read(reset, 'position', env), read(reset, 'color', env)], ['absolute', 'transparent'], `${width}px: Today lies on the value`);
  }
  assert.equal(read(label, 'white-space', DESKTOP), 'nowrap');
  assert.notEqual(read(reset, 'position', DESKTOP), 'absolute');
});

// ------------------------------------------------------------------
// Einrichten
// ------------------------------------------------------------------

test('R24 G1-Schichtplan-P3-2: das Gruppenlabel der Schichtarten ist klein, keine zweite Abschnittsstufe', () => {
  const group = one(SETUP.root, '.schedule-type-group__title');
  const heading = one(SETUP.root, '.schedule-library__head').querySelector('h2');
  for (const env of [PHONE, DESKTOP]) {
    assert.equal(px(read(group, 'font-size', env)), 12);
    assert.ok(px(read(heading, 'font-size', env)) > 12, 'der Abschnittstitel steht darueber');
  }
});

// ------------------------------------------------------------------
// Auswertung
// ------------------------------------------------------------------

test('R19: die Karten der Auswertung stehen oben, und in der Karte liegt keine zweite Flaeche', () => {
  const list = one(STATISTICS.root, '.schedule-stat-list');
  const card = /** @type {any} */ (list.closest('.schedule-stat-card'));
  for (const env of [PHONE, DESKTOP]) {
    assert.equal(read(card, 'align-content', env), 'start');
    for (const prop of ['background', 'background-color']) assert.equal(read(list, prop, env), null, 'keine Karte in der Karte');
    for (const side of ['inline-start', 'inline-end', 'block-start', 'block-end']) assert.equal(px(read(list, `padding-${side}`, env) ?? '0'), 0, side);
  }
});

test('im Druck der Auswertung fehlen Reiter, Werkzeuge und Knoepfe, die Zahlen bleiben', () => {
  const paper = /** @type {Env} */ ({ ...DESKTOP, print: true });
  for (const sel of ['.schedule-tabs', '.schedule-stat-mode', '.schedule-stat-people--content', '.schedule-stat-stepper > button', '.schedule-stat-card__head > .btn']) {
    const el = one(STATISTICS.root, sel);
    assert.equal(read(el, 'display', paper), 'none', `${sel} hat auf Papier keinen Zweck`);
    assert.notEqual(read(el, 'display', DESKTOP), 'none', `${sel} am Bildschirm`);
  }
  for (const sel of ['.schedule-stat-metrics', '.schedule-stat-list', '.schedule-stat-period']) {
    for (let el = STATISTICS.root.querySelector(sel); el; el = el.parentElement) assert.notEqual(read(el, 'display', paper), 'none', `${sel} steht auf dem Papier`);
  }
});

// ------------------------------------------------------------------
// Der Dialog einer Schichtart
// ------------------------------------------------------------------

// #3130: die Feldzeile einer Schichtart passt auf schmalen Schirmen nicht in
// eine Flex-Zeile (Griff + Name + Schalter + drei 48px-Knoepfe). Gemessen bei
// 360px brach die erste Fassung (`flex: 1 1 100%` am Namen) in VIER Zeilen:
// Griff allein, Name, Schalter + Pfeile, x allein. Jetzt zwei Zeilen: Griff +
// Name, darunter Schalter + Pfeile + x - in DOM- und damit Fokusreihenfolge.
// Ein komponenteninterner Umbruch ist eine Container-Query (DESIGN.md,
// Breakpoints), kein neuer Viewport-Breakpoint. Gefragt wird die Kaskade an
// der Zeile, die die echte shiftTypeFieldsEditor() schreibt (test/css-cascade.js),
// nicht die Schreibweise des Blatts: 302px ist die Liste im Dialog eines
// 360px-Telefons, 486px die im Desktop-Dialog.
test('#3130: die Feldzeile bricht per Container-Query in zwei Zeilen, Griff + Name oben', () => {
  const css = sheet('schedule-setup.css');
  const state = /** @type {{ customFields: Array<{ id: number, name: string }> }} */ (/** @type {unknown} */ (__test.scheduleState()));
  const savedFields = state.customFields;
  state.customFields = [{ id: 11, name: 'Station' }];
  try {
    const editor = parseHtml(__test.shiftTypeFieldsEditor({ id: 5, fields: [{ id: 11, name: 'Station', show_in_overlay: 1 }] }));
    const list = elementOf(editor, '.schedule-type-fields-rows');
    assert.equal(css.value(list, 'container-name', { env: PHONE }), 'schedule-type-fields', 'die Liste ist der benannte Container der Zeilen');
    assert.equal(css.value(list, 'container-type', { env: PHONE }), 'inline-size');
    const row = elementOf(list, '.schedule-type-field-row');
    // Die Raster-Platzierung unten ergibt nur mit genau diesen sechs Kindern in
    // dieser Reihenfolge zwei Reihen; ein siebtes Kind oeffnet eine dritte.
    assert.deepEqual(row.children.map((c) => c.getAttribute('data-direction') ?? c.getAttribute('data-action') ?? String(c.getAttribute('class')).split(' ').at(-1)),
      ['schedule-type-field-row__handle', 'schedule-type-field-row__name', 'schedule-type-field-row__overlay', 'up', 'down', 'remove-type-field'],
      'Griff, Name, Schalter, hoch, runter, entfernen');
    const phone = { env: { ...PHONE, containers: { 'schedule-type-fields': 302 } } };
    assert.equal(css.value(row, 'display', phone), 'grid', 'schmal ist die Zeile ein Raster');
    assert.equal(css.value(row, 'grid-template-columns', phone), 'auto 1fr auto auto auto', 'Spalten: Griff, Rest, drei Knoepfe');
    const name = elementOf(row, '.schedule-type-field-row__name');
    assert.deepEqual([css.value(name, 'grid-column-start', phone), css.value(name, 'grid-column-end', phone)], ['2', '-1'], 'der Name nimmt die erste Reihe neben dem Griff');
    const overlay = elementOf(row, '.schedule-type-field-row__overlay');
    assert.deepEqual([css.value(overlay, 'grid-column-start', phone), css.value(overlay, 'grid-column-end', phone)], ['1', '3'], 'der Schalter beginnt die zweite Reihe, die Knoepfe folgen');
    const desktop = { env: { ...DESKTOP, containers: { 'schedule-type-fields': 486 } } };
    assert.notEqual(css.value(row, 'display', desktop), 'grid', 'der Desktop-Dialog bleibt einzeilig');
    // Kein Viewport-Breakpoint: ein schmales Fenster allein macht noch kein Raster.
    assert.notEqual(css.value(row, 'display', { env: { ...PHONE, viewport: 320, containers: { 'schedule-type-fields': 486 } } }), 'grid', 'nur die Breite der Liste schaltet um, nicht die des Fensters');
  } finally {
    state.customFields = savedFields;
  }
});

// #3130, Folge: DIE SCHWELLE. Die Desktop-Liste hat 486px, mit einer 17px-
// Scrollbar im Dialogkoerper 469px - bei 16px Grundschrift bleibt die Zeile
// dort einzeilig; 30rem (480px) kippte sie in zwei Zeilen. Griff, Schalter
// samt Label, drei Knoepfe und Abstaende brauchen einzeilig 391px bei 16px
// Grundschrift, 398px bei 17px, 405px bei 18px (fr, Maus; Touch 8px mehr;
// gemessen in Chrome, nicht hier). Die Schwelle hat darum einen px-Teil fuer
// 16px und einen rem-Teil, der mit der Grundschrift waechst (schedule-setup.css);
// ab 18px steht der Name im Desktop-Dialog in eigener Zeile, darunter blieben
// ihm 38 bis 81px. `rem` in der Umgebung rechnet die Query-Laengen mit dieser
// Grundschrift (test/css-cascade.js). Eine Container-Query fragt die Breite
// der Liste, nicht das Fenster: DESKTOP steht hier nur als Umgebung. Ob der
// Name wirklich in seinen Kasten passt, misst
// test/test-schedule-field-row-browser.js im Browser.
test('#3130: die Feldzeile bleibt im Desktop-Dialog bei 16px Grundschrift einzeilig und bricht, bevor der Name zu schmal wird', () => {
  const css = sheet('schedule-setup.css');
  const state = /** @type {{ customFields: Array<{ id: number, name: string }> }} */ (/** @type {unknown} */ (__test.scheduleState()));
  const savedFields = state.customFields;
  state.customFields = [{ id: 11, name: 'Station' }];
  try {
    const editor = parseHtml(__test.shiftTypeFieldsEditor({ id: 5, fields: [{ id: 11, name: 'Station', show_in_overlay: 1 }] }));
    const row = elementOf(editor, '.schedule-type-field-row');
    const at = (/** @type {number} */ width, /** @type {number} */ rem) => css.value(row, 'display', { env: { ...DESKTOP, rem, containers: { 'schedule-type-fields': width } } });
    assert.notEqual(at(469, 16), 'grid', '16px Grundschrift, Desktop-Dialog mit 17px-Scrollbar: einzeilig (78px fuer den Namen)');
    assert.equal(at(468, 16), 'grid', '16px, 468px: darunter liegen nur schmale Fenster und Telefone, zwei Zeilen');
    assert.notEqual(at(486, 17), 'grid', '17px, Desktop-Dialog: einzeilig (88px fuer den Namen)');
    assert.equal(at(476, 17), 'grid', '17px, 476px: der rem-Teil (28rem) kippt die Zeile');
    assert.equal(at(486, 18), 'grid', '18px, Desktop-Dialog: einzeilig blieben 81px (Touch 73px), der Name bekommt die eigene Zeile');
    assert.equal(at(486, 24), 'grid', '24px, Desktop-Dialog: einzeilig blieben 43px, ohne rem-Teil liefe der Name in den Schalter');
  } finally {
    state.customFields = savedFields;
  }
});
