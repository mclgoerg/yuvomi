// DER TAG ALS BLATT (Mein Plan). Vertrag (Brief, Entscheidung 7):
// openDaySheet({ userId, dateKey }) -> Promise, aufgeloest nach dem Schliessen.
// Ein Tipp in der Zeile "Aendern zu" schreibt SOFORT (ein Tag, ein
// Bulk-Aufruf) und bietet "Rueckgaengig" an, das den vorigen Stand genau
// wiederherstellt: eine vorige Ausnahme wird mit ihrer Schichtart
// zurueckgeschrieben, ein Tag aus der Rotation wird wieder ohne Ausnahme.
import type { ScheduleEntry, ShiftType, ShiftTypeField, UiEvent } from './types.ts';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { esc } from '/utils/html.ts';
import { addLocalDays } from '/shared/date.ts';
import { shiftTypeLabel } from '/utils/shift-label.ts';
import { memberRanks, memberRankOf } from '/utils/member-order.ts';
import { offerUndo } from '/utils/undo-delete.ts';
import { openModal, closeModal, confirmModal, confirmOverModal, captureModalContext } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { hasClockTimes, attachedFieldValues, canWrite, continuesInto, untilText, deleteUnlessGone, isFullDayShift, isNightShift, openDialog, overview, personDiscHtml, renderSchedulePage, requestReload, scheduleErrorMessage, shiftTimeLine, shiftUnitHtml, state, userName } from './shared.ts';
import { openMonthEditor } from './month-editor.ts';

const QUICK_FALLBACK_LIMIT = 6;
const QUICK_OWN_LIMIT = 8;

/** Der Schreibweg der Mein-Plan-Aktionen: ein Aufruf, eine Transaktion (PUT /schedule/overrides/bulk). */
type Refresh = (() => Promise<unknown>) | null | undefined;

export function writeOverrides({ userId, days = [], clear = [] }: { userId: number; days?: { date_key: string; shift_type_id: number | null }[]; clear?: string[] }) {
  return api.put('/schedule/overrides/bulk', { user_id: Number(userId), days, clear });
}

/** Die Ausnahme dieser Person an diesem Tag, wie `GET /schedule/overrides` sie liefert - oder null. */
export function overrideOn(userId: number, dateKey: string, overrides = state.overrides) {
  return overrides.find((row) => Number(row.user_id) === Number(userId) && row.date_key === dateKey) ?? null;
}

/** Hat die Person irgendeinen aktiven Rhythmus? Dann heisst "Ausnahme loeschen" "Zurueck zur Rotation". */
export function hasRotation(userId: number, patterns = state.patterns) {
  return patterns.some((pattern) => Number(pattern.user_id) === Number(userId) && pattern.is_active !== false && pattern.is_active !== 0);
}

/**
 * Die Schichtarten der Zeile "Aendern zu": die eigenen der Person (Arten in ihrem
 * Rhythmus und die zuletzt benutzten), dazu alle ganztaegigen Abwesenheiten.
 * Ohne eigene Arten (neue Person) bleiben die ersten Schichtarten des Haushalts.
 */
export function quickTypes(userId: number, { types = state.types, patterns = state.patterns, overrides = state.overrides } = {}) {
  const byId = new Map(types.map((type) => [Number(type.id), type]));
  const own: ShiftType[] = [];
  const remember = (id: number | null) => {
    const type = id == null ? null : byId.get(Number(id));
    if (type && !own.includes(type)) own.push(type);
  };
  for (const pattern of patterns) {
    if (Number(pattern.user_id) !== Number(userId) || pattern.is_active === false || pattern.is_active === 0) continue;
    for (const day of [...(pattern.days ?? [])].sort((a, b) => a.position - b.position)) remember(day.shift_type_id);
  }
  // Dazu die zuletzt benutzten Arten (unregelmaessige Plaene tragen im Rhythmus oft nur eine).
  const entered = (row: any) => row.updated_at ?? row.created_at ?? '';
  const recent = overrides.filter((row) => Number(row.user_id) === Number(userId)).sort((a, b) => entered(b).localeCompare(entered(a)) || b.date_key.localeCompare(a.date_key));
  for (const row of recent) if (own.length < QUICK_OWN_LIMIT) remember(row.shift_type_id);
  if (!own.length) types.filter(hasClockTimes).slice(0, QUICK_FALLBACK_LIMIT).forEach((type) => remember(type.id));
  for (const type of types) if (!hasClockTimes(type)) remember(type.id);
  return own;
}

