// Der Monats-Editor (Diskussion #2962): unregelmaessige Dienstplaene eintragen, ohne
// je Tag einen Dialog. Eine Schicht aus der Palette waehlen und Tage antippen (Maus:
// ueber mehrere ziehen) - oder "Tag fuer Tag": der Reihe nach antippen, der Cursor
// rueckt mit jeder Schicht weiter. Gespeichert wird einmal je Person ueber
// PUT /schedule/overrides/bulk; bis dahin steht alles als "ungespeichert" im Raster.
// Zustand und Speicherlogik: month-editor-state.js (DOM-frei, getestet).
import type { MonthEditorSession } from './types.ts';
import type { SchedulePerson, ShiftType, UiEvent } from './types.ts';
import { api } from '/api.js';
import { t, formatMonthYear } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { openModal, closeModal, confirmOverModal, captureModalContext } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { isApplePlatform } from '/shell/router/shortcuts.ts';
import { periodStepperHtml, syncPeriodReset } from '/utils/period-stepper.ts';
import { todayKey, addLocalDays, weekStartIndex, weekdayOrder, isWeekendKey } from '/shared/date.ts';
import { dateText } from '/utils/date-format.ts';
import { attachSegmentIndicator } from '/utils/segment-indicator.ts';
import { state as pageState, canWrite, readOnly, shiftCode, shiftUnitHtml, tally, formatHours, clockLabel, scheduleErrorMessage, requestReload, renderSchedulePage, shiftTypeGroups, weekdayShortByIndex } from './shared.ts';
import {
  FREE, CLEAR, typeValue, typeIdOf, monthOf, monthStart, shiftMonth, gridDays, nextDayInMonth,
  buildBaseline, createEditorState, setBaseline, viewOf, beginStroke, endStroke, applyValue, undoStroke,
  pendingCount, pendingByUser, pendingSignature, valueCounts, monthEntries, detailLoss, savePending, valueForKey,
} from './month-editor-state.ts';
import { safeHexColor } from '/utils/color.ts';
import { rotationTypeIdsOn } from './rotation.ts';

const EDITOR_NS = 'schedule.editor.';
type CellView = ReturnType<typeof viewOf>;
const te = (key: string, params?: Record<string, unknown>) => t(EDITOR_NS + key, params);

let ed: MonthEditorSession = null as unknown as MonthEditorSession;

// Only asked while the editor is open.
const panel = () => document.querySelector<HTMLElement>('.modal-panel.month-editor-panel')!;
const cellEl = (dateKey: string) => panel()?.querySelector<HTMLElement>(`[data-date="${dateKey}"]`) ?? null;
const icons = (el: HTMLElement) => window.lucide?.createIcons({ el });
const isRtl = () => document.documentElement?.dir === 'rtl';

function replaceHtml(el: HTMLElement, html: string) {
  el.replaceChildren();
  el.insertAdjacentHTML('beforeend', html);
}

// ---------------------------------------------------------------------------
// Laden
// ---------------------------------------------------------------------------

// Der Grundstand wird je Person und Monat EINMAL geladen: aendert sich der Rhythmus woanders, waehrend der Editor offen ist,
// gilt hier der alte Stand (ein Strich, der ihm gleicht, faellt als "nichts zu tun" weg).
async function ensureBaseline(userId: number, month: string) {
  const key = `${userId}|${month}`;
  if (ed.loaded.has(key)) return;
  const session = ed;
  const days = gridDays(month, ed.weekStart);
  const response = await api.get(`/schedule/entries?from=${days[0]}&to=${days[days.length - 1]}&user_id=${userId}`);
  if (ed !== session) return;
  setBaseline(ed.st, userId, buildBaseline(response?.data?.entries ?? [], days));
  ed.loaded.add(key);
}

async function loadPeople() {
  let people: SchedulePerson[] = [];
  try { people = (await api.get('/schedule/household-members'))?.data ?? []; } catch { people = []; }
  if (!people.length) people = pageState.users;
  return people.filter((person: SchedulePerson) => canWrite(person.id));
}

