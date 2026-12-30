/**
 * Modul: Der Schichtplan als Programm (Phase 4, Schichtplan PR 3).
 * Zweck: Die echte `render()` aus public/pages/schedule/index.ts zeichnet in den
 *        Baum aus test/fake-dom.js (test/schedule-harness.js). Gemessen wird,
 *        was die Seite tut, nicht wie ihr Quelltext aussieht.
 * Ausfuehren: npm run test:schedule-page
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withSchedule, shiftTypeRow, deferred, settle } from './schedule-harness.js';
import { stylesheet, hasState, at as fenster, DESKTOP, PHONE } from './css-cascade.js';

/**
 * Das erste Element unter `root`, das `selector` trifft - Pflicht.
 * @param {any} root
 * @param {string} selector
 * @returns {any}
 */
const at = (root, selector) => {
  const el = root.querySelector(selector);
  assert.ok(Boolean(el), `${selector} steht`);
  return el;
};

const PEOPLE = [{ id: 1, display_name: 'Admin' }, { id: 2, display_name: 'Bea' }];
// Ein Plan, damit der Haushalt sein Raster zeigt statt des Leerzustands "noch kein Plan".
const PLAN = { '/schedule/patterns': { data: [{ id: 5, user_id: 1, name: 'W', cycle_length: 7, anchor_date: '2026-10-12', is_active: 1 }] }, '/schedule/patterns/5/days': { data: [] } };
const index = () => import('../public/pages/schedule/index.ts');
/** @param {any} page @param {string} path */
const go = async (page, path) => { await (await index()).update({ path }); await settle(30); };

// Der FAB haengt vor dem Laden des Reiters an der Seite (createPageFab
// zeichnet sein Plus selbst, #3415). Haelt die Uebersicht ihre Ladung fest, darf er
// in der Zwischenzeit kein leerer Knopf sein - Schichtplan PR 2c, Befund der
// Koordination an #3374.
test('der FAB traegt sein Plus schon, waehrend der Reiter noch laedt', async () => {
  const holidays = deferred();
  await withSchedule({
    types: [shiftTypeRow()],
    path: '/schedule/household',
    answers: { ...PLAN, '/calendar/holidays': () => holidays.promise },
    waitForRender: false,
  }, async (page) => {
    try {
      await settle(20);
      assert.ok(page.asked.some((p) => p.startsWith('/calendar/holidays')), 'der Haushalt laedt gerade');
      const fab = at(page.container, '#schedule-fab');
      assert.equal(Boolean(fab.querySelector('i[data-lucide]')), false, `kein unverwandelter Platzhalter im FAB: ${fab.outerHTML}`);
      assert.ok(Boolean(fab.querySelector('svg.lucide-plus')), 'das Plus steht im FAB');
    } finally {
      // Die Ladung freigeben, auch wenn ein Assert fiel: sonst haengt render().
      holidays.resolve({ data: [] });
      await page.rendered;
    }
    await settle(20);
    assert.ok(Boolean(at(page.container, '#schedule-fab').querySelector('svg.lucide-plus')), 'und nach dem Laden ebenso');
  });
});

/** Die Reiter der Seite: Id, aktiv, sichtbar, Ziel. @param {any} container */
const tabsOf = (container) => [...container.querySelectorAll('.schedule-tabs [role="tab"]')].map((b) => ({
  id: b.dataset.tabId, selected: b.getAttribute('aria-selected') === 'true', hidden: Boolean(b.hidden), controls: b.getAttribute('aria-controls'),
}));
/** @param {any} container */
const activeTab = (container) => tabsOf(container).find((tab) => tab.selected)?.id;

// DER PLAN ZUERST: die nackte Wurzel oeffnet "Mein Plan", auch in einem leeren
// Haushalt, und bekommt die Adresse ihres Reiters (S-10). Kein Reiter wird
// versteckt.
test('die nackte Wurzel startet auf Mein Plan und schreibt die Adresse des Reiters', async () => {
  for (const types of [[], [shiftTypeRow()]]) {
    await withSchedule({ types }, async (page) => {
      assert.equal(activeTab(page.container), 'mine');
      assert.equal(page.stage.window.location.pathname, '/schedule/mine', 'die Wurzel wird zur Adresse des Reiters');
      assert.ok(tabsOf(page.container).every((tab) => !tab.hidden), 'alle Reiter sichtbar');
    });
  }
});

// S-10: ein ausdruecklicher Deep Link gewinnt immer; die alten Adressen zeigen
// ihren Nachfolger.
test('ein Deep Link auf einen Reiter gewinnt, alte Adressen zeigen ihren Reiter', async () => {
  for (const [path, tab] of [['/schedule/household', 'household'], ['/schedule/setup', 'setup'], ['/schedule/overview', 'household'], ['/schedule/shifts', 'setup'], ['/schedule/patterns', 'mine']]) {
    await withSchedule({ types: [], path }, async (page) => {
      assert.equal(activeTab(page.container), tab, path);
      assert.equal(page.stage.window.location.pathname, `/schedule/${tab}`, path);
    });
  }
});

// #3563: die Seite wartet auf ihre Antworten, die Person ist inzwischen
// weitergegangen - dann gehoert die Adresse der naechsten Seite, gleich ob die
// Ladung gelingt oder scheitert.
test('eine waehrend des Ladens verlassene Seite schreibt die naechste Adresse nicht um', async () => {
  for (const fails of [false, true]) {
    const types = deferred();
    await withSchedule({ answers: { '/schedule/shift-types': () => types.promise }, waitForRender: false }, async (page) => {
      await settle(20);
      for (const loc of [page.stage.window.location, globalThis.location]) { loc.pathname = '/budget'; loc.href = 'http://localhost/budget'; }
      if (fails) types.reject(Object.assign(new Error('boom'), { status: 500 }));
      else types.resolve({ data: [] });
      await page.rendered;
      await settle(20);
      assert.equal(page.stage.window.location.pathname, '/budget', fails ? 'mit Ladefehler' : 'mit Daten');
    });
  }
});

// R17/E1: die Reihenfolge der Reiter; Review zu #1099: das Panel traegt die
// ARIA-Verdrahtung wie #budget-body. Der Warnungs-Slot steht vor dem Panel,
// nicht darin - ein Reiterwechsel baut nur das Panel neu.
test('vier Reiter in fester Reihenfolge steuern ein Panel, der Warnungs-Slot steht davor', async () => {
  await withSchedule({ types: [shiftTypeRow()] }, async (page) => {
    assert.deepEqual(tabsOf(page.container).map((tab) => tab.id), ['mine', 'household', 'statistics', 'setup']);
    assert.ok(tabsOf(page.container).every((tab) => tab.controls === 'schedule-body'), 'jeder Reiter zeigt auf das Panel');
    const body = at(page.container, '#schedule-body');
    assert.equal(body.getAttribute('role'), 'tabpanel');
    assert.equal(body.getAttribute('tabindex'), '0');
    const slot = at(page.container, '.schedule-page > .schedule-today-slot');
    assert.ok(slot.nextElementSibling === body, 'der Slot steht direkt vor dem Panel');
    assert.equal(Boolean(body.querySelector('.schedule-today-slot')), false, 'nie im Panel');
  });
});

