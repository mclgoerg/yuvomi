/**
 * Browser-Sonde des Monats-Editors (public/pages/schedule/month-editor.ts): die
 * Verdrahtung, die kein Unit-Test sieht - Moduswechsel, Pinsel, Malen, Tastatur,
 * Speichern (ein Bulk-PUT, Neuladen + Neuzeichnen der Seite darunter, Promise),
 * Teilfehler, Verwerfen-Wacht. Echter Chromium gegen die echten Quellmodule aus
 * public/, die API ist ein Stub (kein Server-Zustand noetig).
 * Ausfuehren: npm run test:schedule-month-editor-browser
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer';
import { launchBrowser } from '../scripts/lib/chrome-executable.js';
import { fileURLToPath } from 'node:url';

const { default: express } = await import(/** @type {string} */ ('express'));

const PUBLIC = fileURLToPath(new URL('../dist', import.meta.url));

const TYPES = [
  { id: 1, name: 'Early', short_code: 'E', start_time: '06:00', end_time: '14:00', color: '#0891B2' },
  { id: 2, name: 'Late', short_code: 'L', start_time: '14:00', end_time: '22:00', color: '#D946EF' },
  { id: 3, name: 'Vacation', short_code: 'V', start_time: null, end_time: null, color: '#78808C' },
  { id: 4, name: 'Day', short_code: 'D', start_time: '08:00', end_time: '16:00', color: '#16A34A' },
];
const /** @type {any[]} */ writes = [];
let /** @type {any} */ failUser = null;
let slowSave = false;
let /** @type {any} */ server;
let /** @type {any} */ baseUrl;
let /** @type {any} */ browser;