// ---------------------------------------------------------------------------
// Markup
// ---------------------------------------------------------------------------

function whatText(view: CellView) {
  if (view.source === 'cleared') return te('backToPlan');
  if (view.value === FREE) return t('schedule.freeDay');
  if (view.value) return ed.typeById.get(typeIdOf(view.value))?.name ?? '';
  return te('cellEmpty');
}

function cellLabel(dateKey: string, view: CellView) {
  let text = whatText(view);
  if (view.source === 'pattern') text = te('cellFromPlan', { what: text });
  if (view.hasNote || view.hasFields) text = te('cellWithNote', { what: text });
  if (view.pending) text = te('cellPending', { what: text });
  return `${dateText(dateKey, { weekday: true, year: true })}: ${text}`;
}

function shiftHtml(view: CellView) {
  if (view.source === 'cleared') {
    return `<span class="month-editor__cleared" title="${esc(te('backToPlan'))}"><i data-lucide="rotate-ccw" aria-hidden="true"></i><span class="month-editor__cleared-text">${esc(te('backToPlan'))}</span></span>`;
  }
  const plan = view.source === 'pattern';
  // Ein Stundenplan-Tag zeigt alle seine Zeilen, nicht nur die erste.
  return view.rowValues.map((value) => {
    if (value === FREE) return shiftUnitHtml(null, { variant: 'block', free: true, plan });
    const type = ed.typeById.get(typeIdOf(value));
    return type ? shiftUnitHtml(type, { variant: 'block', plan }) : '';
  }).join('');
}

function cellClasses(dateKey: string, view: CellView) {
  const classes = ['month-editor__day'];
  if (monthOf(dateKey) !== ed.month) classes.push('is-outside');
  else if (isWeekendKey(dateKey)) classes.push('is-weekend');
  if (dateKey === todayKey()) classes.push('is-today');
  if (view.pending) classes.push('is-pending');
  if (dateKey === ed.cursor) classes.push('is-cursor');
  if (ed.mode === 'sequence' && dateKey === ed.cursor && !ed.sequenceDone) classes.push('is-next');
  return classes.join(' ');
}

// Ein Tag ausserhalb des Monats ist nur Orientierung (kein Pinsel, keine Schicht): auch Notiz- und Zusatzmarke bleiben weg.
function cellHtml(dateKey: string) {
  const view = viewOf(ed.st, ed.userId, dateKey);
  const outside = monthOf(dateKey) !== ed.month;
  return `<button type="button" role="gridcell" class="${cellClasses(dateKey, view)}" data-date="${dateKey}"`
    + ` tabindex="${dateKey === ed.cursor ? '0' : '-1'}"${outside ? ' aria-disabled="true"' : ''}`
    + ` aria-label="${esc(outside ? dateText(dateKey, { weekday: true, year: true }) : cellLabel(dateKey, view))}">`
    + `<span class="month-editor__head"><span class="month-editor__num">${Number(dateKey.slice(8))}</span>`
    + (!outside && (view.hasNote || view.hasFields) ? `<i data-lucide="sticky-note" class="month-editor__note" title="${esc(te('hasNote'))}" aria-hidden="true"></i>` : '')
    + (!outside && view.extras ? `<span class="month-editor__extra" title="${esc(te('extraShift'))}">+${view.extras}</span>` : '')
    + '</span>'
    + `<span class="month-editor__body">${outside ? '' : shiftHtml(view)}</span></button>`;
}

function gridHtml() {
  const days = gridDays(ed.month, ed.weekStart);
  const head = weekdayOrder(ed.weekStart).map((index) => `<span role="columnheader" class="month-editor__weekday">${esc(weekdayShortByIndex(index))}</span>`).join('');
  let html = `<div class="month-editor__week month-editor__week--head" role="row">${head}</div>`;
  for (let index = 0; index < days.length; index += 7) {
    html += `<div class="month-editor__week" role="row">${days.slice(index, index + 7).map(cellHtml).join('')}</div>`;
  }
  return html;
}