// S-10: ein Reiterklick bestellt die Navigation beim Router (Adresse und
// Verlaufseintrag), er schaltet nicht selbst um. Der Router ruft update()
// mit dem Pfad, und erst das wechselt den Reiter.
test('ein Reiterklick navigiert ueber den Router, update() wechselt dann den Reiter', async () => {
  await withSchedule({ types: [shiftTypeRow()] }, async (page) => {
    await page.tap('#schedule-tab-household');
    assert.deepEqual(page.navigated, ['/schedule/household']);
    assert.ok(page.container.querySelector('.schedule-body .mine'), 'der Klick allein baut das Panel nicht um');
    const result = await (await import('../public/pages/schedule/index.ts')).update({ path: '/schedule/household' });
    await settle(20);
    assert.equal(result, 'own-scroll', 'der Reiter setzt seinen Port selbst');
    assert.equal(activeTab(page.container), 'household');
    assert.equal(Boolean(page.container.querySelector('.schedule-body .mine')), false, 'das Panel zeigt jetzt den Haushalt');
  });
});

// Die Ueberschneidungs-Warnung steht ueber jedem Reiter (R24 G1-Schichtplan-P2-2):
// der Slot traegt nur sie, keine Heute-Zeile mehr.
test('der Slot ueber den Reitern traegt die Ueberschneidungs-Warnung und nur sie, auf jedem Reiter', async () => {
  const warning = { date_key: '2026-10-14', user_id: 1 };
  await withSchedule({
    types: [shiftTypeRow()],
    answers: { '/schedule/entries': { data: { entries: [], warnings: [warning] } } },
  }, async (page) => {
    const index = await import('../public/pages/schedule/index.ts');
    for (const view of ['mine', 'household', 'statistics', 'setup']) {
      if (view !== 'mine') {
        await index.update({ path: `/schedule/${view}` });
        await settle(20);
      }
      assert.equal(activeTab(page.container), view);
      const slot = at(page.container, '.schedule-today-slot');
      assert.equal(slot.children.length, 1, `${view}: nur die Warnung`);
      assert.ok(slot.firstElementChild.matches('.schedule-warnings[role="status"]'), `${view}: die Warnung`);
      assert.match(slot.textContent, /schedule\.overlapWarning/);
    }
  });
});

// Negativ-Scan "keine Heute-Zeile" ueber den Reitern (R24 G1-Schichtplan-P2-2),
// mit einem Eintrag fuer heute auf jedem Reiter.
test('kein Reiter zeichnet die alte Heute-Zeile', async () => {
  const today = { date_key: '2026-10-14', user_id: 1, source: 'pattern', shift_type: shiftTypeRow() };
  for (const view of ['mine', 'household', 'statistics', 'setup']) {
    await withSchedule({
      types: [shiftTypeRow()], path: `/schedule/${view}`,
      answers: { ...PLAN, '/schedule/entries': { data: { entries: [today], warnings: [] } } },
    }, async (page) => {
      if (view === 'household') assert.ok(page.container.querySelectorAll('.schedule-household__cell[data-date="2026-10-14"] .schedule-shift').length > 0, 'heute ist belegt und gezeichnet');
      const old = [...page.container.querySelectorAll('*')]
        .flatMap((el) => [...el.classList].filter((name) => /^schedule-today(__|$)/.test(name)));
      assert.deepEqual(old, [], `${view}: keine Heute-Zeile`);
      assert.equal(at(page.container, '.schedule-today-slot').children.length, 0, `${view}: ohne Warnung ist der Slot leer`);
    });
  }
});

// R19 + Re-Kritik 2026-10-17: ein Ladefehler (429) wirft nicht in den Router.
// Titel und Reiter bleiben stehen, der Fehler steht im Panel mit Wiederholen,
// und ein Reiterwechsel danach rendert die Seite ganz neu (update() == false).
test('ein Ladefehler bleibt im Panel unter Titel und Reitern, ein Reiterwechsel laedt neu', async () => {
  let failures = 1;
  const tooMany = () => {
    if (failures-- <= 0) return { data: [shiftTypeRow()] };
    const err = /** @type {Error & { status?: number }} */ (new Error('Too many requests')); err.status = 429; throw err;
  };
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/setup', answers: { '/schedule/shift-types': tooMany } }, async (page) => {
    await assert.doesNotReject(page.rendered, 'render wirft nicht');
    at(page.container, '.schedule-toolbar .page-toolbar__title');
    assert.equal(tabsOf(page.container).length, 4, 'alle vier Reiter');
    assert.equal(activeTab(page.container), 'setup', 'der Reiter der Adresse ist markiert');
    const body = at(page.container, '.schedule-body');
    assert.match(body.textContent, /common\.errorOccurred/);
    const index = await import('../public/pages/schedule/index.ts');
    assert.equal(await index.update({ path: '/schedule/household' }), false);
    const retry = [...body.querySelectorAll('button')].filter((b) => b.textContent.trim() === 'common.retry');
    assert.equal(retry.length, 1, 'genau ein Wiederholen');
    const before = page.asked.filter((p) => p === '/schedule/shift-types').length;
    retry[0].click();
    await settle(30);
    assert.equal(page.asked.filter((p) => p === '/schedule/shift-types').length, before + 1, 'Wiederholen laedt einmal neu');
    assert.ok(Boolean(page.container.querySelector('.schedule-library--shifts .row-carrier')), 'danach steht die Seite');
  });
});

// Der FAB folgt dem Reiter: Aktion und Nomen je Reiter (R23 D14), versteckt
// nur auf der Auswertung und fuer ein Mitglied mit Leserecht. Ohne Schichtart
// nennt er auf jedem Reiter das, was fehlt.
test('der FAB nennt je Reiter seine Aktion und fehlt nur in der Auswertung und bei Leserecht', async () => {
  /** @param {any} page */
  const fab = (page) => {
    const el = at(page.container, '#schedule-fab');
    return { label: el.getAttribute('aria-label'), noun: el.dataset.dockLabel, hidden: Boolean(el.hidden) };
  };
  const entry = { label: 'schedule.addEntry', noun: 'newLabel.scheduleEntry', hidden: false };
  const type = { label: 'schedule.createShiftType', noun: 'newLabel.scheduleShiftType', hidden: false };
  for (const [view, want] of /** @type {const} */ ([['mine', entry], ['household', entry], ['setup', type], ['statistics', null]])) {
    await withSchedule({ types: [shiftTypeRow()], path: `/schedule/${view}`, answers: PLAN }, async (page) => {
      if (!want) assert.equal(fab(page).hidden, true, `${view}: versteckt`);
      else assert.deepEqual(fab(page), want, view);
    });
  }
  await withSchedule({ types: [], path: '/schedule/mine' }, async (page) => {
    assert.deepEqual(fab(page), type, 'ohne Schichtart');
  });
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/setup', access: 'read' }, async (page) => {
    assert.equal(fab(page).hidden, true, 'Leserecht: kein Anlegen');
  });
});