/** Was der Tag fuer diese Person gerade ist: Ausnahme, Rotation, nichts. */
export function dayOrigin(userId: number, entries: ScheduleEntry[]) {
  const primary = entries.filter((entry: ScheduleEntry) => entry.source !== 'extra');
  const first = primary[0];
  if (!first) return { kind: 'none' };
  if (first.source === 'override') return { kind: hasRotation(userId) ? 'changed' : 'entered' };
  const pattern = state.patterns.find((item) => Number(item.id) === Number(first.pattern_id));
  return { kind: 'rotation', name: pattern?.name ?? '' };
}

function originText(origin: any, writable = true) {
  // Wer nichts aendern darf, liest keinen Hinweis auf Aenderungen.
  if (origin.kind === 'rotation') return t(writable ? 'schedule.day.originRotation' : 'schedule.day.originRotationRead', { name: origin.name });
  if (origin.kind === 'changed') return t('schedule.day.originChanged');
  if (origin.kind === 'entered') return t('schedule.day.originEntered');
  return t('schedule.day.originNone');
}

function fieldTags(entry: ScheduleEntry) {
  const fields = entry.shift_type?.fields ?? [];
  // Ein angehaengtes Feld ohne Wert steht trotzdem da ("Raum: -"): so ist sichtbar, dass es hier eingetragen werden kann.
  return fields
    .map((field: ShiftTypeField) => entry.field_values?.[field.id]
      ? '<span class="day-sheet__tag">' + esc(field.name) + ': ' + esc(entry.field_values[field.id]) + '</span>'
      : '<span class="day-sheet__tag day-sheet__tag--empty">' + esc(field.name) + ': \u2013</span>').join('');
}

function shiftCard(entry: ScheduleEntry, dateKey: string, { extra = false } = {}) {
  const type = entry.shift_type;
  const free = !type;
  const name = free ? t('schedule.freeDay') : (type.name ?? '');
  const time = type ? shiftTimeLine(type) : '';
  const ends = type && (isNightShift(type) || isFullDayShift(type))
    ? '<span class="day-sheet__ends">' + esc(t('schedule.day.endsOn', { day: dateText(addLocalDays(dateKey, 1), { weekday: true }) })) + '</span>' : '';
  const badge = extra ? '<span class="day-sheet__badge">' + esc(t('schedule.extraBadgeLabel')) + '</span>' : '';
  const note = entry.note ? '<span class="day-sheet__note">' + esc(entry.note) + '</span>' : '';
  // Aus der Rotation = zurueckgenommen (gestrichelt), wie in der Zelle und im Streifen: das Blatt sagt "Aus der Rotation".
  return '<div class="day-sheet__shift">' + shiftUnitHtml(type, { variant: 'tile', free, plan: entry.source === 'pattern' })
    + '<div class="day-sheet__shift-text"><span class="day-sheet__shift-name">' + esc(name) + badge + '</span>'
    + (time ? '<span class="day-sheet__shift-time">' + esc(time) + '</span>' : '') + ends + note
    + '<span class="day-sheet__tags">' + (type ? fieldTags(entry) : '') + '</span>'
    + (extra && canWrite(entry.user_id) ? extraActions(entry) : '') + '</div></div>';
}

// Bearbeiten und Loeschen einer Zusatzschicht, wie in der alten Planungsliste: sie gelten fuer die ganze Gruppe
// aufeinanderfolgender gleicher Tage, zu der der Eintrag gehoert (extraGroups()).
function extraActions(entry: ScheduleEntry) {
  const id = esc(String(entry.extra_id));
  return '<span class="day-sheet__extra-actions">'
    + '<button type="button" class="btn btn--secondary btn--sm" data-day-action="extra-edit" data-extra-id="' + id + '">' + esc(t('common.edit')) + '</button>'
    + '<button type="button" class="btn btn--secondary btn--sm" data-day-action="extra-delete" data-extra-id="' + id + '">' + esc(t('schedule.delete')) + '</button></span>';
}