function brushHtml(value: string, { code = '', name, meta = '', color = null, icon = null, kind = '', key = '' }: { code?: string; name: string; meta?: string; color?: string | null; icon?: string | null; kind?: string; key?: string }) {
  return `<button type="button" class="month-editor__brush${kind ? ` month-editor__brush--${kind}` : ''}" data-brush="${esc(value)}" aria-pressed="false"${color ? ` style="--shift-color:${esc(color)}"` : ''}>`
    + (icon
      ? `<span class="month-editor__code month-editor__code--icon" aria-hidden="true"><i data-lucide="${icon}"></i></span>`
      : `<span class="month-editor__code" aria-hidden="true">${esc(code)}</span>`)
    + `<span class="month-editor__brush-text"><span class="month-editor__brush-name">${esc(name)}</span>${meta ? `<span class="month-editor__brush-span">${esc(meta)}</span>` : ''}</span>`
    + (key ? `<kbd class="month-editor__key" aria-hidden="true">${esc(key)}</kbd>` : '')
    + '<span class="month-editor__count" data-count hidden aria-hidden="true"></span><span class="sr-only" data-count-sr></span></button>';
}

function paletteHtml() {
  const brushes = ed.types.map((type: ShiftType, index: number) => brushHtml(typeValue(type.id), { code: shiftCode(type), name: type.name, meta: clockLabel(type), color: safeHexColor(type.color), key: index < 9 ? String(index + 1) : '' }))
    .join('')
    + brushHtml(FREE, { code: '\u2013', name: t('schedule.freeDay'), kind: 'free', key: '0' })
    + brushHtml(CLEAR, { name: te('brushClear'), meta: te('brushClearMeta'), icon: 'eraser', kind: 'clear' });
  const mode = (id: string, icon: string, label: string) => `<button type="button" class="segmented__item" data-mode="${id}" aria-pressed="false"><i data-lucide="${icon}" aria-hidden="true"></i>${esc(label)}</button>`;
  return `<div class="month-editor__palette" data-palette>
      <div class="segmented month-editor__mode" role="group" aria-label="${esc(te('modeLabel'))}">${mode('paint', 'paintbrush', te('modePaint'))}${mode('sequence', 'list-ordered', te('modeSequence'))}</div>
      <p class="month-editor__guide" data-hint aria-live="polite"></p>
      <div class="month-editor__brushes" role="group" aria-label="${esc(te('brushLabel'))}">${brushes}</div>
      <p class="month-editor__total" data-total></p>
      <p class="month-editor__keys">${esc(te('keysHint', { undoKey: isApplePlatform() ? '\u2318Z' : 'Ctrl+Z' }))}</p>
    </div>`;
}

function editorHtml() {
  const options = ed.people.map((person: SchedulePerson) => `<option value="${esc(String(person.id))}"${Number(person.id) === ed.userId ? ' selected' : ''}>${esc(person.display_name || person.username || String(person.id))}</option>`).join('');
  const [year, month] = ed.month.split('-').map(Number);
  return `<form class="month-editor" id="month-editor-form" novalidate>
    <input type="hidden" name="pending" value="" data-pending-field>
    <div class="month-editor__bar">
      <label class="month-editor__person"><span class="month-editor__person-label">${esc(t('schedule.owner'))}</span>
        <select class="form-input" name="user" data-dirty-ignore${ed.people.length < 2 ? ' disabled' : ''}>${options}</select></label>
      <div class="month-editor__stepper">${periodStepperHtml({
        prev: { label: t('calendar.prevMonth'), attrs: { 'data-month-step': '-1' } },
        value: { className: 'month-editor__month', text: formatMonthYear(year, month), live: true },
        next: { label: t('calendar.nextMonth'), attrs: { 'data-month-step': '1' } },
        reset: { className: 'month-editor__reset', label: t('calendar.today'), current: true, attrs: { 'data-month-step': '0' } },
      })}</div>
    </div>
    <div class="month-editor__main">
      <div class="month-editor__calendar">
        <div class="month-editor__grid" role="grid" aria-label="${esc(formatMonthYear(year, month))}" data-grid></div>
        <p class="month-editor__legend" data-legend></p>
      </div>
      ${paletteHtml()}
    </div>
    <div class="modal-panel__footer month-editor__footer">
      <div class="month-editor__changes" aria-live="polite"><span class="month-editor__changes-text" data-changes-text></span><button type="button" class="btn btn--ghost btn--sm" data-undo><i data-lucide="undo-2" aria-hidden="true"></i>${esc(t('common.undo'))}</button></div>
      <button type="button" class="btn btn--secondary" data-action="close-modal">${esc(t('common.cancel'))}</button>
      <button type="submit" class="btn btn--primary" data-save></button>
    </div>
  </form>`;
}