// ------------------------------------------------------------------
// Auswertung
// ------------------------------------------------------------------

/** @param {Record<string, unknown>} over */
const statType = (over) => ({ id: 2, name: 'Nacht', short_code: 'N', color: '#123456', start_time: '22:00', end_time: '06:00', ...over });
const NIGHT = { date_key: '2026-10-02', user_id: 1, source: 'extra', extra_id: 1, shift_type: statType({}) };
const FULL_DAY = { date_key: '2026-10-03', user_id: 1, source: 'extra', extra_id: 2, shift_type: statType({ id: 3, name: 'Voll', short_code: 'V', start_time: '07:00', end_time: '07:00' }) };
const FREE = { date_key: '2026-10-05', user_id: 1, source: 'override', override_id: 9, shift_type: null };
/** Die Anfragen der Auswertung (mit user_id), ohne die Tagesladung der Seite. @param {any} page */
const statAsks = (page) => page.asked.filter((/** @type {string} */ p) => p.startsWith('/schedule/entries?') && p.includes('&user_id='));
/** @param {any} page */
const statText = (page) => at(page.container, '.schedule-statistics').textContent.replace(/\s+/g, ' ');

// Die Auswertung rechnet aus den berechneten Eintraegen des Zeitraums: eine
// Nachtschicht zaehlt ueber Mitternacht (22-06 = 8 h), eine 24-Stunden-Schicht
// (07-07) voll. Freie Tage stehen in der Notiz, nicht als eigener Balken.
test('die Auswertung zaehlt Nacht- und 24-Stunden-Schichten voll, freie Tage nur in der Notiz', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/statistics', answers: { '/schedule/entries': (/** @type {string} */ p) => ({ data: { entries: p.includes('&user_id=') ? [NIGHT, FULL_DAY, FREE] : [], warnings: [] } }) } }, async (page) => {
    assert.deepEqual(statAsks(page), ['/schedule/entries?from=2026-10-01&to=2026-10-31&user_id=1'], 'der laufende Monat der eigenen Person');
    const text = statText(page);
    assert.match(text, /schedule\.hoursValue\{"value":"32"\}/, '8 h + 24 h');
    assert.match(text, /schedule\.freeDaysCount\{"count":1\}/, 'der freie Tag in der Notiz');
    const bars = [...page.container.querySelectorAll('.schedule-stat-row__name')].map((n) => n.textContent.replace(/\s+/g, ' ').trim());
    assert.deepEqual(bars, ['NNacht', 'VVoll'], 'Balken nur fuer Schichten');
    assert.ok(Boolean(page.container.querySelector('[data-action="print-statistics"]')), 'mit Ergebnis druckbar');
  });
});

// S-24 / R14: Wochenstunden und Schalter sind eigene Einstellungen der Person (GET /schedule/preferences).
// Ausgeschaltet rechnet die Auswertung keine Ueberstunden, die Zahlen darunter bleiben.
test('die Ueberstunden-Karte folgt den eigenen Wochenstunden und verschwindet mit dem Schalter', async () => {
  for (const [preferences, card] of /** @type {Array<[object, boolean]>} */ ([
    [{ weeklyHours: 10, overtimeEnabled: true }, true], [{ weeklyHours: 10, overtimeEnabled: false }, false], [{ weeklyHours: 48, overtimeEnabled: true }, false],
  ])) {
    await withSchedule({ types: [shiftTypeRow()], path: '/schedule/statistics', answers: { '/schedule/preferences': { data: { reminderOffsetMinutes: null, ...preferences } }, '/schedule/entries': { data: { entries: [NIGHT, FULL_DAY], warnings: [] } } } }, async (page) => {
      assert.ok(page.asked.includes('/schedule/preferences'));
      assert.equal(statText(page).includes('schedule.overtimeNote'), card, JSON.stringify(preferences));
      assert.match(statText(page), /schedule\.hoursValue\{"value":"32"\}/, 'die Summe steht immer');
    });
  }
});

/** @param {any} page */
const personChips = (page) => [...at(page.container, '.schedule-nav').querySelectorAll('[data-action="stats-person"]')].map((/** @type {any} */ c) => c.dataset.person);

// S-13: die Personwahl der Auswertung bietet einem Mitglied niemand anderen an,
// einem Admin alle; ein Wechsel der Person rechnet sofort neu (R19, kein
// Anwenden-Knopf).
test('die Personwahl der Auswertung: Mitglied nur sich, Admin alle, ein Wechsel rechnet neu', async () => {
  const people = [{ id: 1, display_name: 'Admin' }, { id: 2, display_name: 'Bea' }];
  const users = { '/auth/users': { data: people }, '/schedule/household-members': { data: people } };
  for (const [role, options] of /** @type {Array<[string, string[]]>} */ ([['member', []], ['admin', ['all', '1', '2']]])) {
    await withSchedule({ types: [shiftTypeRow()], path: '/schedule/statistics', user: { id: 1, role }, answers: users }, async (page) => {
      assert.deepEqual(personChips(page), options, role);
      assert.deepEqual(statAsks(page), ['/schedule/entries?from=2026-10-01&to=2026-10-31&user_id=1'], `${role}: zuerst die eigene Person`);
      if (role !== 'admin') return;
      assert.equal(page.container.querySelectorAll('.schedule-statistics button[type="submit"]').length, 0, 'kein Anwenden-Knopf');
      await page.tap('.schedule-nav [data-action="stats-person"][data-person="2"]');
      await settle(30);
      assert.equal(statAsks(page).at(-1), '/schedule/entries?from=2026-10-01&to=2026-10-31&user_id=2');
    });
  }
});

/** @param {any} page @param {string} name @param {string} value */
const setRange = async (page, name, value) => {
  const field = at(page.container, `form[data-form="statistics"] [name="${name}"]`);
  field.value = value;
  field.dispatchEvent(new (/** @type {any} */ (globalThis).Event)('change', { bubbles: true }));
  await settle(30);
};

