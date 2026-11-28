// DER TAG ALS BLATT (WP-C, Mein Plan). Vertrag (Brief, Entscheidung 7):
// openDaySheet({ userId, dateKey }) -> Promise, aufgeloest nach dem Schliessen.
// Ein Tipp in der Zeile "Aendern zu" schreibt SOFORT (ein Tag, ein
// Bulk-Aufruf) und bietet "Rueckgaengig" an, das den vorigen Stand genau
// wiederherstellt: eine vorige Ausnahme wird mit ihrer Schichtart
// zurueckgeschrieben, ein Tag aus der Rotation wird wieder ohne Ausnahme.
import { api } from '/api.js';
import { t } from '/i18n.js';
import { dateText, shiftTimeText } from '/utils/date-format.js';
import { esc } from '/utils/html.js';
import { addLocalDays } from '/utils/date.js';
import { shiftTypeLabel } from '/utils/shift-label.js';
import { offerUndo } from '/utils/ux.js';
import { openModal, closeModal, confirmModal, captureModalContext } from '/components/modal.js';
import { canWrite, formatHours, isFullDayShift, isNightShift, openDialog, overview, personDiscHtml, renderSchedulePage, requestReload, scheduleErrorMessage, shiftMinutes, shiftUnitHtml, state, userName } from '/pages/schedule/shared.js';
import { openMonthEditor } from '/pages/schedule/month-editor.js';

const QUICK_FALLBACK_LIMIT = 6;
const QUICK_OWN_LIMIT = 8;
const hasClock = (type) => Boolean(type?.start_time && type?.end_time);

/** Der Schreibweg der Mein-Plan-Aktionen: ein Aufruf, eine Transaktion (PUT /schedule/overrides/bulk). */
export function writeOverrides({ userId, days = [], clear = [] }) {
  return api.put('/schedule/overrides/bulk', { user_id: Number(userId), days, clear });
}

/** Die Ausnahme dieser Person an diesem Tag, wie `GET /schedule/overrides` sie liefert - oder null. */
export function overrideOn(userId, dateKey, overrides = state.overrides) {
  return overrides.find((row) => Number(row.user_id) === Number(userId) && row.date_key === dateKey) ?? null;
}

/** Hat die Person irgendeinen aktiven Rhythmus? Dann heisst "Ausnahme loeschen" "Zurueck zur Rotation". */
export function hasRotation(userId, patterns = state.patterns) {
  return patterns.some((pattern) => Number(pattern.user_id) === Number(userId) && pattern.is_active !== false && pattern.is_active !== 0);
}

/**
 * Die Schichtarten der Zeile "Aendern zu": die eigenen der Person (Arten in ihrem
 * Rhythmus und die zuletzt benutzten), dazu alle ganztaegigen Abwesenheiten.
 * Ohne eigene Arten (neue Person) bleiben die ersten Schichtarten des Haushalts.
 */
export function quickTypes(userId, { types = state.types, patterns = state.patterns, overrides = state.overrides } = {}) {
  const byId = new Map(types.map((type) => [Number(type.id), type]));
  const own = [];
  const remember = (id) => {
    const type = id == null ? null : byId.get(Number(id));
    if (type && !own.includes(type)) own.push(type);
  };
  for (const pattern of patterns) {
    if (Number(pattern.user_id) !== Number(userId) || pattern.is_active === false || pattern.is_active === 0) continue;
    for (const day of [...(pattern.days ?? [])].sort((a, b) => a.position - b.position)) remember(day.shift_type_id);
  }
  // Dazu die zuletzt benutzten Arten (unregelmaessige Plaene tragen im Rhythmus oft nur eine).
  const recent = overrides.filter((row) => Number(row.user_id) === Number(userId)).sort((a, b) => b.date_key.localeCompare(a.date_key));
  for (const row of recent) if (own.length < QUICK_OWN_LIMIT) remember(row.shift_type_id);
  if (!own.length) types.filter(hasClock).slice(0, QUICK_FALLBACK_LIMIT).forEach((type) => remember(type.id));
  for (const type of types) if (!hasClock(type)) remember(type.id);
  return own;
}