/** Zwei field_values gelten als gleich, wenn sie dieselben Schluessel UND Werte tragen (Reihenfolge egal). */
export function sameFieldValues(a: Record<string, string> = {}, b: Record<string, string> = {}) {
  const keysA = Object.keys(a);
  return keysA.length === Object.keys(b).length && keysA.every((key) => a[key] === b[key]);
}

/**
 * Zusatzschichten zu Gruppen zusammengefasst: aufeinanderfolgende Tage derselben Person mit gleicher Schichtart, Notiz,
 * Erinnerung und Feldwerten sind EINE Gruppe (Anzeige- und Sammelaktionsebene, die Tabelle bleibt eine Zeile je Tag). Zwei
 * Zusatzschichten am selben Tag verschmelzen nie.
 */
export function extraGroups(extras = state.extras, people = state.users) {
  const ranks = memberRanks(people);
  const sorted = [...extras].sort((a, b) => memberRankOf(ranks, a.user_id) - memberRankOf(ranks, b.user_id)
    || Number(a.user_id) - Number(b.user_id) || a.date_key.localeCompare(b.date_key));
  const groups: any[] = [];
  for (const row of sorted) {
    const last = groups[groups.length - 1];
    const sameSeries = last
      && Number(last.user_id) === Number(row.user_id)
      && Number(last.shift_type_id) === Number(row.shift_type_id)
      && (last.note ?? '') === (row.note ?? '')
      && (last.reminder_offset_minutes ?? null) === (row.reminder_offset_minutes ?? null)
      && sameFieldValues(last.field_values, row.field_values);
    if (sameSeries && addLocalDays(last.to, 1) === row.date_key) {
      last.to = row.date_key;
      last.ids.push(row.id);
    } else {
      groups.push({ user_id: row.user_id, shift_type_id: row.shift_type_id, note: row.note, reminder_offset_minutes: row.reminder_offset_minutes, field_values: row.field_values ?? {}, from: row.date_key, to: row.date_key, ids: [row.id] });
    }
  }
  return groups;
}

const extraGroupOf = (id: unknown) => extraGroups().find((group) => group.ids.some((item: unknown) => Number(item) === Number(id))) ?? null;

function quickButton(type: ShiftType | null | undefined, selected: any) {
  const free = !type;
  const label = free ? t('schedule.freeDay') : shiftTypeLabel(type);
  return '<button type="button" class="day-sheet__type" data-day-action="change" data-type-id="' + (free ? '' : esc(String(type.id))) + '"'
    + ' aria-pressed="' + (selected ? 'true' : 'false') + '" aria-label="' + esc(label) + '">'
    + shiftUnitHtml(type, { variant: 'tile', free })
    + '<span class="day-sheet__type-name" aria-hidden="true">' + esc(free ? t('schedule.day.freeShort') : (type.name ?? '')) + '</span></button>';
}

// Die Fortsetzung von gestern (Nacht, 24-h-Dienst), leise unter den Eintraegen des Tages: dieselbe Regel wie die Zelle in Mein Plan
// (`continuesInto`), sonst sagte die Zelle "bis 08:00" und das Blatt "Freier Tag".
function continuationHtml(previous: ScheduleEntry[], dateKey: string) {
  return continuesInto(previous).map((entry) => '<div class="day-sheet__shift day-sheet__shift--cont">' + shiftUnitHtml(entry.shift_type, { variant: 'tile', plan: true })
    + '<div class="day-sheet__shift-text"><span class="day-sheet__shift-name">' + esc(entry.shift_type!.name ?? '') + '</span>'
    + '<span class="day-sheet__shift-time">' + esc(t('schedule.day.continuesFrom', { day: dateText(addLocalDays(dateKey, -1), { weekday: true }) }) + ' \u00b7 ' + untilText(entry)) + '</span></div></div>').join('');
}