// Der Zeitraum: ein Monat mit Vor/Zurueck oder ein eigener Bereich mit Von/Bis.
// Ein verkehrter Bereich ist kein Verbindungsfehler (S-06): keine Anfrage, nur
// der Hinweis.
test('der Zeitraum der Auswertung: Monate, eigener Bereich, ein verkehrter Bereich fragt nicht', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/statistics' }, async (page) => {
    await page.tap('[data-action="stats-period"][data-direction="prev"]');
    await settle(30);
    assert.equal(statAsks(page).at(-1), '/schedule/entries?from=2026-09-01&to=2026-09-30&user_id=1');
    await page.tap('[data-action="stats-mode"][data-mode="custom"]');
    await settle(30);
    assert.equal(page.container.querySelectorAll('[data-action="stats-period"]').length, 0, 'der freie Bereich blaettert nicht');
    const form = at(page.container, 'form[data-form="statistics"]');
    const labels = [...form.querySelectorAll('.form-field label, .form-field .form-label')].map((/** @type {any} */ l) => l.textContent.trim());
    assert.ok(labels.includes('schedule.rangeFrom') && labels.includes('schedule.rangeTo'), `Von/Bis der Bereiche: ${labels}`);
    for (const name of ['from', 'to']) assert.ok(at(form, `yuvomi-datepicker[name="${name}"]`).hasAttribute('required'), `${name} ist Pflicht`);
    await setRange(page, 'to', '2026-10-25');
    assert.equal(statAsks(page).at(-1), '/schedule/entries?from=2026-10-01&to=2026-10-25&user_id=1');
    const before = statAsks(page).length;
    await setRange(page, 'from', '2026-10-28');
    assert.equal(statAsks(page).length, before, 'der verkehrte Bereich fragt nicht');
    assert.match(statText(page), /schedule\.invalidRange/);
    assert.equal(page.container.querySelectorAll('[data-action="retry-statistics"]').length, 0, 'kein Fehlerzustand');
    await page.tap('[data-action="stats-mode"][data-mode="month"]');
    await settle(30);
    assert.equal(statAsks(page).at(-1), '/schedule/entries?from=2026-09-01&to=2026-09-30&user_id=1', 'zurueck im gewaehlten Monat');
  });
});

// Ein Wechsel des Zeitraums ueberholt eine noch laufende Anfrage: deren
// Antwort zeichnet nicht die alten Zahlen unter den neuen Zeitraum. Ein
// Fehler vom vorigen Zeitraum ueberlebt den Wechsel nicht (S-06/S-14).
test('ein Zeitraumwechsel ueberholt die laufende Anfrage und raeumt einen alten Fehler', async () => {
  const slow = deferred();
  let first = true;
  const entries = (/** @type {string} */ p) => {
    if (!p.includes('&user_id=')) return { data: { entries: [], warnings: [] } };
    if (first) { first = false; return slow.promise; }
    return { data: { entries: [], warnings: [] } };
  };
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/statistics', answers: { '/schedule/entries': entries }, waitForRender: false }, async (page) => {
    await settle(30);
    const loading = at(page.container, '.schedule-statistics .schedule-stat-loading');
    assert.equal(loading.getAttribute('role'), 'status', 'waehrend der Anfrage ein Ladezustand');
    assert.deepEqual([...page.container.querySelectorAll('.segmented.schedule-stat-mode [data-action="stats-mode"]')].map((b) => b.dataset.mode), ['month', 'trend', 'custom'], 'das Segment der Zeitraeume');
    await page.tap('[data-action="stats-mode"][data-mode="custom"]');
    await settle(30);
    slow.resolve({ data: { entries: [NIGHT], warnings: [] } });
    await settle(30);
    assert.equal(page.container.querySelectorAll('.schedule-stat-row, .schedule-stat-metrics').length, 0, 'die alte Antwort zeichnet nicht');
  });
  let fail = true;
  const failing = (/** @type {string} */ p) => {
    if (p.includes('&user_id=') && fail) { fail = false; throw Object.assign(new Error('boom'), { status: 500 }); }
    return { data: { entries: [], warnings: [] } };
  };
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/statistics', answers: { '/schedule/entries': failing } }, async (page) => {
    assert.ok(Boolean(page.container.querySelector('[data-action="retry-statistics"]')), 'der Fehlerzustand');
    await page.tap('[data-action="stats-mode"][data-mode="trend"]');
    await settle(30);
    assert.equal(page.container.querySelectorAll('[data-action="retry-statistics"]').length, 0, 'nach dem Wechsel kein alter Fehler');
  });
});

// R19: ein leerer Zeitraum ist EIN Leerzustand, keine Null-Kacheln und keine
// leeren Karten; gedruckt wird nur ein Ergebnis, ueber den Druck des Browsers.
test('ein leerer Zeitraum ist ein Leerzustand; nur ein Ergebnis ist druckbar', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/statistics' }, async (page) => {
    const stats = at(page.container, '.schedule-statistics');
    assert.ok(Boolean(stats.querySelector('.empty-state')), 'leer: ein Leerzustand');
    assert.equal(stats.querySelectorAll('.schedule-stat-metrics, .schedule-stat-card, .metric-card').length, 0, 'leer: keine Kacheln und Karten (Scan)');
    assert.equal(stats.querySelectorAll('[data-action="print-statistics"]').length, 0, 'leer: nichts zu drucken');
  });
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/statistics', answers: { '/schedule/entries': (/** @type {string} */ p) => ({ data: { entries: p.includes('&user_id=') ? [NIGHT] : [], warnings: [] } }) } }, async (page) => {
    let printed = 0;
    /** @type {any} */ (page.stage.window).print = () => { printed += 1; };
    assert.ok(Boolean(page.container.querySelector('.schedule-statistics .schedule-stat-metrics')), 'mit Ergebnis die Kacheln');
    await page.tap('[data-action="print-statistics"]');
    assert.equal(printed, 1, 'der Druck des Browsers');
  });
});

// ------------------------------------------------------------------
// Einrichten: Leerzustaende, Scrollstand, Etiketten, Vorlagen
// ------------------------------------------------------------------