/** Was der Tag fuer diese Person gerade ist: Ausnahme, Rotation, nichts. */
export function dayOrigin(userId, entries) {
  const primary = entries.filter((entry) => entry.source !== 'extra');
  const first = primary[0];
  if (!first) return { kind: 'none' };
  if (first.source === 'override') return { kind: hasRotation(userId) ? 'changed' : 'entered' };
  const pattern = state.patterns.find((item) => Number(item.id) === Number(first.pattern_id));
  return { kind: 'rotation', name: pattern?.name ?? '' };
}

function originText(origin) {
  if (origin.kind === 'rotation') return t('schedule.day.originRotation', { name: origin.name });
  if (origin.kind === 'changed') return t('schedule.day.originChanged');
  if (origin.kind === 'entered') return t('schedule.day.originEntered');
  return t('schedule.day.originNone');
}

function fieldTags(entry) {
  const fields = entry.shift_type?.fields ?? [];
  return fields
    .filter((field) => entry.field_values?.[field.id])
    .map((field) => '<span class="day-sheet__tag">' + esc(field.name) + ': ' + esc(entry.field_values[field.id]) + '</span>').join('');
}

function shiftCard(entry, dateKey, { extra = false } = {}) {
  const type = entry.shift_type;
  const free = !type;
  const name = free ? t('schedule.freeDay') : shiftTypeLabel(type);
  let time = '';
  if (type) {
    time = hasClock(type) ? shiftTimeText(type) + (isFullDayShift(type) ? '' : ' · ' + formatHours(shiftMinutes(type))) : t('schedule.allDay');
  }
  const ends = type && (isNightShift(type) || isFullDayShift(type))
    ? '<span class="day-sheet__ends">' + esc(t('schedule.day.endsOn', { day: dateText(addLocalDays(dateKey, 1), { weekday: true }) })) + '</span>' : '';
  const badge = extra ? '<span class="day-sheet__badge">' + esc(t('schedule.extraBadgeLabel')) + '</span>' : '';
  const note = entry.note ? '<span class="day-sheet__note">' + esc(entry.note) + '</span>' : '';
  return '<div class="day-sheet__shift">' + shiftUnitHtml(type, { variant: 'tile', free })
    + '<div class="day-sheet__shift-text"><span class="day-sheet__shift-name">' + esc(name) + badge + '</span>'
    + (time ? '<span class="day-sheet__shift-time">' + esc(time) + '</span>' : '') + ends + note
    + '<span class="day-sheet__tags">' + (type ? fieldTags(entry) : '') + '</span></div></div>';
}

function quickButton(type, selected) {
  const free = !type;
  const label = free ? t('schedule.freeDay') : shiftTypeLabel(type);
  return '<button type="button" class="day-sheet__type" data-day-action="change" data-type-id="' + (free ? '' : esc(String(type.id))) + '"'
    + ' aria-pressed="' + (selected ? 'true' : 'false') + '" aria-label="' + esc(label) + '">'
    + shiftUnitHtml(type, { variant: 'tile', free })
    + '<span class="day-sheet__type-name" aria-hidden="true">' + esc(free ? t('schedule.day.freeShort') : (type.name ?? '')) + '</span></button>';
}