// ---------------------------------------------------------------------------
// Zeichnen
// ---------------------------------------------------------------------------

function legendHtml() {
  const days = gridDays(ed.month, ed.weekStart);
  const hasPlan = days.some((day) => viewOf(ed.st, ed.userId, day).source === 'pattern');
  const sample = shiftUnitHtml(ed.types[0] ?? null, { variant: 'tile', free: !ed.types[0] });
  const plan = shiftUnitHtml(ed.types[0] ?? null, { variant: 'tile', free: !ed.types[0], plan: true });
  return (hasPlan ? `${sample} ${esc(te('legendEntered'))} ${plan} ${esc(te('legendPlan'))} ` : '')
    + `<span class="month-editor__legend-dot"></span> ${esc(te('legendPending'))}`;
}

function renderGrid() {
  const p = panel();
  const body = p.querySelector<HTMLElement>('.modal-panel__body')!;
  const scrollTop = body?.scrollTop ?? 0;
  const [year, month] = ed.month.split('-').map(Number);
  const grid = p.querySelector<HTMLElement>('[data-grid]')!;
  replaceHtml(grid, gridHtml());
  grid.setAttribute('aria-label', formatMonthYear(year, month));
  p.querySelector<HTMLElement>('.month-editor__month')!.textContent = formatMonthYear(year, month);
  replaceHtml(p.querySelector<HTMLElement>('[data-legend]')!, legendHtml());
  syncPeriodReset(p.querySelector<HTMLElement>('.month-editor__stepper')!, { reset: '.month-editor__reset', isCurrent: ed.month === monthOf(todayKey()) });
  icons(p);
  if (body) body.scrollTop = scrollTop;
  refreshChrome();
}

function updateCell(dateKey: string) {
  const cell = cellEl(dateKey);
  if (!cell) return;
  const view = viewOf(ed.st, ed.userId, dateKey);
  cell.className = cellClasses(dateKey, view);
  cell.setAttribute('aria-label', cellLabel(dateKey, view));
  cell.tabIndex = dateKey === ed.cursor ? 0 : -1;
  const body = cell.querySelector<HTMLElement>('.month-editor__body')!;
  replaceHtml(body, monthOf(dateKey) !== ed.month ? '' : shiftHtml(view));
  icons(body);
}

function hintText() {
  if (ed.mode === 'paint') return te('hintPaint');
  return ed.sequenceDone ? te('hintSequenceDone') : te('hintSequence', { date: dateText(ed.cursor, { weekday: true }) });
}

function changesText() {
  const count = pendingCount(ed.st);
  if (!count) return te('changesNone');
  const people = pendingByUser(ed.st);
  // Der Name steht, sobald das Ungespeicherte nicht (nur) die Person auf dem Schirm betrifft.
  const who = people.length > 1 || people.some(({ userId }) => Number(userId) !== ed.userId)
    ? ` · ${people.map(({ userId, count: n }) => `${ed.people.find((person: SchedulePerson) => Number(person.id) === Number(userId))?.display_name ?? ''} ${n}`).join(', ')}`
    : '';
  return te('changesCount', { count }) + who;
}