// Alle Abschnitte sagen "leer" mit derselben Komponente (emptyStateHTML), nie
// als nackter Absatz.
test('jeder leere Abschnitt der Einrichtung spricht mit dem geteilten Leerzustand', async () => {
  /** @param {any} page @param {string} selector */
  const emptyOf = (page, selector) => {
    const section = at(page.container, selector);
    assert.ok(Boolean(section.querySelector('.empty-state')), `${selector}: ein Leerzustand`);
    assert.equal([...section.children].filter((/** @type {any} */ c) => c.tagName === 'P').length, 0, `${selector}: kein nackter Absatz (Scan)`);
  };
  await withSchedule({ types: [], path: '/schedule/setup' }, async (page) => {
    emptyOf(page, '.schedule-library--shifts');
    assert.equal(page.container.querySelectorAll('.schedule-body .empty-state').length, 1, 'ohne Schichtart EIN Leerzustand');
  });
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/setup' }, async (page) => {
    for (const section of ['rotations', 'custom-fields']) {
      emptyOf(page, `.schedule-library--${section}`);
      // R18: EIN voller Leerzustand je Seite; die Abschnitte darunter sprechen kompakt.
      assert.ok(Boolean(page.container.querySelector(`.schedule-library--${section} .empty-state--compact`)), `${section}: kompakt`);
    }
  });
});

// Ein Neuaufbau desselben Reiters (etwa nach einem Schreiben) haelt den
// Scrollstand seines Ports; ein anderer Reiter beginnt oben. Die Seite selbst
// rollt nicht mehr, nur der Port des Reiters.
test('ein Neuaufbau desselben Reiters haelt seinen Scrollstand, ein anderer Reiter beginnt oben', async () => {
  await withSchedule({ types: [shiftTypeRow(), shiftTypeRow({ id: 2, name: 'Spaet', short_code: 'S' })], path: '/schedule/setup' }, async (page) => {
    const before = at(page.container, '.schedule-body .page-scrollport');
    before.scrollTop = 120;
    before.scrollLeft = 8;
    await page.tap('[data-action="delete-shift"]');
    await settle(30);
    const after = at(page.container, '.schedule-body .page-scrollport');
    assert.ok(after !== before, 'der Port ist neu gebaut');
    assert.deepEqual([after.scrollTop, after.scrollLeft], [120, 8], 'derselbe Reiter: derselbe Stand');
    assert.equal(at(page.doc, '#main-content').scrollTop ?? 0, 0, 'die Seite selbst rollt nicht, nur der Port');
    after.scrollTop = 200;
    await (await import('../public/pages/schedule/index.ts')).update({ path: '/schedule/statistics' });
    await settle(30);
    assert.equal(at(page.container, '.schedule-body .page-scrollport').scrollTop, 0, 'ein anderer Reiter beginnt oben');
  });
});

// R22 D5: das Etikett einer Schicht kommt aus EINER Regel - ein Kuerzel, das
// den Namen nur wiederholt (24 vor "24-Stunden-Schicht", 1 vor "1. Stunde",
// "n" vor "n"), faellt weg; ein Buchstabe vor einem Wort bleibt. Gemessen an
// der Uebersicht und an den Zeilen der Schichtarten.
test('das Etikett einer Schicht doppelt den Namen nicht, auf jedem Reiter', async () => {
  /** @param {number} id @param {string} short_code @param {string} name */
  const type = (id, short_code, name) => shiftTypeRow({ id, short_code, name, start_time: '10:00', end_time: '12:00' });
  const types = [type(1, '24', '24-Stunden-Schicht'), type(2, '1', '1. Stunde'), type(3, 'F', 'Frühschicht'), type(4, 'N', 'n')];
  const expected = ['24-Stunden-Schicht', '1. Stunde', 'F · Frühschicht', 'n'];
  const entries = types.map((shift_type, i) => ({ date_key: '2026-10-14', user_id: 1, source: 'extra', extra_id: i + 1, shift_type }));
  await withSchedule({ types, path: '/schedule/household', answers: { ...PLAN, '/schedule/entries': (/** @type {string} */ p) => ({ data: { entries: p.includes('to=2026-10-25') ? entries : [], warnings: [] } }) } }, async (page) => {
    const titles = [...page.container.querySelectorAll('.schedule-household__cell .schedule-shift')].map((n) => n.getAttribute('title'));
    assert.ok(titles.length > 0, 'die Zelle von heute');
    for (const title of titles) assert.doesNotMatch(String(title), /24 · 24|1 · 1\.|N · n/);
  });
  await withSchedule({ types, path: '/schedule/setup' }, async (page) => {
    const names = [...page.container.querySelectorAll('.schedule-body .list-row__name')].map((n) => n.textContent.trim());
    assert.deepEqual([...names].sort(), [...expected].sort(), 'die Zeilen der Schichtarten');
  });
});

// P9 / R20: der Schnellstart legt jede Vorlage in einer Farbe der geteilten
// Nutzerpalette an (keine in der Stimme der Marke) und mit dem Kurzcode der
// Sprache; dieselbe Vorlage im Anlege-Dialog fuellt dieselben Werte. Eine neue
// Schichtart ohne Vorlage startet auf der Palettenvorgabe.
test('Vorlagen kommen in Palettenfarben und mit dem Kurzcode der Sprache, im Schnellstart wie im Dialog', async () => {
  const { USER_COLORS, USER_COLOR_DEFAULT } = await import('../public/utils/color.ts');
  const palette = new Set(USER_COLORS.map((hex) => hex.toUpperCase()));
  const g = /** @type {any} */ (globalThis);
  const saved = g.__tDict;
  g.__tDict = { 'schedule.presetCodes.early': 'F', 'schedule.presetCodes.sick': 'K' };
  try {
    /** @type {Record<string, any>} */
    const quick = {};
    for (const template of ['work', 'school', 'university']) {
      await withSchedule({ path: '/schedule/setup' }, async (page) => {
        await page.tap(`[data-action="quick-start-shifts"][data-template="${template}"]`);
        for (const [, , body] of page.bodies) quick[/** @type {any} */ (body).name] = body;
      });
    }
    const colors = Object.values(quick).map((b) => String(b.color).toUpperCase());
    const { PRESET_TEMPLATES } = await import('../public/pages/schedule/setup.ts');
    const keys = new Set(Object.values(PRESET_TEMPLATES).flat().map((preset) => preset.key));
    assert.equal(colors.length, keys.size, 'jede Vorlage genau einmal');
    for (const hex of colors) {
      assert.ok(palette.has(hex), `${hex} steht in USER_COLORS`);
      assert.ok(!['#6C3AED', '#7C3AED'].includes(hex), `${hex} ist nicht die Stimme`);
    }
    assert.deepEqual([quick['schedule.presets.early'].short_code, quick['schedule.presets.sick'].short_code, quick['schedule.presets.period1'].short_code], ['F', 'K', '1'], 'der Kurzcode der Sprache, Ziffern bleiben');
    await withSchedule({ types: [shiftTypeRow({ id: 9, name: 'Eigen', short_code: 'X' })], path: '/schedule/setup' }, async (page) => {
      await page.tap('#schedule-fab');
      const form = /** @type {any} */ ((await page.dialog()).querySelector('form'));
      assert.equal(String(form.querySelector('[name="color"]').value).toUpperCase(), USER_COLOR_DEFAULT.toUpperCase(), 'ohne Vorlage die Palettenvorgabe');
      for (const key of ['early', 'sick']) {
        const select = form.querySelector('select[name="shift_preset"]');
        select.value = key;
        select.dispatchEvent(new g.Event('change', { bubbles: true }));
        await settle(5);
        const body = quick[`schedule.presets.${key}`];
        assert.deepEqual([form.querySelector('[name="short_code"]').value, String(form.querySelector('[name="color"]').value).toUpperCase(), form.querySelector('[name="icon"]').value],
          [body.short_code, String(body.color).toUpperCase(), body.icon], `${key}: der Dialog fuellt dieselben Werte wie der Schnellstart`);
      }
    });
  } finally {
    g.__tDict = saved;
  }
});