/** Der Inhalt des Blatts; rein, damit ein Test ihn ohne Modal prueft. */
export function daySheetHtml({ userId, dateKey, entries }) {
  const writable = canWrite(userId);
  const primary = entries.filter((entry) => entry.source !== 'extra');
  const extras = entries.filter((entry) => entry.source === 'extra');
  const origin = dayOrigin(userId, entries);
  const person = overview.people.find((p) => Number(p.id) === Number(userId)) ?? state.users.find((u) => Number(u.id) === Number(userId));
  const override = overrideOn(userId, dateKey);
  const currentTypes = primary.map((entry) => entry.shift_type?.id).filter((id) => id != null).map(Number);
  const freeNow = primary.length > 0 && primary.every((entry) => !entry.shift_type);
  const cards = primary.length
    ? primary.map((entry) => shiftCard(entry, dateKey)).join('')
    : '<p class="day-sheet__empty">' + esc(t('schedule.day.nothing')) + '</p>';
  const extraCards = extras.length
    ? '<div class="day-sheet__extras"><h3 class="day-sheet__label">' + esc(t('schedule.extraShifts')) + '</h3>' + extras.map((entry) => shiftCard(entry, dateKey, { extra: true })).join('') + '</div>' : '';
  const quick = writable
    ? '<div class="day-sheet__quick"><h3 class="day-sheet__label" id="day-sheet-quick-label">' + esc(t('schedule.day.changeTo')) + '</h3>'
      + '<div class="day-sheet__types" role="group" aria-labelledby="day-sheet-quick-label">'
      + quickTypes(userId).map((type) => quickButton(type, primary.length === 1 && currentTypes[0] === Number(type.id))).join('')
      + quickButton(null, freeNow)
      + '</div></div>'
      + '<div class="day-sheet__actions">'
      + '<button type="button" class="btn btn--secondary btn--sm" data-day-action="extra"><i data-lucide="calendar-plus" aria-hidden="true"></i>' + esc(t('schedule.day.extraShift')) + '</button>'
      + '<button type="button" class="btn btn--secondary btn--sm" data-day-action="note"><i data-lucide="sticky-note" aria-hidden="true"></i>' + esc(t('schedule.note')) + '</button>'
      + '<button type="button" class="btn btn--secondary btn--sm" data-day-action="fill"><i data-lucide="paintbrush" aria-hidden="true"></i>' + esc(t('schedule.mine.fillMonth')) + '</button>'
      + '</div>'
    : '';
  const revert = writable && override
    ? '<button type="button" class="btn btn--danger-outline" data-day-action="revert"><i data-lucide="' + (hasRotation(userId) ? 'undo-2' : 'trash-2') + '" aria-hidden="true"></i>'
      + esc(hasRotation(userId) ? t('schedule.mine.backToRotation') : t('schedule.day.clearDay')) + '</button>'
    : '';
  const discHtml = person ? personDiscHtml(person, { size: 32 }) : '';
  return '<div class="day-sheet" data-user-id="' + esc(String(userId)) + '" data-date="' + esc(dateKey) + '">'
    + '<div class="day-sheet__who">' + discHtml + '<div class="day-sheet__who-text"><span class="day-sheet__person">' + esc(userName(userId)) + '</span>'
    + '<span class="day-sheet__origin">' + esc(originText(origin)) + '</span></div></div>'
    + cards + extraCards + quick
    + '<div class="modal-panel__footer modal-panel__footer--plain">' + revert
    + '<button type="button" class="btn btn--secondary" data-action="close-modal">' + esc(t('common.close')) + '</button></div></div>';
}

const toastError = (error) => window.yuvomi?.showToast(scheduleErrorMessage(error), 'danger');

async function refreshPage() {
  await requestReload();
  renderSchedulePage();
}

/** Ein Tipp: der Tag bekommt diese Schichtart (null = frei) - sofort, mit Rueckgaengig. */
export async function changeDay({ userId, dateKey, typeId, refresh = refreshPage }) {
  const previous = overrideOn(userId, dateKey);
  await writeOverrides({ userId, days: [{ date_key: dateKey, shift_type_id: typeId }] });
  await refresh();
  const type = typeId == null ? null : state.types.find((item) => Number(item.id) === Number(typeId));
  offerUndo({
    message: t('schedule.day.changed', { date: dateText(dateKey), type: type ? shiftTypeLabel(type) : t('schedule.freeDay') }),
    undo: async () => {
      await writeOverrides(previous
        ? { userId, days: [{ date_key: dateKey, shift_type_id: previous.shift_type_id ?? null }] }
        : { userId, clear: [dateKey] });
      await refresh();
    },
    onError: async (error) => { toastError(error); try { await refresh(); } catch { /* der Toast nennt den Fehler */ } },
  });
}

/**
 * Ausnahmen loeschen (Tag oder Woche). Ohne Notiz und Feldwerte kann "Rueckgaengig" alles
 * zurueckschreiben; sonst fragt es vorher (confirm), weil beides mit der Ausnahme geht.
 */