/** Der Inhalt des Blatts; rein, damit ein Test ihn ohne Modal prueft. */
export function daySheetHtml({ userId, dateKey, entries, previous = [] }: { userId: number; dateKey: string; entries: ScheduleEntry[]; previous?: ScheduleEntry[] }) {
  const writable = canWrite(userId);
  const primary = entries.filter((entry: ScheduleEntry) => entry.source !== 'extra');
  const extras = entries.filter((entry: ScheduleEntry) => entry.source === 'extra');
  const origin = dayOrigin(userId, entries);
  const person = overview.people.find((p) => Number(p.id) === Number(userId)) ?? state.users.find((u) => Number(u.id) === Number(userId));
  const override = overrideOn(userId, dateKey);
  const currentTypes = primary.map((entry: ScheduleEntry) => entry.shift_type?.id).filter((id) => id != null).map(Number);
  const freeNow = primary.length > 0 && primary.every((entry: ScheduleEntry) => !entry.shift_type);
  const cards = primary.length
    ? primary.map((entry: ScheduleEntry) => shiftCard(entry, dateKey)).join('')
    : '<p class="day-sheet__empty">' + esc(t('schedule.day.nothing')) + '</p>';
  const extraCards = extras.length
    ? '<div class="day-sheet__extras"><h3 class="day-sheet__label">' + esc(t('schedule.extraShifts')) + '</h3>' + extras.map((entry: ScheduleEntry) => shiftCard(entry, dateKey, { extra: true })).join('') + '</div>' : '';
  const quick = writable
    ? '<div class="day-sheet__quick"><h3 class="day-sheet__label" id="day-sheet-quick-label">' + esc(t('schedule.day.changeTo')) + '</h3>'
      + '<div class="day-sheet__types" role="group" aria-labelledby="day-sheet-quick-label">'
      + quickTypes(userId).map((type) => quickButton(type, primary.length === 1 && currentTypes[0] === Number(type.id))).join('')
      + quickButton(null, freeNow)
      + '</div></div>'
      + '<div class="day-sheet__actions">'
      + '<button type="button" class="btn btn--secondary btn--sm" data-day-action="extra"><i data-lucide="calendar-plus" aria-hidden="true"></i>' + esc(t('schedule.day.extraShift')) + '</button>'
      // Ein Stundenplan-Tag traegt mehrere Eintraege, eine Ausnahme nur einen: die Notiz kaeme einer Ersetzung gleich.
      + (primary.length > 1 ? '' : '<button type="button" class="btn btn--secondary btn--sm" data-day-action="note"><i data-lucide="sticky-note" aria-hidden="true"></i>' + esc(t(primary[0]?.shift_type?.fields?.length ? 'schedule.day.noteAndFields' : 'schedule.note')) + '</button>')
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
    + '<span class="day-sheet__origin">' + esc(originText(origin, writable)) + '</span></div></div>'
    + cards + continuationHtml(previous, dateKey) + extraCards + quick
    + '<div class="modal-panel__footer modal-panel__footer--plain">' + revert
    + '<button type="button" class="btn btn--secondary" data-action="close-modal">' + esc(t('common.close')) + '</button></div></div>';
}

const toastError = (error: unknown) => window.yuvomi?.showToast(scheduleErrorMessage(error), 'danger');

async function refreshPage() {
  await requestReload();
  renderSchedulePage();
}

/**
 * Stellt Ausnahmen EXAKT wieder her: je Tag der Einzelschreibweg (`PUT /overrides/:dateKey`) mit
 * Schichtart, Notiz UND Feldwerten - der Bulk-Aufruf laesst Notiz und Feldwerte nicht mitschreiben.
 */
export async function restoreOverrides(userId: number, rows: any[]) {
  const failures: { error?: unknown; [key: string]: unknown }[] = [];
  for (const row of rows) {
    try {
      await api.put('/schedule/overrides/' + row.date_key, {
        user_id: Number(userId),
        shift_type_id: row.shift_type_id ?? null,
        note: row.note ?? null,
        field_values: attachedFieldValues(row.shift_type_id, row.field_values),
      });
    } catch (error) { failures.push({ row, error }); }
  }
  return { restored: rows.length - failures.length, total: rows.length, failures };
}

// Das Neuladen nach einem Schreibvorgang ist ein eigener Schritt: scheitert es, steht "Rueckgaengig"
// trotzdem da (der Schreibvorgang gilt). Die App zeigt EINE Rueckmeldung zugleich: ein Fehler-Toast
// wuerde den Undo-Toast ersetzen, darum traegt der stehende Toast den Fehlersatz in seinem Text.
async function reloadAfterWrite(refresh: Refresh, offer: any = null) {
  try { await refresh!(); } catch (error) {
    if (offer?.shown) offer.update(offer.message + ' ' + scheduleErrorMessage(error));
    else toastError(error);
  }
}