/** Alles ausser dem Raster: Palette, Hinweis, Summen, Fusszeile, Dirty-Feld. Ohne Neuaufbau, damit der Fokus bleibt. */
function refreshChrome() {
  const p = panel();
  if (!p || !ed) return;
  const counts = valueCounts(ed.st, ed.userId, ed.month);
  for (const brush of p.querySelectorAll<HTMLElement>('[data-brush]')) {
    brush.setAttribute('aria-pressed', String(ed.mode === 'paint' && ed.brush === brush.dataset.brush));
    const badge = brush.querySelector<HTMLElement>('[data-count]')!;
    const n = counts.get(brush.dataset.brush) ?? 0;
    badge.hidden = !n;
    badge.textContent = n ? String(n) : '';
    brush.querySelector<HTMLElement>('[data-count-sr]')!.textContent = n ? ` ${te('countLabel', { count: n })}` : '';
    if (n) badge.title = te('countLabel', { count: n });
  }
  for (const button of p.querySelectorAll<HTMLElement>('[data-mode]')) {
    const active = button.dataset.mode === ed.mode;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  }
  p.querySelector<HTMLElement>('.month-editor')!.dataset.editorMode = ed.mode;
  // Waehrend des Speicherns ist das Raster gesperrt: ein Strich jetzt wuerde vom Schreibvorgang geloescht oder vom Schliessen verworfen.
  p.querySelector<HTMLElement>('[data-grid]')?.toggleAttribute('inert', Boolean(ed.saving));
  ed.segment?.place();
  p.querySelector<HTMLElement>('[data-hint]')!.textContent = hintText();
  const totals = tally(monthEntries(ed.st, ed.userId, ed.month, ed.typeById));
  p.querySelector<HTMLElement>('[data-total]')!.textContent = te('total', { shifts: totals.shifts, hours: formatHours(totals.minutes) });
  const count = pendingCount(ed.st);
  p.querySelector<HTMLElement>('[data-changes-text]')!.textContent = changesText();
  p.querySelector<HTMLButtonElement>('[data-undo]')!.disabled = !ed.st.history.length;
  const save = p.querySelector<HTMLElement>('[data-save]')!;
  save.textContent = ed.saving ? t('common.saving') : (count ? te('saveCount', { count }) : t('common.save'));
  save.setAttribute('aria-busy', String(ed.saving));
  // Der Dirty-Waechter des Modals liest Formularfelder: das Ungespeicherte in
  // ein verstecktes Feld zu spiegeln gibt "Aenderungen verwerfen?" beim Schliessen.
  p.querySelector<HTMLInputElement>('[data-pending-field]')!.value = pendingSignature(ed.st);
  icons(p.querySelector<HTMLElement>('.month-editor__footer')!);
}

// ---------------------------------------------------------------------------
// Eintragen
// ---------------------------------------------------------------------------

function commitStroke() {
  endStroke(ed.st);
  ed.dragging = false;
  refreshChrome();
}

function paint(dateKey: string, value: any) {
  if (ed.saving || monthOf(dateKey) !== ed.month) return false;
  if (!applyValue(ed.st, ed.userId, dateKey, value)) return false;
  updateCell(dateKey);
  return true;
}

function paintOne(dateKey: string, value: any) {
  beginStroke(ed.st);
  paint(dateKey, value);
  commitStroke();
}

function moveCursor(dateKey: string, { focus = true } = {}) {
  if (monthOf(dateKey) !== ed.month) return;
  const previous = ed.cursor;
  ed.cursor = dateKey;
  ed.sequenceDone = false;
  updateCell(previous);
  updateCell(dateKey);
  if (focus) cellEl(dateKey)?.focus();
  if (ed.mode === 'sequence') refreshChrome();
}

/** Tag fuer Tag: die Palette ist die Eingabe - den Cursor-Tag fuellen, weiter zum naechsten. */
function fillCursor(value: any, { focus = false } = {}) {
  if (ed.sequenceDone) return;
  const filled = ed.cursor;
  paintOne(filled, value);
  const next = nextDayInMonth(filled, ed.month);
  if (next) moveCursor(next, { focus });
  else if (ed.mode === 'sequence') { ed.sequenceDone = true; updateCell(filled); refreshChrome(); }
}