// ------------------------------------------------------------------
// Kopf, Startreiter, Haushalt
// ------------------------------------------------------------------

// #2440/#2443: `--period-inline` stellt den Zeitraum neben den Titel. Beim Schichtplan stehen dort drei Werkzeuge -
// unter 768px nimmt er deshalb eine eigene Zeile, darueber teilt er sie mit dem Titel.
test('der Zeitraum steht unter 768px in seiner eigenen Zeile, darueber neben dem Titel', async () => {
  const css = stylesheet('../public/styles/schedule.css', "@import url('/styles/layout.css');\n@import url('/styles/schedule.css');");
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/household', answers: PLAN }, (page) => {
    const nav = at(page.container, '.schedule-nav');
    const basis = (/** @type {typeof PHONE} */ env) => css.value(nav, 'flex-basis', { env, state: hasState() });
    for (const env of [PHONE, fenster(DESKTOP, { width: 767 })]) assert.equal(basis(env), '100%', `bei ${env.viewport}px eine eigene Zeile`);
    assert.equal(css.value(nav, 'flex-grow', { env: fenster(DESKTOP, { width: 768 }), state: hasState() }), '0', 'neben dem Titel nimmt er nur, was er braucht (--period-inline)');
    for (const env of [fenster(DESKTOP, { width: 768 }), DESKTOP]) assert.notEqual(basis(env), '100%', `bei ${env.viewport}px neben dem Titel`);
  });
});

/** Was per style-API (setProperty) unter `root` gesetzt ist, `root` eingeschlossen. @param {any} root @returns {string[]} */
const scriptedStyles = (root) => [root, ...root.querySelectorAll('*')].flatMap((n) => [...n.style.props].map(([k, v]) => `${n.getAttribute('class')} ${k}: ${v}`));

// R24 S7b / R16 / R22: der Kopf der Seite traegt Titel, den Center-Slot und die
// Reiter; auf dem Haushalt stehen im Slot Zeitraum (zurueck, Wert, vor, dahinter
// Heute), das Segment der Darstellungen und die Personenwahl. Die Pfeile nennen
// ihr Objekt, die Pfeiltasten blaettern am Slot; Einrichten laesst ihn leer.
test('der Kopf traegt den Zeitraum des Haushalts im Slot, mit Segment, Personenwahl und Pfeiltasten', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/household', answers: PLAN }, async (page) => {
    const g = /** @type {any} */ (globalThis);
    const header = at(page.container, 'header.page-toolbar.schedule-toolbar');
    assert.ok(header.classList.contains('page-toolbar--period') && header.classList.contains('page-toolbar--wrap'), 'der Kopf der App mit Zeitraum');
    assert.deepEqual([...header.children].slice(0, 2).map((c) => c.getAttribute('class')), ['page-toolbar__title', 'page-toolbar__center schedule-nav']);
    /** @returns {any} */
    const nav = () => at(page.container, '.schedule-nav');
    for (const part of ['.schedule-overview__stepper', '.schedule-overview__mode', '.schedule-overview__people']) at(nav(), part);
    const mode = at(nav(), '.schedule-overview__mode');
    assert.ok(mode.classList.contains('segmented'), 'das geteilte Segment');
    assert.deepEqual([...mode.querySelectorAll('button')].map((b) => [b.dataset.layout, b.classList.contains('segmented__item')]), [['grid', true], ['lines', true], ['today', true]]);
    const order = () => [...nav().querySelectorAll('.schedule-overview__stepper button, .schedule-overview__stepper .period-stepper__value')].map((n) => n.getAttribute('data-direction') ?? 'value');
    assert.deepEqual(order(), ['prev', 'value', 'next', 'today'], 'zurueck, Wert, vor, dahinter Heute');
    const label = (/** @type {string} */ dir) => nav().querySelector(`[data-direction="${dir}"]`).getAttribute('aria-label');
    assert.deepEqual([label('prev'), label('next')], ['calendar.prevWeek', 'calendar.nextWeek'], 'die Pfeile nennen die Woche');
    const key = new g.Event('keydown', { bubbles: true, cancelable: true });
    Object.assign(key, { key: 'ArrowRight' });
    nav().querySelector('[data-direction="prev"]').dispatchEvent(key);
    await settle(30);
    assert.ok(page.asked.some((/** @type {string} */ p) => p.startsWith('/schedule/entries?from=2026-10-18')), 'die Pfeiltaste blaettert vor');
    await page.tap('[data-action="household-layout"][data-layout="today"]');
    await settle(30);
    const pressed = [...nav().querySelectorAll('[data-action="household-layout"]')].map((b) => `${b.dataset.layout}:${b.getAttribute('aria-pressed')}`);
    assert.deepEqual(pressed, ['grid:false', 'lines:false', 'today:true']);
    assert.deepEqual([label('prev'), label('next')], ['calendar.prevDay', 'calendar.nextDay'], 'die Pfeile nennen jetzt den Tag');
    await go(page, '/schedule/setup');
    assert.equal(nav().children.length, 0, 'Einrichten: der Slot bleibt leer');
  });
});

// Spalten und Titel stehen im CSS und im Markup, nicht in einer Rechnung: kein
// Skript setzt am Raster einen Stil, auch nicht beim Rollen oder beim
// Reiterwechsel mit angedocktem Kopf.
test('das Raster traegt kein Layout aus Skript', async () => {
  const entries = [{ date_key: '2026-10-14', user_id: 1, source: 'pattern', shift_type: shiftTypeRow() }];
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/household', answers: { ...PLAN, '/schedule/entries': { data: { entries, warnings: [] } } } }, async (page) => {
    const body = at(page.container, '.schedule-body');
    assert.ok(body.querySelectorAll('.schedule-household__cell').length > 0, 'das Raster steht');
    assert.deepEqual(scriptedStyles(body), [], 'nach dem Aufbau');
    at(body, '.page-scrollport').dispatchEvent(new (/** @type {any} */ (globalThis).Event)('scroll'));
    await settle(20);
    assert.deepEqual(scriptedStyles(body), [], 'beim Rollen');
    at(page.container, '.schedule-toolbar').classList.add('is-docked');
    await go(page, '/schedule/setup');
    assert.deepEqual(scriptedStyles(body), [], 'beim Reiterwechsel mit angedocktem Kopf');
  });
});