before(async () => {
  const app = express();
  app.use(express.json());
  app.get('/api/v1/schedule/household-members', (/** @type {any} */ _req, /** @type {any} */ res) => res.json({ data: [{ id: 1, display_name: 'Alex' }, { id: 2, display_name: 'Sam' }] }));
  app.get('/api/v1/schedule/entries', (/** @type {any} */ req, /** @type {any} */ res) => res.json({ data: { entries: Number(req.query.user_id) === 1
    ? [{ user_id: 1, date_key: '2026-12-02', source: 'override', shift_type_id: 2, note: null, field_values: {} },
      { user_id: 1, date_key: '2026-12-03', source: 'override', shift_type_id: 1, note: null, field_values: { 5: 'Station 3' } },
      { user_id: 1, date_key: '2026-12-04', source: 'override', shift_type_id: 1, note: 'Tausch mit Kim', field_values: {} },
      // Eine Zusatzschicht und ein Stundenplan-Tag mit zwei Zeilen: die Zaehler der Pinsel muessen beides mitzaehlen.
      { user_id: 1, date_key: '2026-12-10', source: 'extra', shift_type_id: 1, note: null, field_values: {} },
      { user_id: 1, date_key: '2026-12-11', source: 'pattern', shift_type_id: 1, note: null, field_values: {} },
      { user_id: 1, date_key: '2026-12-11', source: 'pattern', shift_type_id: 2, note: null, field_values: {} },
      // Der 30.11. steht als Randtag im Dezember-Raster: Notiz und Zusatzschicht dort bleiben unsichtbar.
      { user_id: 1, date_key: '2026-11-30', source: 'override', shift_type_id: 1, note: 'Randtag', field_values: {} },
      { user_id: 1, date_key: '2026-11-30', source: 'extra', shift_type_id: 2, note: null, field_values: {} }] : [], warnings: [] } }));
  app.put('/api/v1/schedule/overrides/bulk', async (/** @type {any} */ req, /** @type {any} */ res) => {
    writes.push(req.body);
    if (slowSave) await new Promise((resolve) => setTimeout(resolve, 600));
    if (failUser === req.body.user_id) return res.status(500).json({ error: 'boom', code: 500 });
    res.json({ data: { written: req.body.days.length, cleared: req.body.clear.length } });
  });
  app.use('/api/v1', (/** @type {any} */ _req, /** @type {any} */ res) => res.json({ data: [] }));
  app.get('/__editor-probe.html', (/** @type {any} */ _req, /** @type {any} */ res) => res.type('html').send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8">${['tokens', 'layout', 'typography', 'panel', 'schedule'].map((name) => `<link rel="stylesheet" href="/styles/${name}.css">`).join('')}</head>
<body><main id="c"></main><div id="toast-container-polite" aria-live="polite"></div><div id="toast-container-assertive" aria-live="assertive"></div><script type="module">
  import { initI18n } from '/i18n.js';
  import { setPermissions } from '/permissions.js';
  await initI18n();
  setPermissions({ admin: true, modules: { schedule: 'write' }, widgets: {}, capabilities: {} });
  const shared = await import('/pages/schedule/shared.js');
  shared.setState({ ...shared.state, types: ${JSON.stringify(TYPES)}, users: [{ id: 1, display_name: 'Alex' }, { id: 2, display_name: 'Sam' }] });
  shared.setCurrentUserId(1);
  shared.setCanManageOthers(true);
  window.__calls = { reload: 0, render: 0 };
  window.__toasts = [];
  // Die App haelt EINEN Rueckmelde-Toast: ein neuer ersetzt den alten, der Fake bildet das nach.
  window.yuvomi = { showToast: (message, tone) => { window.__toasts = [[message, tone]]; } };
  // The page's toast (utils/toast-show.ts) draws itself into the page instead of calling window.yuvomi.showToast: record those too.
  new MutationObserver((records) => {
    for (const node of records.flatMap((record) => [...record.addedNodes])) {
      const toast = node.nodeType === 1 && (node.matches('.toast') ? node : node.querySelector('.toast'));
      if (!toast) continue;
      window.__toasts = [[toast.querySelector('span').textContent, /toast--([a-z]+)/.exec(toast.className)?.[1]]];
    }
  }).observe(document.body, { childList: true, subtree: true });
  shared.registerScheduleHost({ reloadAfterWrite: async () => { window.__calls.reload += 1; if (window.__failReload) throw new Error('offline'); }, renderPage: () => { window.__calls.render += 1; }, dialogs: {} });
  window.__open = async (options) => {
    const { openMonthEditor } = await import('/pages/schedule/month-editor.js');
    window.__done = false;
    window.__promise = openMonthEditor(options).then(() => { window.__done = true; });
  };
  window.__ready = true;
</script></body></html>`));
  app.use(express.static(PUBLIC));
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.on('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  browser = await launchBrowser(puppeteer, { headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
});

after(async () => {
  await browser?.close();
  server?.close();
});

async function withEditor(/** @type {any} */ probe, options = { month: '2026-12' }) {
  writes.length = 0;
  failUser = null;
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  await page.evaluateOnNewDocument(() => localStorage.setItem('yuvomi-locale', 'en'));
  const /** @type {any[]} */ errors = [];
  page.on('pageerror', (/** @type {any} */ err) => errors.push(err.message));
  try {
    await page.goto(`${baseUrl}/__editor-probe.html`);
    await page.waitForFunction(() => /** @type {any} */ (window).__ready === true);
    await page.evaluate((/** @type {any} */ o) => /** @type {any} */ (window).__open(o), options);
    await page.waitForSelector('.month-editor-panel [data-date="2026-12-08"]');
    await probe(page);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

const cell = (/** @type {any} */ day) => `[data-date="${day}"]`;
const pending = (/** @type {any} */ page) => page.$eval('[data-pending-field]', (/** @type {any} */ el) => el.value);
const pendingCount = async (/** @type {any} */ page) => JSON.parse((await pending(page)) || '[]').reduce((/** @type {any} */ n, /** @type {any} */ [, list]) => n + list.length, 0);
const text = (/** @type {any} */ page, /** @type {any} */ selector) => page.$eval(selector, (/** @type {any} */ el) => el.textContent.trim());
const focusedDay = (/** @type {any} */ page) => page.evaluate(() => /** @type {any} */ (document.activeElement)?.dataset?.date ?? null);
const closed = (/** @type {any} */ page) => page.waitForFunction(() => /** @type {any} */ (window).__done === true && !document.querySelector('.month-editor-panel'));

test('Palette: Einrichten-Reihenfolge (mit Uhrzeit nach Beginn, dann ganztaegig), Ziffern an den Pinseln', () => withEditor(async (/** @type {any} */ page) => {
  const brushes = await page.$$eval('[data-brush]', (/** @type {any} */ list) => list.map((/** @type {any} */ el) => [el.dataset.brush, el.querySelector('.month-editor__key')?.textContent ?? '']));
  assert.deepEqual(brushes, [['type:1', '1'], ['type:4', '2'], ['type:2', '3'], ['type:3', '4'], ['free', '0'], ['clear', '']]);
}));

test('Sofort Escape nach dem Oeffnen fragt nicht nach "Aenderungen verwerfen" (Dirty-Basis stimmt)', () => withEditor(async (/** @type {any} */ page) => {
  assert.equal(await pending(page), '');
  await page.keyboard.press('Escape');
  await closed(page);
}));

test('Moduswechsel und Pinsel: Segment, Hinweis und aria-pressed folgen', () => withEditor(async (/** @type {any} */ page) => {
  assert.equal(await page.$eval('[data-mode="paint"]', (/** @type {any} */ el) => el.classList.contains('is-active')), true);
  await page.click('[data-brush="type:2"]');
  assert.equal(await page.$eval('[data-brush="type:2"]', (/** @type {any} */ el) => el.getAttribute('aria-pressed')), 'true');
  const paintHint = await text(page, '[data-hint]');
  await page.click('[data-mode="sequence"]');
  assert.equal(await page.$eval('[data-mode="sequence"]', (/** @type {any} */ el) => el.classList.contains('is-active')), true);
  assert.notEqual(await text(page, '[data-hint]'), paintHint);
  assert.equal(await page.$eval('[data-brush="type:2"]', (/** @type {any} */ el) => el.getAttribute('aria-pressed')), 'false', 'in Tag fuer Tag ist kein Pinsel gewaehlt');
}));

test('Malen: Pinsel, Tag antippen; gleicher Wert wie gespeichert tut nichts; Ctrl+Z nimmt zurueck', () => withEditor(async (/** @type {any} */ page) => {
  await page.click('[data-brush="type:1"]');
  await page.click(cell('2026-12-08'));
  assert.equal(await pendingCount(page), 1);
  assert.equal(await text(page, '[data-save]'), 'Save (1)');
  await page.click('[data-brush="type:2"]');
  await page.click(cell('2026-12-02')); // schon als Late gespeichert
  assert.equal(await pendingCount(page), 1);
  await page.keyboard.down('Control'); await page.keyboard.press('z'); await page.keyboard.up('Control');
  assert.equal(await pending(page), '');
}));

test('Tag fuer Tag: Pinsel fuellt den Cursor-Tag und rueckt weiter', () => withEditor(async (/** @type {any} */ page) => {
  await page.click('[data-mode="sequence"]');
  await page.click(cell('2026-12-08'));
  await page.click('[data-brush="type:1"]');
  await page.click('[data-brush="free"]');
  assert.equal(await pendingCount(page), 2);
  assert.match(await page.$eval(cell('2026-12-09'), (/** @type {any} */ el) => el.getAttribute('aria-label')), /Free day/);
  assert.equal(await page.$eval(cell('2026-12-10'), (/** @type {any} */ el) => el.classList.contains('is-next')), true);
}));

test('Tastatur: 1-9 setzt die Schicht und rueckt den Fokus, 0 frei, Backspace verwirft', () => withEditor(async (/** @type {any} */ page) => {
  await page.focus(cell('2026-12-21'));
  await page.keyboard.press('1');
  assert.equal(await focusedDay(page), '2026-12-22');
  await page.keyboard.press('0');
  assert.equal(await pendingCount(page), 2);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Backspace');
  assert.equal(await pendingCount(page), 1, 'Leeren eines ungespeicherten Tags nimmt ihn wieder heraus');
}));

test('Nach einer Mausgeste, die auf einem anderen Tag endet, malt das naechste Enter auf der Tastatur', () => withEditor(async (/** @type {any} */ page) => {
  await page.click('[data-brush="type:1"]');
  const centre = async (/** @type {any} */ day) => { const b = await (await page.$(cell(day))).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
  const [x1, y1] = await centre('2026-12-08');
  const [x2, y2] = await centre('2026-12-09');
  await page.mouse.move(x1, y1); await page.mouse.down(); await page.mouse.move(x2, y2, { steps: 4 }); await page.mouse.up();
  assert.equal(await pendingCount(page), 2, 'der Zug malt beide Tage');
  await page.focus(cell('2026-12-15'));
  await page.keyboard.press('Enter');
  assert.equal(await pendingCount(page), 3, 'das erste Enter wird nicht verschluckt');
}));

test('Speichern: EIN Bulk-PUT, Seite darunter neu geladen UND neu gezeichnet, Toast mit Zahl, Promise aufgeloest', () => withEditor(async (/** @type {any} */ page) => {
  await page.click('[data-brush="type:1"]');
  await page.click(cell('2026-12-08')); await page.click(cell('2026-12-09'));
  await page.click('[data-brush="free"]');
  await page.click(cell('2026-12-10'));
  await page.click('[data-brush="clear"]');
  await page.click(cell('2026-12-02'));
  await page.click('[data-save]');
  await closed(page);
  assert.deepEqual(writes, [{ user_id: 1, days: [{ date_key: '2026-12-08', shift_type_id: 1 }, { date_key: '2026-12-09', shift_type_id: 1 }, { date_key: '2026-12-10', shift_type_id: null }], clear: ['2026-12-02'] }]);
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__calls), { reload: 1, render: 1 });
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__toasts), [['4 days saved', 'success']]);
}));

test('Speichern ohne Aenderung schliesst nur, ohne Anfrage', () => withEditor(async (/** @type {any} */ page) => {
  await page.click('[data-save]');
  await closed(page);
  assert.deepEqual(writes, []);
}));

test('Verwerfen-Wacht: Escape mit ungespeicherten Tagen fragt, "Discard" schliesst, die Frage haelt den Editor offen', () => withEditor(async (/** @type {any} */ page) => {
  await page.click('[data-brush="type:1"]');
  await page.click(cell('2026-12-08'));
  await page.keyboard.press('Escape');
  await page.waitForSelector('.btn--danger');
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__done), false);
  // Rueckfragen nehmen 350 ms lang keinen Zeigerklick an (POINTER_DEAD_TIME_MS).
  await new Promise((resolve) => setTimeout(resolve, 500));
  await page.click('.btn--danger');
  await closed(page);
  assert.deepEqual(writes, []);
}));

test('Teilfehler: die Gespeicherte verlaesst den Ungespeichert-Stand, die Fusszeile nennt Sam, der Toast nennt beide', () => withEditor(async (/** @type {any} */ page) => {
  await page.click('[data-brush="type:1"]');
  await page.click(cell('2026-12-08'));
  await page.select('[name="user"]', '2');
  await page.waitForFunction(() => /** @type {any} */ (document.querySelector('[name="user"]')).value === '2');
  await page.click('[data-brush="type:2"]');
  await page.click(cell('2026-12-09'));
  await page.select('[name="user"]', '1');
  await page.waitForFunction(() => /** @type {any} */ (document.querySelector('[name="user"]')).value === '1');
  failUser = 2;
  await page.click('[data-save]');
  await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length === 1 && /** @type {any} */ (window).__toasts[0][1] === 'danger');
  const toasts = await page.evaluate(() => /** @type {any} */ (window).__toasts);
  assert.match(toasts[0][0], /Alex/, 'ein Toast nennt, wer gespeichert ist');
  assert.match(toasts[0][0], /Sam/, 'und wer offen bleibt');
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__done), false, 'der Editor bleibt fuer den Rest offen');
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__calls), { reload: 1, render: 1 });
  assert.match(await text(page, '[data-changes-text]'), /Sam/);
  assert.equal(await pendingCount(page), 1);
  assert.equal(await page.$eval('[data-undo]', (/** @type {any} */ el) => el.disabled), false, 'Sams Strich ist noch rueckgaengig');
  await page.click('[data-undo]');
  await page.waitForFunction(() => /** @type {any} */ (document.querySelector('[name="user"]')).value === '2');
  assert.equal(await pending(page), '');
}));

test('Teilfehler mit gescheitertem Neuladen: EIN Toast nennt die Gespeicherte, den Offenen, den Fehler und das Neuladen', () => withEditor(async (/** @type {any} */ page) => {
  await page.click('[data-brush="type:1"]');
  await page.click(cell('2026-12-08'));
  await page.select('[name="user"]', '2');
  await page.waitForFunction(() => /** @type {any} */ (document.querySelector('[name="user"]')).value === '2');
  await page.click('[data-brush="type:2"]');
  await page.click(cell('2026-12-09'));
  await page.select('[name="user"]', '1');
  await page.waitForFunction(() => /** @type {any} */ (document.querySelector('[name="user"]')).value === '1');
  failUser = 2;
  await page.evaluate(() => { /** @type {any} */ (window).__failReload = true; });
  await page.click('[data-save]');
  await page.waitForFunction(() => /** @type {any} */ (window).__calls.reload === 1);
  await page.waitForFunction(() => /** @type {any} */ (window).__toasts.length === 1 && /** @type {any} */ (window).__toasts[0][1] === 'danger');
  const [[message, tone]] = await page.evaluate(() => /** @type {any} */ (window).__toasts);
  assert.equal(tone, 'danger', 'der zuletzt gezeigte Toast ist der kombinierte, nicht die Warnung des Neuladens');
  assert.match(message, /Alex/, 'er nennt, wer gespeichert ist');
  assert.match(message, /Sam/, 'wer offen bleibt');
  assert.match(message, /reload|refresh/i, 'und dass das Neuladen scheiterte');
}));

const answer = async (/** @type {any} */ page, /** @type {any} */ label) => {
  await page.waitForFunction(() => { const p = [...document.querySelectorAll('.modal-panel')].at(-1); return p && !p.classList.contains('month-editor-panel'); });
  // Rueckfragen nehmen 350 ms lang keinen Zeigerklick an (POINTER_DEAD_TIME_MS).
  await new Promise((resolve) => setTimeout(resolve, 500));
  const clicked = await page.evaluate((/** @type {any} */ text) => {
    const panels = [...document.querySelectorAll('.modal-panel')];
    const button = [.../** @type {any} */ (panels.at(-1)).querySelectorAll('button')].find((b) => b.textContent.trim() === text);
    button?.click();
    return Boolean(button);
  }, label);
  assert.equal(clicked, true, `Knopf "${label}" in der Rueckfrage`);
};

test('Notiz/Feldwerte: Abbrechen schickt nichts und laesst alles ungespeichert, "Save" speichert genau einmal', () => withEditor(async (/** @type {any} */ page) => {
  await page.click('[data-brush="type:2"]');
  await page.click(cell('2026-12-03')); // Early mit Feldwert -> Late: Feldwerte gehen verloren
  await page.click('[data-brush="clear"]');
  await page.click(cell('2026-12-04')); // Override mit Notiz leeren: Notiz geht verloren
  assert.equal(await page.$eval(cell('2026-12-04'), (/** @type {any} */ el) => /note|Note/i.test(el.getAttribute('aria-label'))), true, 'der Tag traegt den Notiz-Hinweis im Namen');
  await page.click('[data-save]');
  await answer(page, 'Cancel');
  await page.waitForSelector('.month-editor-panel');
  assert.deepEqual(writes, [], 'Abbrechen schickt keine Anfrage');
  assert.equal(await pendingCount(page), 2, 'die Aenderungen bleiben ungespeichert im Editor');
  await new Promise((resolve) => setTimeout(resolve, 600));
  await page.click('[data-save]');
  await answer(page, 'Save');
  await closed(page);
  assert.deepEqual(writes, [{ user_id: 1, days: [{ date_key: '2026-12-03', shift_type_id: 2 }], clear: ['2026-12-04'] }], 'genau eine Anfrage');
  assert.deepEqual(await page.evaluate(() => /** @type {any} */ (window).__calls), { reload: 1, render: 1 });
}));

test('Zaehler der Pinsel zaehlen wie die Summen (Zusatz-/Mehrfachzeilen), nicht nur den ersten Eintrag', () => withEditor(async (/** @type {any} */ page) => {
  const count = (/** @type {any} */ brush) => page.$eval(`[data-brush="${brush}"] [data-count]`, (/** @type {any} */ el) => el.textContent);
  assert.equal(await count('type:1'), '4', 'Dec 3, Dec 4, die Zusatzschicht am 10. und die erste Zeile des 11.');
  assert.equal(await count('type:2'), '2', 'Dec 2 und die zweite Zeile des 11.');
}));

test('Tage ausserhalb des Monats tragen weder Notiz- noch Zusatzmarke und keine Schicht', () => withEditor(async (/** @type {any} */ page) => {
  assert.equal(await page.$eval(cell('2026-11-30'), (/** @type {any} */ el) => el.classList.contains('is-outside')), true, 'Vorbedingung: der 30.11. ist ein Randtag');
  assert.equal(await page.$eval(cell('2026-11-30'), (/** @type {any} */ el) => el.querySelectorAll('.month-editor__note, .month-editor__extra, .schedule-shift').length), 0);
  assert.equal(await page.$eval(cell('2026-12-04'), (/** @type {any} */ el) => el.querySelectorAll('.month-editor__note').length), 1, 'ein Tag im Monat zeigt seine Notizmarke weiter');
}));

// Endpruefung m12: das Raster blieb waehrend des Speicherns bedienbar; ein Strich dort wurde vom Schreibvorgang geloescht oder verworfen.
test('Waehrend des Speicherns ist das Raster gesperrt und nimmt keinen Strich an', () => withEditor(async (/** @type {any} */ page) => {
  slowSave = true;
  try {
    await page.click('[data-brush="type:1"]');
    await page.click(cell('2026-12-08'));
    await page.click('[data-save]');
    await page.waitForFunction(() => document.querySelector('[data-grid]')?.hasAttribute('inert'));
    await page.$eval(cell('2026-12-09'), (/** @type {any} */ el) => el.click());
    await page.keyboard.down('Control'); await page.keyboard.press('z'); await page.keyboard.up('Control');
    await closed(page);
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0].days.map((/** @type {any} */ day) => day.date_key), ['2026-12-08'], 'der Strich waehrend des Speicherns gehoert nicht dazu');
  } finally { slowSave = false; }
}));

// Nits der Endpruefung: ein Randtag nennt in seinem Namen keine Schicht, und eine Person ohne Schreibrecht oeffnet nie still den eigenen Monat.
test('Randtag: der Name nennt nur das Datum', () => withEditor(async (/** @type {any} */ page) => {
  const label = await page.$eval(cell('2026-11-30'), (/** @type {any} */ el) => el.getAttribute('aria-label'));
  assert.doesNotMatch(label, /Early|Late|Randtag|Note/i, label);
}));

test('openMonthEditor fuer eine Person ohne Schreibrecht oeffnet nichts', async () => {
  const page = await browser.newPage();
  try {
    await page.setViewport({ width: 1280, height: 900 });
    await page.evaluateOnNewDocument(() => localStorage.setItem('yuvomi-locale', 'en'));
    await page.goto(`${baseUrl}/__editor-probe.html`);
    await page.waitForFunction(() => /** @type {any} */ (window).__ready === true);
    await page.evaluate(() => /** @type {any} */ (window).__open({ userId: 99, month: '2026-12' }));
    await new Promise((resolve) => setTimeout(resolve, 600));
    assert.equal(await page.$('.month-editor-panel'), null);
  } finally { await page.close(); }
});