function undo() {
  if (ed.saving) return;
  const touched = undoStroke(ed.st);
  if (!touched) return;
  const first = touched[0];
  // Ein Strich einer Person oder eines Monats, die nicht auf dem Schirm stehen: dorthin wechseln, sonst aendert sich nichts Sichtbares.
  if (Number(first.userId) !== ed.userId || monthOf(first.dateKey) !== ed.month) {
    switchView({ userId: Number(first.userId), month: monthOf(first.dateKey), cursor: first.dateKey });
    return;
  }
  for (const { dateKey } of touched) updateCell(dateKey);
  refreshChrome();
}

function setMode(mode: string) {
  ed.mode = mode;
  ed.sequenceDone = false;
  updateCell(ed.cursor);
  refreshChrome();
}

async function switchView({ userId = ed.userId, month = ed.month, cursor }: { userId?: number; month?: string; cursor?: string }) {
  const session = ed;
  const previous = { userId: ed.userId, month: ed.month };
  try {
    await ensureBaseline(userId, month);
  } catch (error) {
    window.yuvomi?.showToast?.(scheduleErrorMessage(error), 'danger');
    const select = panel()?.querySelector<HTMLInputElement>('[name="user"]');
    if (select) select.value = String(previous.userId);
    return;
  }
  if (ed !== session) return;
  ed.userId = userId;
  ed.month = month;
  ed.cursor = cursor ?? (monthOf(todayKey()) === month ? todayKey() : monthStart(month));
  ed.sequenceDone = false;
  const select = panel()?.querySelector<HTMLInputElement>('[name="user"]');
  if (select) select.value = String(userId);
  renderGrid();
}

const switchMonth = (delta: number) => switchView({
  month: delta === 0 ? monthOf(todayKey()) : shiftMonth(ed.month, delta),
});

// ---------------------------------------------------------------------------
// Verdrahten
// ---------------------------------------------------------------------------

function wireClicks(p: HTMLElement) {
  p.addEventListener('click', (event: UiEvent) => {
    const mode = event.target.closest('[data-mode]');
    if (mode) { setMode(mode.dataset.mode); return; }
    const brush = event.target.closest('[data-brush]');
    if (brush) {
      if (ed.mode === 'sequence') fillCursor(brush.dataset.brush);
      else { ed.brush = brush.dataset.brush; refreshChrome(); }
      return;
    }
    const step = event.target.closest('[data-month-step]');
    if (step) { switchMonth(Number(step.dataset.monthStep)); return; }
    if (event.target.closest('[data-undo]')) { undo(); return; }
    const cell = event.target.closest('[data-date]');
    if (!cell || cell.matches('.is-outside')) return;
    // Ein Klick von der Tastatur (detail 0) hat nie eine Ziehgeste hinter sich.
    if (ed.suppressClick && event.detail !== 0) { ed.suppressClick = false; return; }
    ed.suppressClick = false;
    const dateKey = cell.dataset.date;
    if (ed.mode === 'sequence') moveCursor(dateKey, { focus: false });
    else { moveCursor(dateKey, { focus: false }); paintOne(dateKey, ed.brush); }
  });
}