// R17/E1 + D3 / S-10: der Startreiter wird nur beim ALLERERSTEN Besuch
// entschieden; danach gilt die eigene Wahl der Person. Gemessen an einem zweiten
// Besuch auf demselben Modulzustand (revisit), wie der Router ihn macht.
test('der Startreiter wird einmal entschieden: ein spaeterer Besuch der Wurzel behaelt die Wahl', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/setup' }, async (page) => {
    await page.revisit('/schedule');
    assert.equal(activeTab(page.container), 'setup', 'nach einem Tab-Link bleibt die Wurzel dort');
    assert.ok(Boolean(page.container.querySelector('.schedule-library--shifts')));
  });
});

// Altlast 2 (test-old-browser-fallbacks Abschnitt 7): der Feiertagspunkt traegt
// var(--holi-color) - die Seite muss die Farbe des Feiertags dort inline setzen.
test('ein Feiertag traegt seine Farbe als --holi-color am eigenen Element', async () => {
  const holiday = { name: 'Tag X', color: '#16A34A', start_date: '2026-10-14', end_date: '2026-10-14' };
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/household', answers: { ...PLAN, '/calendar/holidays': { data: [holiday] } } }, async (page) => {
    const shown = [...page.container.querySelectorAll('.schedule-household__roster .schedule-household__holiday')];
    assert.equal(shown.length, 1);
    assert.match(String(shown[0].getAttribute('style')), /--holi-color:\s*#16A34A/);
    assert.equal(shown[0].textContent.trim(), 'Tag X');
  });
});

// "Heute" und der Tag kommen aus der Haushaltszone, nicht aus der Uhr des
// Geraets. Pago Pago (-11) und Kiritimati (+14) liegen 25 Stunden auseinander.
test('Heute-Tag und Jetzt-Linie folgen der Haushaltsuhr, nicht der Uhr des Geraets', async () => {
  const { setDisplayTimeZone } = await import('../public/shared/timezone.ts');
  const saved = process.env.TZ;
  try {
    for (const device of ['UTC', 'Asia/Tokyo']) {
      process.env.TZ = device;
      for (const [zone, hour, day] of /** @type {Array<[string, number, string]>} */ ([['Pacific/Pago_Pago', 21, '2026-10-13'], ['Pacific/Kiritimati', 22, '2026-10-14']])) {
        setDisplayTimeZone(zone);
        await withSchedule({ types: [shiftTypeRow()], path: '/schedule/household', answers: PLAN, now: '2026-10-14T08:30:00Z', local: [['yuvomi:schedule:household:layout:1', 'lines']] }, async (page) => {
          assert.deepEqual([...page.container.querySelectorAll('.schedule-household__day.is-today')].map((d) => d.dataset.date), [day], `${zone} auf ${device}: der Tag des Haushalts`);
          const at_ = (((hour * 60 + 30) / 1440) * 100).toFixed(3);
          assert.deepEqual([...page.container.querySelectorAll('.schedule-household__now > span')].map((n) => n.getAttribute('style')), [`inset-inline-start:${at_}%`], `${zone} auf ${device}: die Jetzt-Linie`);
        });
      }
    }
  } finally {
    setDisplayTimeZone(null);
    if (saved === undefined) delete process.env.TZ; else process.env.TZ = saved;
  }
});

// In den Leisten steht beim Oeffnen und bei "Heute" die Karte von heute im
// Bild - gerollt wird nur der Port des Reiters. Blaettern behaelt den Stand.
test('die Leisten oeffnen auf heute; Blaettern behaelt den Stand, Heute richtet neu aus', async () => {
  /** @param {any} el */
  const geometry = (el) => {
    const cls = String(el.getAttribute?.('class') ?? '').split(/\s+/);
    if (cls.includes('page-scrollport')) return { left: 0, top: 0, width: 400, height: 600 };
    if (cls.includes('schedule-household__day')) {
      const port = el.closest('.page-scrollport');
      const nth = [...port.querySelectorAll('.schedule-household__day')].indexOf(el);
      return { left: 0, top: nth * 200 - port.scrollTop, width: 400, height: 200 };
    }
    return null;
  };
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/household', answers: PLAN, rect: geometry, local: [['yuvomi:schedule:household:layout:1', 'lines']] }, async (page) => {
    /** @returns {any} */
    const port = () => at(page.container, '.schedule-body .page-scrollport');
    assert.equal(port().scrollTop, 2 * 200 - 8, 'Mittwoch steht oben');
    assert.equal(at(page.doc, '#main-content').scrollTop ?? 0, 0, 'nur der Port rollt (Scan)');
    port().scrollTop = 30;
    await page.tap('[data-action="household-step"][data-direction="next"]');
    await settle(30);
    assert.equal(port().scrollTop, 30, 'Blaettern behaelt den Stand');
    port().scrollTop = 0;
    await page.tap('[data-action="household-step"][data-direction="today"]');
    await settle(30);
    assert.equal(port().scrollTop, 2 * 200 - 8, 'Heute richtet neu aus');
  });
});

// Der Reiterwechsel setzt den Stand seines Ports selbst und meldet das dem
// Router ('own-scroll'), der den Seitenport dann nicht noch einmal anfasst.
test('ein Reiterwechsel meldet dem Router den eigenen Scrollstand, derselbe Reiter nicht', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/household', answers: PLAN }, async () => {
    const page = await index();
    assert.equal(await page.update({ path: '/schedule/setup' }), 'own-scroll');
    await settle(20);
    assert.equal(await page.update({ path: '/schedule/setup' }), true);
  });
});