// EIN Toast: ein Fehler beim Zurueckschreiben, ein Fehler beim Neuladen und die Zahl der wiederhergestellten Tage stehen in einem
// Satz (ein zweiter Toast ersetzte den ersten).
function undoReport({ failure, reloadError, restored = null }: { failure: unknown; reloadError: unknown; restored?: Awaited<ReturnType<typeof restoreOverrides>> | null }) {
  const parts: string[] = [];
  if (restored && restored.failures.length) parts.push(t('schedule.day.restoredPartial', { restored: restored.restored, total: restored.total }));
  if (failure) parts.push(scheduleErrorMessage(failure));
  if (reloadError) parts.push(t('common.savedReloadFailed'));
  if (parts.length) window.yuvomi?.showToast(parts.join(' '), 'danger');
}

function undoOffer({ message, previous, userId, clear = [], refresh }: { message: string; previous: any[]; userId: number; clear?: string[]; refresh: Refresh }) {
  const offer = offerUndo({
    message,
    undo: async () => {
      if (clear.length) await writeOverrides({ userId, clear });
      const restored = await restoreOverrides(userId, previous);
      let reloadError: unknown = null;
      try { await refresh!(); } catch (error) { reloadError = error; }
      undoReport({ failure: restored.failures[0]?.error, reloadError, restored });
    },
    onError: async (error) => {
      let reloadError: unknown = null;
      try { await refresh!(); } catch (inner) { reloadError = inner; }
      undoReport({ failure: error, reloadError });
    },
  });
  return { ...offer, message };
}

/** Ein Tipp: der Tag bekommt diese Schichtart (null = frei) - sofort, mit Rueckgaengig. */
export async function changeDay({ userId, dateKey, typeId, refresh = refreshPage }: { userId: number; dateKey: string; typeId: number | null; refresh?: Refresh }) {
  const previous = overrideOn(userId, dateKey);
  await writeOverrides({ userId, days: [{ date_key: dateKey, shift_type_id: typeId }] });
  const type = typeId == null ? null : state.types.find((item) => Number(item.id) === Number(typeId));
  const offer = undoOffer({
    message: t('schedule.day.changed', { date: dateText(dateKey), type: type ? shiftTypeLabel(type) : t('schedule.freeDay') }),
    previous: previous ? [previous] : [],
    clear: previous ? [] : [dateKey],
    userId,
    refresh,
  });
  await reloadAfterWrite(refresh, offer);
}

/**
 * Ausnahmen loeschen (Tag oder Woche): "Rueckgaengig" schreibt jede Ausnahme samt Notiz und
 * Feldwerten zurueck, ein Tag braucht daher keine Rueckfrage. `confirm` (die Woche) fragt vorher,
 * `detail` nennt, wie viele Tage es trifft.
 */
export async function revertDays({ userId, rows, confirm = false, detail = '', refresh = refreshPage, ask = confirmModal }: { userId: number; rows: any[]; confirm?: boolean; detail?: string; refresh?: Refresh; ask?: typeof confirmModal }) {
  if (!rows.length) return false;
  const rotation = hasRotation(userId);
  if (confirm) {
    const ok = await ask(t('schedule.mine.revertTitle'), { danger: true, confirmLabel: t('schedule.mine.backToRotation'), detail });
    if (!ok) return false;
  }
  await writeOverrides({ userId, clear: rows.map((row: any) => row.date_key) });
  const offer = undoOffer({ message: t(rotation ? 'schedule.mine.reverted' : 'schedule.day.cleared'), previous: rows, userId, refresh });
  await reloadAfterWrite(refresh, offer);
  return true;
}

// Die Ansicht, mit der die Huelle ihren Anlege-Dialog fuer Schichten oeffnet.
const CREATE_VIEW = 'mine';

function openCreate(mode: string, userId: number, dateKey: string, { focusNote = false, typeId = null, fieldValues = {} }: { focusNote?: boolean; typeId?: number | null; fieldValues?: Record<string, string> } = {}) {
  openDialog('create', CREATE_VIEW, { mode, userId, dateKey, typeId, fieldValues });
  if (focusNote) document.getElementById('schedule-create-form')?.querySelector<HTMLInputElement>('[name="note"]')?.focus?.();
}