/** Maus/Stift: ueber Tage ziehen malt einen Lauf. Touch bleibt beim Tippen - Ziehen kaempfte mit dem Scrollen und dem Wegwischen des Blatts. */
function wireDrag(p: HTMLElement, signal: AbortSignal) {
  const grid = p.querySelector<HTMLElement>('[data-grid]')!;
  grid.addEventListener('pointerdown', (event: UiEvent) => {
    // Eine Geste, die auf einem anderen Tag endet, loest keinen Klick aus - das Flag darf sie nicht ueberleben.
    ed.suppressClick = false;
    if (ed.mode !== 'paint' || event.pointerType === 'touch' || event.button !== 0) return;
    const cell = event.target.closest('[data-date]');
    if (!cell || cell.matches('.is-outside')) return;
    event.preventDefault();
    ed.dragging = true;
    ed.suppressClick = true;
    beginStroke(ed.st);
    paint(cell.dataset.date!, ed.brush);
    moveCursor(cell.dataset.date, { focus: false });
  });
  p.addEventListener('pointermove', (event: UiEvent) => {
    if (!ed.dragging) return;
    const cell = document.elementFromPoint(event.clientX!, event.clientY!)?.closest?.<HTMLElement>('[data-grid] [data-date]');
    if (cell && !cell.matches('.is-outside')) paint(cell.dataset.date!, ed.brush);
  });
  const finish = () => { if (ed?.dragging) commitStroke(); };
  window.addEventListener('pointerup', finish, { signal });
  window.addEventListener('pointercancel', finish, { signal });
}

function wireKeys(p: HTMLElement) {
  p.querySelector<HTMLElement>('[data-grid]')!.addEventListener('keydown', (event: UiEvent) => {
    const cell = event.target.closest('[data-date]');
    if (!cell || event.ctrlKey || event.metaKey || event.altKey) return;
    ed.suppressClick = false;
    const flip = isRtl() ? -1 : 1;
    const moves = { ArrowLeft: -flip, ArrowRight: flip, ArrowUp: -7, ArrowDown: 7 };
    const move = moves[event.key as keyof typeof moves];
    if (move) {
      event.preventDefault();
      moveCursor(addLocalDays(cell.dataset.date!, move));
      return;
    }
    const value = valueForKey(event.key ?? '', ed.types);
    if (!value) return;
    event.preventDefault();
    if (ed.cursor !== cell.dataset.date) moveCursor(cell.dataset.date, { focus: false });
    if (value === CLEAR) { paintOne(ed.cursor, value); return; }
    fillCursor(value, { focus: true });
  });
  p.addEventListener('keydown', (event: UiEvent) => {
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key?.toLowerCase() === 'z') {
      event.preventDefault();
      undo();
    }
  });
}

const nameOf = (userId: number) => ed.people.find((person: SchedulePerson) => Number(person.id) === Number(userId))?.display_name ?? String(userId);

async function save(event: UiEvent) {
  event.preventDefault();
  if (ed.saving) return;
  const session = ed;
  // Nichts zu speichern: der Primaerknopf bleibt aktiv (Kanon), Speichern schliesst dann nur.
  if (!pendingCount(ed.st)) { await closeModal({ force: true, context: captureModalContext() }); return; }
  // Was Speichern still kostet, wird vorher gesagt: Leeren loescht Notiz und Feldwerte, eine andere Schichtart die Feldwerte.
  // closeOnConfirm: false - der Editor kehrt auch nach "Speichern" zurueck, gespeichert wird danach hier.
  const lost = detailLoss(ed.st);
  if (lost.length && !(await confirmOverModal(te('loseDetails', { count: lost.length }), { confirmLabel: t('common.save'), closeOnConfirm: false }))) return;
  if (ed !== session) return;
  const context = captureModalContext();
  ed.saving = true;
  refreshChrome();
  try {
    const count = await savePending(ed.st, api.put);
    window.yuvomi?.showToast?.(te('saved', { count }), 'success');
    await reloadAfterSave(() => requestReload());
    renderSchedulePage();
    await closeModal({ force: true, context });
  } catch (error) {
    const savedIds: number[] = (error as { savedUserIds?: number[] }).savedUserIds ?? [];
    // Die App haelt EINEN Rueckmelde-Toast, und der zuletzt gezeigte gewinnt: erst nachladen (scheitert das, warnt der Helfer),
    // dann EIN Satz zuletzt - wer schon gespeichert ist, wer offen bleibt, der Fehler und, falls noetig, das gescheiterte Nachladen.
    const reloaded = savedIds.length ? await reloadAfterSave(async () => { await requestReload(); renderSchedulePage(); return true; }) : true;
    let message = scheduleErrorMessage(error);
    if (savedIds.length && ed === session) {
      const open = pendingByUser(ed.st).map(({ userId }) => nameOf(userId));
      message = `${te('savedPartial', { saved: savedIds.map(nameOf).join(', '), open: open.join(', ') })} ${message}`;
    }
    if (!reloaded) message = `${message} ${t('common.savedReloadFailed')}`;
    window.yuvomi?.showToast?.(message, 'danger');
    if (ed !== session) return;
    // Wer schon geschrieben ist, steht nicht mehr als ungespeichert da - sein Grundstand muss neu geladen werden.
    for (const userId of savedIds) for (const key of [...ed.loaded]) if (key.startsWith(`${userId}|`)) ed.loaded.delete(key);
    try { await ensureBaseline(ed.userId, ed.month); } catch { /* der Fehler oben ist schon gemeldet */ }
    if (ed !== session) return;
    ed.saving = false;
    renderGrid();
    refocusAfterRender();
  }
}