// Ein Block steht an seiner Uhrzeit: in den Leisten ist die Spur 0-24 h, eine
// Nachtschicht steht in zwei Haelften, die Fortsetzung nennt nur ihr Ende; ohne
// Uhrzeit ist es ein Band ueber den ganzen Tag.
test('die Leisten stellen Balken an ihre Uhrzeit, eine Nachtschicht in zwei Haelften', async () => {
  /** @param {Record<string, unknown>} over */
  const st = (over) => ({ id: 1, name: 'Frueh', short_code: 'F', color: '#0891b2', start_time: '06:00', end_time: '14:00', ...over });
  const at14 = (/** @type {number} */ id, /** @type {Record<string, unknown> | null} */ type) => ({ date_key: '2026-10-14', user_id: 1, source: 'extra', extra_id: id, shift_type: type });
  const entries = [
    at14(1, st({})),
    at14(2, st({ id: 3, name: 'Nacht', short_code: 'N', start_time: '22:00', end_time: '06:00' })),
    { date_key: '2026-10-16', user_id: 1, source: 'extra', extra_id: 3, shift_type: st({ id: 4, name: 'Urlaub', short_code: 'U', start_time: null, end_time: null }) },
  ];
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/household', local: [['yuvomi:schedule:household:layout:1', 'lines']], answers: { ...PLAN, '/schedule/entries': (/** @type {string} */ p) => ({ data: { entries: p.includes('to=2026-10-25') ? entries : [], warnings: [] } }) } }, async (page) => {
    const bars = (/** @type {string} */ day) => [...page.container.querySelectorAll(`.schedule-household__day[data-date="${day}"] .schedule-household__bar`)];
    const place = (/** @type {any} */ b) => [b.getAttribute('style').match(/min\(([\d.]+)%/)?.[1], b.getAttribute('style').match(/inline-size:([\d.]+)%/)?.[1]];
    const pct = (/** @type {number} */ h) => ((h / 24) * 100).toFixed(3);
    assert.deepEqual(bars('2026-10-14').map(place), [[pct(6), pct(8)], [pct(22), pct(2)]], '06-14 und der Anfang der Nacht');
    const after = bars('2026-10-15');
    assert.deepEqual(after.map(place), [[pct(0), pct(6)]], 'die Fortsetzung am Folgetag');
    assert.ok(after[0].classList.contains('is-cont'));
    assert.match(after[0].textContent, /schedule\.household\.until\{"time":"06:00"\}/, 'sie nennt nur ihr Ende');
    assert.ok(bars('2026-10-16')[0].classList.contains('is-band'), 'ohne Uhrzeit ein Band');
  });
});

// R17/E1: ohne eigene Wahl zeigt der Haushalt alle Mitglieder; eine gespeicherte
// Wahl gewinnt, und eine geleerte Wahl ist eine Wahl.
test('der Haushalt oeffnet mit allen Mitgliedern, ausser es wurde gewaehlt', async () => {
  const cases = /** @type {Array<[Array<[string, string]>, string[], string]>} */ ([
    [[], ['1', '2'], 'nie gewaehlt: alle'],
    [[['yuvomi:schedule:overview:people:1', '[2]']], ['2'], 'die gespeicherte Wahl gewinnt'],
    [[['yuvomi:schedule:overview:people:1', '[]']], [], 'geleert bleibt leer'],
  ]);
  for (const [local, people, label] of cases) {
    await withSchedule({ local, types: [shiftTypeRow()], path: '/schedule/household', answers: { ...PLAN, '/schedule/household-members': { data: PEOPLE }, '/auth/users': { data: PEOPLE } } }, async (page) => {
      assert.deepEqual([...page.container.querySelectorAll('.schedule-household__roster .schedule-household__who[data-user]')].map((c) => c.getAttribute('data-user')), people, label);
      if (!people.length) assert.match(at(page.container, '.schedule-household').textContent, /schedule\.overviewEmptyTitle/);
    });
  }
});

// Der Wochenwechsel laedt die naechste Woche (ab dem Vortag, fuer Nachtschichten
// ueber Mitternacht) und ueberholt eine noch laufende Ladung: deren spaete
// Antwort zeichnet nicht in die neue Woche.
// Die eine Regel aus utils/period-stepper.ts, an der Seite (wie test:meals-page, test:housekeeping-page).
test('"Heute" ruht in der laufenden Woche und erscheint, sobald man weiterblaettert', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/household', answers: PLAN }, async (page) => {
    const reset = () => { const el = /** @type {any} */ (at(page.container, '[data-action="household-step"][data-direction="today"]')); return [el.classList.contains('is-current'), Boolean(el.inert ?? false) || el.hasAttribute('inert')]; };
    assert.deepEqual(reset(), [true, true]);
    await page.tap('[data-action="household-step"][data-direction="next"]');
    await settle(20);
    assert.deepEqual(reset(), [false, false], 'eine Woche weiter fuehrt "Heute" zurueck');
    await page.tap('[data-action="household-step"][data-direction="today"]');
    await settle(20);
    assert.deepEqual(reset(), [true, true]);
  });
});

// Der Wochenwechsel laedt ab dem Vortag (Nachtschichten ueber Mitternacht) und
// ueberholt eine noch laufende Ladung: deren spaete Antwort zeichnet nicht und
// ueberschreibt den Zustand nicht. Die gezeigte Woche bleibt, bis die Antwort da
// ist (#4105).
test('der Wochenwechsel laedt die Woche ab dem Vortag und ueberholt eine laufende Ladung', async () => {
  const slow = deferred();
  const entry = (/** @type {string} */ code) => ({ date_key: '2026-10-14', user_id: 1, source: 'extra', extra_id: 8, shift_type: shiftTypeRow({ short_code: code, name: code }) });
  const entries = (/** @type {string} */ p) => (p.startsWith('/schedule/entries?from=2026-10-18') ? slow.promise
    : { data: { entries: p.startsWith('/schedule/entries?from=2026-10-11') ? [entry('Jetzt')] : [], warnings: [] } });
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/household', answers: { ...PLAN, '/schedule/entries': entries } }, async (page) => {
    const days = () => [...page.container.querySelectorAll('.schedule-household__roster .schedule-household__day-head')].map((d) => d.dataset.date);
    const week = ['2026-10-12', '2026-10-13', '2026-10-14', '2026-10-15', '2026-10-16', '2026-10-17', '2026-10-18'];
    assert.deepEqual(days(), week);
    await page.tap('[data-action="household-step"][data-direction="next"]');
    await settle(20);
    assert.ok(page.asked.includes('/schedule/entries?from=2026-10-18&to=2026-11-01'), 'die naechste Woche ab dem Vortag');
    assert.deepEqual(days(), week, 'der gezeigte Zeitraum bleibt, bis die Antwort da ist');
    await page.tap('[data-action="household-step"][data-direction="today"]');
    await settle(30);
    slow.resolve({ data: { entries: [entry('Spaet')], warnings: [] } });
    await settle(30);
    assert.deepEqual(days(), week, 'zurueck in der laufenden Woche');
    // Das Segment zeichnet ohne neue Ladung aus dem Zustand.
    await page.tap('[data-action="household-layout"][data-layout="lines"]');
    await settle(20);
    const shown = [...page.container.querySelectorAll('.schedule-household__bar .schedule-shift')].map((n) => n.textContent.trim());
    assert.deepEqual(shown, ['Jetzt+'], 'der Zustand traegt die laufende Woche, nicht die spaete Antwort');
  });
});