export async function revertDays({ userId, rows, confirm = false, refresh = refreshPage, ask = confirmModal }) {
  if (!rows.length) return false;
  const loses = rows.some((row) => row.note || Object.keys(row.field_values ?? {}).length);
  const rotation = hasRotation(userId);
  if (confirm || loses) {
    const ok = await ask(rotation ? t('schedule.mine.revertTitle') : t('schedule.day.clearTitle'), {
      danger: true,
      confirmLabel: rotation ? t('schedule.mine.backToRotation') : t('schedule.day.clearDay'),
      detail: t(rotation
        ? (loses ? 'schedule.mine.revertDetailNotes' : 'schedule.mine.revertDetail')
        : (loses ? 'schedule.day.clearDetailNotes' : 'schedule.day.clearDetail')),
    });
    if (!ok) return false;
  }
  await writeOverrides({ userId, clear: rows.map((row) => row.date_key) });
  await refresh();
  if (!loses) {
    offerUndo({
      message: t(rotation ? 'schedule.mine.reverted' : 'schedule.day.cleared'),
      undo: async () => {
        await writeOverrides({ userId, days: rows.map((row) => ({ date_key: row.date_key, shift_type_id: row.shift_type_id ?? null })) });
        await refresh();
      },
      onError: async (error) => { toastError(error); try { await refresh(); } catch { /* der Toast nennt den Fehler */ } },
    });
  }
  return true;
}

// Der Anlege-Dialog der Huelle kennt Person und Tag nicht; hier werden sie nachgetragen.
function prefillCreateDialog(userId, dateKey, { focusNote = false } = {}) {
  const form = document.getElementById('schedule-create-form');
  if (!form) return;
  const owner = form.elements?.namedItem('user_id');
  if (owner) owner.value = String(userId);
  for (const name of ['range_from', 'range_to']) {
    const field = form.querySelector('[name="' + name + '"]');
    if (field) field.value = dateKey;
  }
  if (focusNote) form.querySelector('[name="note"]')?.focus?.();
}

function openNote(userId, dateKey) {
  const row = overrideOn(userId, dateKey);
  if (row) {
    openDialog('override-edit', { user_id: row.user_id, shift_type_id: row.shift_type_id, note: row.note, field_values: row.field_values ?? {}, from: dateKey, to: dateKey, ids: [row.id] });
    return;
  }
  openDialog('create', 'mine', { mode: 'replace' });
  prefillCreateDialog(userId, dateKey, { focusNote: true });
}

async function onAction(button, { userId, dateKey }) {
  const action = button.dataset.dayAction;
  if (action === 'change') {
    const raw = button.dataset.typeId;
    const typeId = raw === '' ? null : Number(raw);
    if (button.getAttribute('aria-pressed') === 'true') return;
    const buttons = [...button.closest('.day-sheet').querySelectorAll('[data-day-action]')];
    buttons.forEach((item) => { item.disabled = true; });
    // Nur DIESES Blatt schliesst, wenn die Antwort kommt (#1997): in der Zwischenzeit kann ein anderer Dialog offen sein.
    const context = captureModalContext();
    try {
      await changeDay({ userId, dateKey, typeId });
      closeModal({ force: true, context });
    } catch (error) {
      buttons.forEach((item) => { item.disabled = false; });
      toastError(error);
    }
    return;
  }
  if (action === 'extra') { openDialog('create', 'mine', { mode: 'add' }); prefillCreateDialog(userId, dateKey); return; }
  if (action === 'note') { openNote(userId, dateKey); return; }
  if (action === 'fill') { openMonthEditor({ userId, month: dateKey.slice(0, 7) }); return; }
  if (action === 'revert') {
    const row = overrideOn(userId, dateKey);
    const context = captureModalContext();
    try {
      if (row && await revertDays({ userId, rows: [row] })) closeModal({ force: true, context });
    } catch (error) { toastError(error); }
  }
}

/** Oeffnet das Tag-Blatt; loest nach dem Schliessen auf. */
export async function openDaySheet({ userId, dateKey }) {
  let entries = [];
  try {
    const result = await api.get('/schedule/entries?from=' + dateKey + '&to=' + dateKey + '&user_id=' + Number(userId));
    entries = result.data?.entries ?? [];
  } catch (error) {
    toastError(error);
    return;
  }
  return new Promise((resolve) => {
    openModal({
      title: dateText(dateKey, { weekday: true }),
      size: 'sm',
      dirtyGuard: false,
      content: daySheetHtml({ userId, dateKey, entries }),
      onClose: () => resolve(),
      onSave: (panel) => {
        panel.addEventListener('click', (event) => {
          const button = event.target.closest('[data-day-action]');
          if (button) onAction(button, { userId, dateKey });
        });
      },
    });
  });
}

export const __test = { daySheetHtml, quickTypes, changeDay, revertDays, overrideOn, hasRotation, dayOrigin };