/**
 * Oeffnet den Monats-Editor. `month` ist 'YYYY-MM' (Vorgabe: der laufende),
 * `mode` 'paint' | 'sequence'. Aufgeloest, wenn er geschlossen ist (nach dem
 * Speichern oder dem Schliessen).
 */
export async function openMonthEditor({ userId = null, month = null, mode = 'paint' }: { userId?: number | null; month?: string | null; mode?: string } = {}) {
  if (readOnly()) return;
  const people = await loadPeople();
  if (!people.length) return;
  // Eine Person, deren Plan man nicht schreiben darf, oeffnet nie still den eigenen Monat.
  if (userId != null && !people.some((person: SchedulePerson) => Number(person.id) === Number(userId))) return;
  const startMonth = month ?? monthOf(todayKey());
  // Reihenfolge und Tasten 1-9 wie in Einrichten: mit Uhrzeit nach Beginn, dann ganztaegig.
  const types = shiftTypeGroups().flatMap((group) => group.types);
  ed = {
    st: createEditorState({ rotationOf: (userId: number, dateKey: string) => rotationTypeIdsOn(userId, dateKey, pageState.patterns) }),
    people,
    types,
    typeById: new Map(types.map((type) => [Number(type.id), type])),
    userId: Number(people.find((person: SchedulePerson) => Number(person.id) === Number(userId))?.id ?? people[0].id),
    month: startMonth,
    cursor: monthOf(todayKey()) === startMonth ? todayKey() : monthStart(startMonth),
    mode: mode === 'sequence' ? 'sequence' : 'paint',
    brush: types[0] ? typeValue(types[0].id) : FREE,
    weekStart: weekStartIndex(pageState.weekStartPref),
    loaded: new Set(),
    sequenceDone: false,
    dragging: false,
    suppressClick: false,
    saving: false,
    segment: null,
  };
  const session = ed;
  try {
    await ensureBaseline(ed.userId, ed.month);
  } catch (error) {
    window.yuvomi?.showToast?.(scheduleErrorMessage(error), 'danger');
    ed = null as unknown as MonthEditorSession;
    return;
  }
  if (ed !== session) return;
  const abort = new AbortController();
  await new Promise<void>((resolve) => {
    openModal({
      title: te('title'),
      size: 'xl',
      content: editorHtml(),
      initialFocus: 'none',
      onClose: () => { abort.abort(); if (ed === session) ed = null as unknown as MonthEditorSession; resolve(); },
      onSave: (overlay) => {
        const p = overlay.querySelector('.modal-panel') ?? overlay;
        p.classList.add('month-editor-panel');
        session.segment = attachSegmentIndicator(p.querySelector('.month-editor__mode'), { key: 'month-editor-mode' });
        wireClicks(p);
        wireDrag(p, abort.signal);
        wireKeys(p);
        p.querySelector('[name="user"]').addEventListener('change', (event: UiEvent) => switchView({ userId: Number(event.target.value) }));
        p.querySelector('#month-editor-form').addEventListener('submit', save);
        renderGrid();
      },
    });
  });
}
