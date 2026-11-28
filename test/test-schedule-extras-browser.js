/**
 * Browser-Sonde: Zusatzschichten im Tagesblatt (public/pages/schedule/day-sheet.js) - Bearbeiten und Loeschen wie in der
 * alten Planungsliste. Echter Chromium gegen die echten Quellmodule, die API ist ein Stub.
 * Geprueft: Bearbeiten speichert (Gruppe: neue Zeilen zuerst, dann die alten loeschen) und laedt die Seite darunter neu,
 * Loeschen fragt, loescht JEDE Zeile der Gruppe und zeigt EINEN Toast (auch nach einem Fehler in der Mitte), Nur-Lesen sieht
 * die Karte ohne Aktionen.
 * Ausfuehren: npm run test:schedule-extras-browser
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import puppeteer from 'puppeteer';
import { launchBrowser } from '../scripts/lib/chrome-executable.js';
import { fileURLToPath } from 'node:url';

const PUBLIC = fileURLToPath(new URL('../public', import.meta.url));
const TYPES = [
  { id: 1, name: 'Early', short_code: 'E', start_time: '06:00', end_time: '14:00', color: '#0891B2', fields: [] },
  { id: 2, name: 'On call', short_code: 'B', start_time: '18:00', end_time: '22:00', color: '#D97706', fields: [] },
];
// Drei aufeinanderfolgende Tage Bereitschaft = EINE Gruppe (ids 11-13); der 20. ist eine eigene.
const EXTRAS = [11, 12, 13].map((id, i) => ({ id, user_id: 1, date_key: `2026-12-0${i + 2}`, shift_type_id: 2, note: 'Pager', reminder_offset_minutes: null, field_values: {} }))
  .concat([{ id: 20, user_id: 1, date_key: '2026-12-20', shift_type_id: 2, note: 'Pager', reminder_offset_minutes: null, field_values: {} }]);
const calls = [];
const loads = { extras: 0 };
let failDelete = null;
let failLoad = false;
let server;
let baseUrl;
let browser;

before(async () => {
  const app = express();
  app.use(express.json());
  app.get('/api/v1/schedule/entries', (req, res) => {
    const day = req.query.from;
    res.json({ data: { entries: EXTRAS.filter((e) => e.date_key === day).map((e) => ({ user_id: e.user_id, date_key: e.date_key, source: 'extra', extra_id: e.id, shift_type_id: e.shift_type_id, note: e.note, field_values: {} })), warnings: [] } });
  });
  app.get('/api/v1/schedule/extras', (_req, res) => { loads.extras += 1; if (failLoad) return res.status(500).json({ error: 'offline', code: 500 }); res.json({ data: EXTRAS }); });
  app.get('/api/v1/schedule/shift-types', (_req, res) => res.json({ data: TYPES }));
  app.get('/api/v1/auth/users', (_req, res) => res.json({ data: [{ id: 1, display_name: 'Alex' }] }));
  app.post('/api/v1/schedule/extras', (req, res) => { calls.push(['POST', '/extras', req.body]); res.json({ data: { id: 99 } }); });
  app.post('/api/v1/schedule/extras/fill', (req, res) => { calls.push(['POST', '/extras/fill', req.body]); res.json({ data: { written: 3 } }); });
  app.delete('/api/v1/schedule/extras/:id', (req, res) => {
    calls.push(['DELETE', `/extras/${req.params.id}`]);
    if (failDelete === Number(req.params.id)) return res.status(500).json({ error: 'boom', code: 500 });
    res.json({ data: {} });
  });
  app.use('/api/v1', (_req, res) => res.json({ data: [] }));
  app.get('/__sheet-probe.html', (_req, res) => res.type('html').send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8">${['tokens', 'layout', 'typography', 'panel', 'schedule'].map((name) => `<link rel="stylesheet" href="/styles/${name}.css">`).join('')}</head>
<body><main id="c"></main><script type="module">
  import { initI18n } from '/i18n.js';
  import { setPermissions } from '/permissions.js';
  await initI18n();
  const params = new URLSearchParams(location.search);
  setPermissions({ admin: !params.get('ro'), modules: { schedule: params.get('ro') ? 'read' : 'write' }, widgets: {}, capabilities: {} });
  await import('/components/datepicker.js');
  const shared = await import('/pages/schedule/shared.js');
  shared.setState({ ...shared.state, types: ${JSON.stringify(TYPES)}, users: [{ id: 1, display_name: 'Alex' }], extras: ${JSON.stringify(EXTRAS)} });
  shared.setCurrentUserId(1);
  shared.setCanManageOthers(true);
  // Die echte Huelle (Dialoge, Speichern, Neuladen) - nur die Anzeige-Folgen zaehlt der Test am Server und am Toast.
  const page = await import('/pages/schedule.js');
  await page.render(document.getElementById('c'), { user: { id: 1, role: 'admin' } });
  window.__page = page;
  window.__toasts = [];
  // Die App haelt EINEN Rueckmelde-Toast: ein neuer ersetzt den alten, der Fake bildet das nach.
  window.yuvomi = { showToast: (message, tone) => { window.__toasts = [[message, tone]]; } };
  window.__open = async (dateKey) => {
    const { openDaySheet } = await import('/pages/schedule/day-sheet.js');
    window.__promise = openDaySheet({ userId: 1, dateKey });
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

async function withSheet(dateKey, probe, { readOnly = false } = {}) {
  calls.length = 0;
  loads.extras = 0;
  failDelete = null;
  failLoad = false;
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  await page.evaluateOnNewDocument(() => localStorage.setItem('yuvomi-locale', 'en'));
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  try {
    await page.goto(`${baseUrl}/__sheet-probe.html${readOnly ? '?ro=1' : ''}`);
    await page.waitForFunction(() => window.__ready === true);
    loads.extras = 0;
    await page.evaluate((key) => window.__open(key), dateKey);
    await page.waitForSelector('.day-sheet');
    await probe(page);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

// Rueckfragen nehmen 350 ms lang keinen Zeigerklick an (POINTER_DEAD_TIME_MS).
const answer = async (page, label) => {
  await page.waitForFunction(() => document.querySelector('.modal-panel--confirm, .confirm-modal, .modal-panel [data-confirm], .modal-panel') !== null);
  await new Promise((resolve) => setTimeout(resolve, 500));
  const clicked = await page.evaluate((text) => {
    const button = [...[...document.querySelectorAll('.modal-panel')].at(-1).querySelectorAll('button')].find((b) => b.textContent.trim() === text);
    button?.click();
    return Boolean(button);
  }, label);
  assert.equal(clicked, true, `Knopf "${label}"`);
};
const extraButtons = (page) => page.$$eval('.day-sheet__extras [data-day-action]', (list) => list.map((b) => b.dataset.dayAction));

test('Bearbeiten oeffnet den Gruppen-Dialog mit dem ganzen Bereich und speichert: neue Zeilen zuerst, dann die alten loeschen, Seite neu', () => withSheet('2026-12-03', async (page) => {
  assert.deepEqual(await extraButtons(page), ['extra-edit', 'extra-delete']);
  await page.click('[data-day-action="extra-edit"]');
  await page.waitForSelector('form[data-form="extra-edit-range"]');
  assert.equal(await page.$eval('[name="ids"]', (el) => el.value), '11,12,13', 'der ganze Bereich, nicht nur der Tag des Blatts');
  assert.equal(await page.$eval('[name="from"]', (el) => el.value), '2026-12-02');
  assert.equal(await page.$eval('[name="to"]', (el) => el.value), '2026-12-04');
  await page.$eval('[name="note"]', (el) => { el.value = 'Pager 2'; });
  await page.evaluate(() => document.querySelector('form[data-form="extra-edit-range"]').requestSubmit());
  await page.waitForFunction(() => window.__toasts.length === 1);
  assert.deepEqual(calls.map((c) => c.slice(0, 2).join(' ')), ['POST /extras/fill', 'DELETE /extras/11', 'DELETE /extras/12', 'DELETE /extras/13']);
  assert.equal(calls[0][2].note, 'Pager 2');
  assert.deepEqual({ from: calls[0][2].from, to: calls[0][2].to, shift_type_id: calls[0][2].shift_type_id }, { from: '2026-12-02', to: '2026-12-04', shift_type_id: 2 });
  assert.equal(loads.extras, 1, 'die Seite darunter wurde neu geladen');
  assert.equal((await page.evaluate(() => window.__toasts))[0][1], 'success');
}));

test('Loeschen fragt zuerst; Abbrechen loescht nichts', () => withSheet('2026-12-03', async (page) => {
  await page.click('[data-day-action="extra-delete"]');
  await answer(page, 'Cancel');
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual(calls, []);
}));

test('Loeschen nimmt jede Zeile der Gruppe, laedt neu und zeigt EINEN Erfolgs-Toast', () => withSheet('2026-12-03', async (page) => {
  await page.click('[data-day-action="extra-delete"]');
  await answer(page, 'Delete');
  await page.waitForFunction(() => window.__toasts.length === 1);
  assert.deepEqual(calls.map((c) => c.join(' ')), ['DELETE /extras/11', 'DELETE /extras/12', 'DELETE /extras/13']);
  assert.equal(loads.extras, 1, 'die Seite darunter wurde neu geladen');
  assert.equal((await page.evaluate(() => window.__toasts))[0][1], 'success');
}));

test('Eine Zusatzschicht allein steht fuer sich: der 20. loescht nur seine Zeile', () => withSheet('2026-12-20', async (page) => {
  await page.click('[data-day-action="extra-delete"]');
  await answer(page, 'Delete');
  await page.waitForFunction(() => window.__toasts.length === 1);
  assert.deepEqual(calls.map((c) => c.join(' ')), ['DELETE /extras/20']);
}));

test('Scheitert eine Zeile mitten im Loeschen und das Neuladen auch, bleibt EIN Fehler-Toast (Muster 13)', () => withSheet('2026-12-03', async (page) => {
  failDelete = 12;
  failLoad = true;
  await page.click('[data-day-action="extra-delete"]');
  await answer(page, 'Delete');
  await page.waitForFunction(() => window.__toasts.length === 1);
  await page.waitForFunction(() => window.__toasts[0][1] === 'danger');
  assert.deepEqual(calls.map((c) => c.join(' ')), ['DELETE /extras/11', 'DELETE /extras/12'], 'nach dem Fehler wird nicht weiter geloescht');
  assert.equal((await page.evaluate(() => window.__toasts))[0][1], 'danger', 'zuletzt steht der Fehler, nicht ein Erfolg');
  assert.equal(loads.extras, 1, 'trotzdem wurde neu geladen');
}));

test('Nur-Lesen sieht die Zusatzschicht ohne Aktionen', () => withSheet('2026-12-03', async (page) => {
  assert.equal(await page.$$eval('.day-sheet__extras .day-sheet__shift', (l) => l.length), 1, 'die Karte steht');
  assert.deepEqual(await extraButtons(page), []);
}, { readOnly: true }));