// Die Notiz behaelt die Schicht des Tages: ohne `typeId` stuende im Formular "Freier Tag", und Speichern machte aus der
// Schicht einen freien Tag.
function openNote(userId: number, dateKey: string, entries: ScheduleEntry[] = []) {
  const row = overrideOn(userId, dateKey);
  if (row) {
    openDialog('override-edit', { user_id: row.user_id, shift_type_id: row.shift_type_id, note: row.note, field_values: row.field_values ?? {}, from: dateKey, to: dateKey, ids: [row.id] });
    return;
  }
  const primary = entries.filter((entry) => entry.source !== 'extra');
  const only = primary.length === 1 ? primary[0] : null;
  // Auch die Feldwerte des Rotationstages (Station, Raum): sonst machte die Notiz daraus einen Override ohne sie.
  openCreate('replace', userId, dateKey, { focusNote: true, typeId: only?.shift_type?.id ?? null, fieldValues: only?.shift_type ? attachedFieldValues(only.shift_type.id, only.field_values) : {} });
}

// Ein Schreibvorgang zur Zeit: ein zweiter Tipp, waehrend der erste laeuft, schreibt nichts.
let writing = false;

async function onAction(button: HTMLElement, { userId, dateKey, entries = [] }: { userId: number; dateKey: string; entries?: ScheduleEntry[] }) {
  const action = button.dataset.dayAction;
  // Die Knoepfe fehlen im Nur-Lesen-Blatt; diese Sperre ist die zweite Linie (ein per Devtools wiederbelebter Knopf).
  if (!canWrite(userId)) return;
  if (action === 'change' || action === 'revert') {
    if (writing || button.getAttribute('aria-pressed') === 'true') return;
    // Ein Stundenplan-Tag traegt mehrere Eintraege, eine Ausnahme ersetzt sie ALLE: ein Tipp fragt einmal und nennt die Zahl. Ein
    // Tag mit einem Eintrag aendert sich ohne Rueckfrage (das Rueckgaengig stellt ihn genau wieder her). Die Rueckfrage parkt das Blatt.
    const replaced = action === 'change' ? entries.filter((entry) => entry.source !== 'extra' && entry.shift_type).length : 0;
    if (replaced >= 2) {
      const chosen = state.types.find((type) => String(type.id) === button.dataset.typeId);
      const sure = await confirmOverModal(t('schedule.day.replaceAll', { count: replaced, type: chosen ? shiftTypeLabel(chosen) : t('schedule.freeDay') }), { confirmLabel: t('schedule.day.replaceConfirm'), closeOnConfirm: false });
      if (!sure) return;
    }
    writing = true;
    const buttons = [...(button.closest<HTMLElement>('.modal-panel') ?? button.closest<HTMLElement>('.day-sheet'))!.querySelectorAll<HTMLButtonElement>('[data-day-action]')];
    buttons.forEach((item) => { item.disabled = true; });
    // Nur DIESES Blatt schliesst, wenn die Antwort kommt (#1997): in der Zwischenzeit kann ein anderer Dialog offen sein.
    const context = captureModalContext();
    // Erst schliessen, dann neu laden und zeichnen, dann den Fokus nachziehen (der Focus-Restore des
    // Schliessens waere sonst weggerendert). Schreibt nichts (Rueckfrage verneint), bleibt das Blatt offen.
    const refresh = async () => {
      closeModal({ force: true, context });
      await requestReload();
      renderSchedulePage();
      refocusAfterRender();
    };
    try {
      if (action === 'change') {
        const raw = button.dataset.typeId;
        await changeDay({ userId, dateKey, typeId: raw === '' ? null : Number(raw), refresh });
      } else {
        const row = overrideOn(userId, dateKey);
        if (row) await revertDays({ userId, rows: [row], refresh });
      }
    } catch (error) {
      toastError(error);
    } finally {
      writing = false;
      buttons.forEach((item) => { item.disabled = false; });
    }
    return;
  }
  if (action === 'extra') { openCreate('add', userId, dateKey); return; }
  if (action === 'extra-edit') {
    const group = extraGroupOf(button.dataset.extraId);
    // Das Blatt kommt zurueck, wenn der Dialog zugeht (Abbrechen oder gespeichert): man bleibt auf dem Tag.
    if (group) openDialog('extra-edit', group, { onClose: () => { openDaySheet({ userId, dateKey }); } });
    return;
  }
  if (action === 'extra-delete') { await deleteExtraGroup(extraGroupOf(button.dataset.extraId)); return; }
  if (action === 'note') { openNote(userId, dateKey, entries); return; }
  if (action === 'fill') openMonthEditor({ userId, month: dateKey.slice(0, 7) });
}

/**
 * Loescht eine Gruppe Zusatzschichten nach Rueckfrage (wie die alte Planungsliste: Extras haben keinen Bereichs-Delete, die
 * Schleife loescht Zeile fuer Zeile). Die Rueckfrage parkt das Blatt (confirmOverModal): "Abbrechen" laesst es stehen, erst nach dem
 * Loeschen schliesst es. Es steht EIN Toast, zuletzt: erst neu laden, dann melden - der Fehler, der schon Zeilen entfernt hat, und ein
 * gescheitertes Neuladen stehen im selben Satz, auch ein gelungenes Loeschen sagt, wenn die Seite danach nicht neu geladen werden konnte.
 */
export async function deleteExtraGroup(group: any) {
  if (!group) return false;
  const context = captureModalContext();
  const single = group.from === group.to;
  const ok = await confirmOverModal(t(single ? 'schedule.deleteExtraTitle' : 'schedule.deleteOverrideRangeTitle'), {
    danger: true,
    confirmLabel: t('schedule.delete'),
    detail: single
      ? t('schedule.deleteExtraDetail', { date: dateText(group.from), user: userName(group.user_id) })
      : t('schedule.deleteOverrideRangeDetail', { from: dateText(group.from), to: dateText(group.to), user: userName(group.user_id) }),
    closeOnConfirm: false,
  });
  if (!ok) return false;
  let failure: unknown = null;
  try {
    for (const id of group.ids) await deleteUnlessGone('/schedule/extras/' + id, 'schedule_extra_shift_not_found');
  } catch (error) { failure = error; }
  // Erst das Blatt schliessen, dann neu laden und zeichnen, dann den Fokus nachziehen (sonst wuerde das Neuzeichnen ihn wegnehmen).
  await closeModal({ force: true, context });
  let reloadError: unknown = null;
  try { await refreshPage(); } catch (error) { reloadError = error; }
  refocusAfterRender();
  const parts: string[] = [];
  if (failure) parts.push(scheduleErrorMessage(failure));
  if (reloadError) parts.push(t('common.savedReloadFailed'));
  if (failure) window.yuvomi?.showToast(parts.join(' '), 'danger');
  else if (reloadError) window.yuvomi?.showToast(parts.join(' '), 'warning');
  else window.yuvomi?.showToast(t('schedule.deleted'), 'success');
  return !failure;
}

/** Oeffnet das Tag-Blatt; loest nach dem Schliessen auf. */
export async function openDaySheet({ userId, dateKey }: { userId: number; dateKey: string }) {
  let entries: ScheduleEntry[] = [];
  let previous: ScheduleEntry[] = [];
  try {
    // Auch der Vortag: eine Nacht oder ein 24-h-Dienst von gestern reicht in diesen Tag.
    const yesterday = addLocalDays(dateKey, -1);
    const result = await api.get('/schedule/entries?from=' + yesterday + '&to=' + dateKey + '&user_id=' + Number(userId));
    const all = result.data?.entries ?? [];
    entries = all.filter((entry: ScheduleEntry) => entry.date_key === dateKey);
    previous = all.filter((entry: ScheduleEntry) => entry.date_key === yesterday);
  } catch (error) {
    toastError(error);
    return;
  }
  return new Promise<void>((resolve) => {
    openModal({
      title: dateText(dateKey, { weekday: true }),
      size: 'sm',
      dirtyGuard: false,
      content: daySheetHtml({ userId, dateKey, entries, previous }),
      onClose: () => resolve(),
      onSave: (panel) => {
        panel.addEventListener('click', (event: UiEvent) => {
          const button = event.target.closest('[data-day-action]');
          if (button) onAction(button, { userId, dateKey, entries });
        });
      },
    });
  });
}

export const __test = { extraGroups, daySheetHtml, quickTypes, changeDay, revertDays, restoreOverrides, overrideOn, hasRotation, dayOrigin };
