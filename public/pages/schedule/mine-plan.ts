// MEIN PLAN: der Monat EINER Person als Kalender, daneben (ab ~900px) bzw.
// darunter die Leiste mit "Naechste Schicht", Rotation, Aenderungen und
// Extraschichten. Modell und Markup sind reine Funktionen (Eingaben als
// Parameter), damit Tests Rendering und Regeln ohne Browser belegen; der Zustand
// (Person, Monat, geladene Eintraege) lebt in `mine`.
import { navigate } from '/shell/navigation.ts';
import { accountKey } from '/utils/account-storage.ts';
import type { ViewActivation } from './types.ts';
import type { DayModel } from './types.ts';
import type { ScheduleEntry, SchedulePattern, UiEvent } from './types.ts';
import { api } from '/api.js';
import { t, formatMonthYear } from '/i18n.js';
import { clockText, dayNumberText, dateRangeText, dateText, relativeDayText, shiftTimeText } from '/utils/date-format.ts';
import { esc } from '/utils/html.ts';
import { periodStepperHtml, periodArrowKeys, swapPeriod } from '/utils/period-stepper.ts';
import { safeHexColor } from '/utils/color.ts';
import { shiftTypeLabel } from '/utils/shift-label.ts';
import { todayKey, addLocalDays, parseLocalDateKey, weekStartIndex, weekdayOrder, isWeekendKey, monthPeriodKeys, shiftMonth, startOfLocalWeekKey } from '/shared/date.ts';
import { loadErrorHTML } from '/utils/empty-state.ts';
import { personChipsHtml } from '/utils/filter-sheet.ts';
import { attachSegmentIndicator } from '/utils/segment-indicator.ts';
import { rowMenuHtml } from '/utils/row-action.ts';
import { scheduleRouteForView } from '/utils/schedule-tabs.ts';
import { nowFields } from '/shared/timezone.ts';
import { shiftTimeShortText } from '/utils/date-format.ts';
import { dayRows, rowTitle, rowMeta, rowSpokenName, isTimetableDay, longSpanText, activeView, canWrite, currentUserId, isFullDayShift, isNightShift, overview, renderSchedulePage, requestActivate, root, shiftCode, shiftUnitHtml, state, continuesInto, clockMinutes, MINUTES_PER_DAY, overlayLabel, hasClockTimes, untilText, weekdayShortByIndex, weekdayLongByIndex } from './shared.ts';
import { gridDays } from './month-editor-state.ts';
import { rotationOn } from './rotation.ts';
import { openDaySheet, hasRotation, revertDays } from './day-sheet.ts';
import { openMonthEditor } from './month-editor.ts';

// Woerterbuchschluessel stehen ausgeschrieben da: test:i18n findet nur vollstaendige Schluessel, keine zusammengesetzten.
const monthName = (number: number) => [
  t('calendar.monthJanuary'), t('calendar.monthFebruary'), t('calendar.monthMarch'), t('calendar.monthApril'), t('calendar.monthMay'), t('calendar.monthJune'),
  t('calendar.monthJuly'), t('calendar.monthAugust'), t('calendar.monthSeptember'), t('calendar.monthOctober'), t('calendar.monthNovember'), t('calendar.monthDecember'),
][number - 1];
const CELL_MAX_ENTRIES = 3;
const STRIP_MAX_DAYS = 14;
const UPCOMING_DAYS = 120;

const VIEW_KEY = 'yuvomi:schedule:mine:view';
// Kept per account (#3600); read at each visit (reset()), when the account is known.
const loadView = () => {
  const key = accountKey(VIEW_KEY, currentUserId);
  try { return key && localStorage.getItem(key) === 'week' ? 'week' : 'month'; } catch { return 'month'; }
};
const saveView = (value: string) => {
  const key = accountKey(VIEW_KEY, currentUserId);
  if (!key) return;
  try { localStorage.setItem(key, value); } catch {}
};

// `view`: Monat (das Raster) oder Woche (die Liste), gemerkt wie der Haushalt seine Ansicht; `weekCursor`: ein Tag der gezeigten Woche.
interface MineState {
  view: string;
  weekCursor: string;
  userId: number | null;
  month: string;
  entries: ScheduleEntry[];
  upcoming: ScheduleEntry[];
  lookahead: any;
  loading: boolean;
  error: any;
  focusDate: string | null;
  pendingFocus: string | null;
  requestId: number;
}

export const mine: MineState = { view: 'month', weekCursor: todayKey(), userId: null, month: todayKey().slice(0, 7), entries: [], upcoming: [], lookahead: null, loading: false, error: false, focusDate: null, pendingFocus: null, requestId: 0 };

const upperFirst = (text: string) => text.charAt(0).toLocaleUpperCase() + text.slice(1);

// ---------------------------------------------------------------- Modell

/** Die Tage des Monatsrasters: volle Wochen im Wochenstart des Haushalts (das Raster des Monats-Editors, month-editor-state.js). */
export function monthGridDays(month: string, weekStartPref = state.weekStartPref) {
  return gridDays(month, weekStartIndex(weekStartPref));
}

/**
 * Je Tag: `primary` (Rotation/Ausnahme/frei), `extras` und `cont` - was von
 * GESTERN in diesen Tag hineinreicht (Nachtschicht und 24-h-Dienst enden erst
 * hier). Ein "frei"-Marker verschwindet, sobald der Tag eine echte Schicht traegt.
 */
export function buildMonthModel(entries: ScheduleEntry[], days: string[]) {
  const byDay = new Map<string, DayModel>(days.map((key: string) => [key, { primary: [], extras: [], cont: [] }]));
  const previous = new Map<string, ScheduleEntry[]>();
  for (const entry of entries) {
    const cell = byDay.get(entry.date_key);
    if (cell) (entry.source === 'extra' ? cell.extras : cell.primary).push(entry);
    if (continuesInto([entry]).length) {
      const next = addLocalDays(entry.date_key, 1);
      if (!previous.has(next)) previous.set(next, []);
      previous.get(next)!.push(entry);
    }
  }
  for (const [key, cell] of byDay) {
    if (cell.primary.some((entry: ScheduleEntry) => entry.shift_type)) cell.primary = cell.primary.filter((entry: ScheduleEntry) => entry.shift_type);
    cell.cont = previous.get(key) ?? [];
  }
  return byDay;
}

const startMinutes = (entry: ScheduleEntry) => (entry.shift_type?.start_time ? clockMinutes(entry.shift_type.start_time) : 0);

/** Die naechste Schicht mit Uhrzeit ab jetzt (heute nur, wenn sie noch nicht zu Ende ist). */
export function nextShift(upcoming: ScheduleEntry[], { today = todayKey(), now = nowFields() } = {}) {
  const minutes = now.hour * 60 + now.minute;
  const over = (entry: ScheduleEntry) => {
    if (entry.date_key !== today) return false;
    const type = entry.shift_type;
    if (!hasClockTimes(type) || isNightShift(type) || isFullDayShift(type)) return false;
    // Ende 00:00 heisst Mitternacht: 1440 Minuten, nicht 0 (eine Spaetschicht 16-24 Uhr ist um 17 Uhr nicht vorbei).
    const end = clockMinutes(type.end_time) || MINUTES_PER_DAY;
    return end <= minutes;
  };
  return upcoming
    .filter((entry: ScheduleEntry) => hasClockTimes(entry.shift_type) && entry.date_key >= today && !over(entry))
    .sort((a: any, b: any) => a.date_key.localeCompare(b.date_key) || startMinutes(a) - startMinutes(b))[0] ?? null;
}

/** Die Rotation, die heute fuer die Person gilt, samt Wochenstreifen (erste Eintraege je Zyklustag). */
export function rotationFor(userId: number, patterns = state.patterns, today = todayKey()) {
  // Der heute geltende Plan (rotationOn, rotation.js); ohne einen der erste aktive der Person (ein abgelaufener Plan bleibt sichtbar).
  const pattern = rotationOn(userId, today, patterns) ?? patterns.find((item) => item.is_active && Number(item.user_id) === Number(userId)) ?? null;
  if (!pattern) return null;
  const length = Math.min(Number(pattern.cycle_length) || 0, STRIP_MAX_DAYS);
  const typesAt = (position: number) => (pattern.days ?? [])
    .filter((row: any) => Number(row.position) === position && row.shift_type_id != null)
    .map((row: any) => state.types.find((type) => Number(type.id) === Number(row.shift_type_id)) ?? null)
    .filter(Boolean);
  const strip = Array.from({ length }, (_, position) => typesAt(position)[0] ?? null);
  // Die Feldwerte des ersten Eintrags je Tag: das Fach steht im Namen der Kachel.
  const stripValues = Array.from({ length }, (_, position) => (pattern.days ?? []).find((row: any) => Number(row.position) === position && row.shift_type_id != null)?.field_values ?? {});
  // Ein Stundenplan-Tag traegt mehrere Eintraege: der Streifen zeigt den ersten und merkt sich die weiteren (`also`).
  const also = Array.from({ length }, (_, position) => typesAt(position).slice(1));
  return { pattern, strip, stripValues, also, truncated: Number(pattern.cycle_length) > STRIP_MAX_DAYS };
}

// ---------------------------------------------------------------- Markup

function entryUnit(entry: ScheduleEntry, variant = 'block') {
  const type = entry.shift_type;
  const plan = entry.source === 'pattern';
  return shiftUnitHtml(type, { variant, plan, free: !type, values: entry.field_values });
}

// Der Name einer Zelle fuer Screenreader und Tooltip: Schichtart, bei einem Stundenplan auch das Fach ("1. Stunde, Mathe").
function entryName(entry: ScheduleEntry) {
  if (!entry.shift_type) return t('schedule.freeDay');
  const label = overlayLabel(entry.shift_type, entry.field_values);
  return shiftTypeLabel(entry.shift_type) + (label ? ', ' + label : '');
}

function dayLabel(dateKey: string, cell: DayModel) {
  const parts = cell.primary.map(entryName);
  for (const extra of cell.extras) parts.push(entryName(extra) + ' (' + t('schedule.extraBadgeLabel') + ')');
  for (const entry of cell.cont) parts.push(untilText(entry));
  return dateText(dateKey, { weekday: true }) + ': ' + (parts.length ? parts.join(', ') : t('schedule.mine.noEntry'));
}

/** Eine Zelle des Monatsrasters. */
export function dayCellHtml(dateKey: string, cell: DayModel, { month, today = todayKey(), focusKey }: { month: string; today?: string; focusKey?: string | null }) {
  const date = parseLocalDateKey(dateKey);
  const classes = ['mine-day'];
  if (dateKey.slice(0, 7) !== month) classes.push('mine-day--outside');
  if (isWeekendKey(dateKey)) classes.push('mine-day--weekend');
  const isToday = dateKey === today;
  if (isToday) classes.push('mine-day--today');
  if (cell.cont.length) classes.push('mine-day--cont');
  const shown = cell.primary.slice(0, CELL_MAX_ENTRIES);
  const hidden = cell.primary.length - shown.length;
  const units = shown.map((entry: ScheduleEntry) => entryUnit(entry)).join('')
    + (hidden > 0 ? '<span class="mine-day__more">+' + hidden + '</span>' : '');
  const extras = cell.extras.map((entry: ScheduleEntry) => '<span class="mine-day__extra" title="' + esc(entryName(entry)) + '">+ ' + esc(entry.shift_type ? shiftCode(entry.shift_type) : '?') + '</span>').join('');
  // Die Fortsetzung traegt Kuerzel und Ton ihrer Schicht ("24 bis 08:00"); schmal bleibt das Kuerzel mit gestrichelter Kante.
  const cont = cell.cont.map((entry: ScheduleEntry) => '<span class="mine-day__cont" style="--shift-color:' + esc(safeHexColor(entry.shift_type!.color, 'currentColor')) + '" title="' + esc(entryName(entry)) + '">'
    + '<span class="mine-day__cont-code">' + esc(shiftCode(entry.shift_type)) + '</span><span class="mine-day__cont-text">' + esc(untilText(entry)) + '</span></span>').join('');
  return '<div class="' + classes.join(' ') + '" role="gridcell" data-action="mine-open-day" data-date="' + dateKey + '"'
    + ' tabindex="' + (dateKey === focusKey ? '0' : '-1') + '"' + (isToday ? ' aria-current="date"' : '') + '>'
    + '<span class="sr-only">' + esc(dayLabel(dateKey, cell)) + '</span>'
    + '<div class="mine-day__visual" aria-hidden="true"><span class="mine-day__num">' + esc(dayNumberText(date.getDate())) + '</span>'
    + '<div class="mine-day__entries">' + units + extras + cont + '</div></div></div>';
}

/** Das Raster: Wochentagskopf, eine Zeile je Woche. */
export function monthGridHtml(model: Map<string, DayModel>, days: string[], { month, today = todayKey(), weekStartPref = state.weekStartPref, focusKey }: { month: string; today?: string; weekStartPref?: string | null; focusKey?: string | null }) {
  const order = weekdayOrder(weekStartIndex(weekStartPref));
  const heads = order.map((index) => '<div class="mine-weekday" role="columnheader" aria-label="' + esc(weekdayLongByIndex(index)) + '">' + esc(weekdayShortByIndex(index)) + '</div>').join('');
  const weeks = [];
  for (let i = 0; i < days.length; i += 7) {
    weeks.push('<div class="mine-week" role="row">' + days.slice(i, i + 7).map((key: string) => dayCellHtml(key, model.get(key)!, { month, today, focusKey })).join('') + '</div>');
  }
  const [year, number] = month.split('-').map(Number);
  return '<div class="mine-grid" role="grid" aria-readonly="true" aria-label="' + esc(formatMonthYear(year, number)) + '">'
    + '<div class="mine-weekdays" role="row">' + heads + '</div>'
    + '<div class="mine-weeks" role="rowgroup">' + weeks.join('') + '</div></div>';
}

function nextShiftCard(entry: ScheduleEntry, today: string) {
  const body = entry
    ? '<p class="mine-card__headline">' + esc(upperFirst(relativeDayText(entry.date_key, { today }))) + ', ' + esc(clockText(entry.shift_type!.start_time)) + '</p>'
      + '<button type="button" class="mine-next__shift" data-action="mine-open-day" data-date="' + esc(entry.date_key) + '">' + shiftUnitHtml(entry.shift_type, { variant: 'bar', values: entry.field_values }) + '</button>'
    : '<p class="mine-card__muted">' + esc(t('schedule.mine.nextNone')) + '</p>';
  return '<section class="mine-card mine-card--next"><h2 class="mine-card__eyebrow">' + esc(t('schedule.mine.nextShift')) + '</h2>' + body + '</section>';
}

/** Gueltigkeit eines Rhythmus: Spanne, nur "ab ..." / nur "bis ...", sonst unbefristet. */
export function validityText(pattern: SchedulePattern) {
  if (pattern.valid_from && pattern.valid_until) return dateRangeText(pattern.valid_from, pattern.valid_until);
  if (pattern.valid_from) return t('schedule.mine.fromDate', { date: dateText(pattern.valid_from) });
  if (pattern.valid_until) return t('schedule.mine.untilDate', { date: dateText(pattern.valid_until) });
  return t('schedule.mine.unlimited');
}

function rotationCard(userId: number) {
  const rotation = rotationFor(userId);
  const edit = canWrite(userId)
    ? '<button type="button" class="btn btn--secondary btn--sm" data-action="mine-go-setup"><i data-lucide="repeat" aria-hidden="true"></i>' + esc(t('schedule.mine.setUp')) + '</button>' : '';
  let body;
  if (!rotation) {
    body = '<p class="mine-card__muted">' + esc(t('schedule.mine.noRotation')) + '</p>';
  } else {
    const { pattern } = rotation;
    const validity = validityText(pattern);
    const tiles = rotation.strip.map((type, index) => {
      const unit = shiftUnitHtml(type, { variant: 'tile', plan: true, free: !type, values: rotation.stripValues[index] });
      return rotation.also[index]?.length ? '<span class="mine-multi">' + unit + '<span class="mine-multi__plus">+' + rotation.also[index].length + '</span></span>' : unit;
    }).join('');
    body = '<p class="mine-card__headline">' + esc(pattern.name) + '</p>'
      + '<p class="mine-card__sub">' + esc(t('schedule.mine.cycleDays', { days: pattern.cycle_length })) + ' · ' + esc(validity) + '</p>'
      + '<div class="mine-strip" role="img" aria-label="' + esc(rotation.strip.map((type, index) => (type ? [shiftTypeLabel(type) + (overlayLabel(type, rotation.stripValues[index]) ? ', ' + overlayLabel(type, rotation.stripValues[index]) : ''), ...rotation.also[index].map(shiftTypeLabel)].join(' + ') : t('schedule.freeDay'))).join(', ')) + '">' + tiles
      + (rotation.truncated ? '<span class="mine-strip__more" aria-hidden="true">…</span>' : '') + '</div>';
  }
  return '<section class="mine-card mine-card--rotation"><header class="mine-card__head"><h2 class="mine-card__title">' + esc(t('schedule.mine.rotation')) + '</h2>' + edit + '</header>' + body + '</section>';
}

/** Die Wochen des Monats, in denen die Person Ausnahmen hat, mit sieben Kacheln je Woche. */
export function changesByWeek(userId: number, _month: string, days: string[], model: Map<string, DayModel>, overrides = state.overrides) {
  // Die sieben gezeigten Tage zaehlen, auch die des Nachbarmonats: Beschriftung, Kacheln und
  // "Zurueck zur Rotation" meinen dieselben Tage.
  const changed = new Set(overrides.filter((row) => Number(row.user_id) === Number(userId)).map((row) => row.date_key));
  const weeks = [];
  for (let i = 0; i < days.length; i += 7) {
    const week = days.slice(i, i + 7);
    const rows = week.filter((key: string) => changed.has(key));
    if (!rows.length) continue;
    weeks.push({ from: week[0], to: week[6], days: week, changed: rows, model });
  }
  return weeks;
}

function changesCard(userId: number, month: string, days: string[], model: Map<string, DayModel>) {
  const weeks = changesByWeek(userId, month, days, model);
  const writable = canWrite(userId);
  const rotation = hasRotation(userId);
  const rows = weeks.map((week) => {
    const tiles = week.days.map((key: string) => {
      const cell = model.get(key)?.primary ?? [];
      const entry = cell[0];
      if (!entry) return '<span class="schedule-shift schedule-shift--tile mine-tile-empty" aria-hidden="true"></span>';
      return cell.length > 1 ? '<span class="mine-multi" title="' + esc(cell.map(entryName).join(' + ')) + '">' + entryUnit(entry, 'tile') + '<span class="mine-multi__plus">+' + (cell.length - 1) + '</span></span>' : entryUnit(entry, 'tile');
    }).join('');
    const label = dateRangeText(week.from, week.to);
    const menu = writable ? rowMenuHtml({
      id: 'mine-week-' + week.from,
      label: t('common.moreActionsNamed', { name: label }),
      items: [
        { action: 'mine-fill-month', icon: 'paintbrush', label: t('schedule.mine.fillMonth') },
        ...(rotation ? [{ action: 'mine-revert-week', icon: 'undo-2', label: t('schedule.mine.backToRotation'), danger: true, attrs: { 'data-from': week.from, 'data-to': week.to } }] : []),
      ],
    }) : '';
    return '<li class="mine-week-row"><span class="mine-week-row__label">' + esc(label) + '</span><span class="mine-week-row__tiles">' + tiles + '</span>' + (menu ? '<span class="row-actions">' + menu + '</span>' : '') + '</li>';
  }).join('');
  const fill = writable
    ? '<button type="button" class="btn btn--secondary btn--sm" data-action="mine-fill-month"><i data-lucide="paintbrush" aria-hidden="true"></i>' + esc(t('schedule.mine.fill')) + '</button>' : '';
  return '<section class="mine-card mine-card--changes"><header class="mine-card__head"><h2 class="mine-card__title">' + esc(t('schedule.mine.changesIn', { month: monthName(Number(month.slice(5, 7))) })) + '</h2>' + fill + '</header>'
    + (rows ? '<ul class="mine-weeks-list">' + rows + '</ul>' : '<p class="mine-card__muted">' + esc(t('schedule.mine.noChanges')) + '</p>') + '</section>';
}

function extrasCard(userId: number, month: string, extras = state.extras) {
  const rows = extras
    .filter((row) => Number(row.user_id) === Number(userId) && row.date_key.slice(0, 7) === month)
    .sort((a, b) => a.date_key.localeCompare(b.date_key));
  const list = rows.map((row) => {
    const type = state.types.find((item) => Number(item.id) === Number(row.shift_type_id));
    const meta = [dateText(row.date_key, { weekday: true }), type && hasClockTimes(type) ? shiftTimeText(type) : null, row.note].filter(Boolean).join(' · ');
    return '<li><button type="button" class="mine-extra-row" data-action="mine-open-day" data-date="' + esc(row.date_key) + '">'
      + shiftUnitHtml(type ?? null, { variant: 'tile', free: !type }) + '<span class="mine-extra-row__text"><span class="mine-extra-row__name">' + esc(type ? shiftTypeLabel(type) : t('schedule.extraBadgeLabel')) + '</span>'
      + '<span class="mine-extra-row__sub">' + esc(meta) + '</span></span></button></li>';
  }).join('');
  return '<section class="mine-card mine-card--extras"><h2 class="mine-card__title">' + esc(t('schedule.extraShifts')) + '</h2>'
    + (list ? '<ul class="mine-extras-list">' + list + '</ul>' : '<p class="mine-card__muted">' + esc(t('schedule.mine.noExtras')) + '</p>') + '</section>';
}

function legendHtml(userId: number, entries: ScheduleEntry[]) {
  if (!hasRotation(userId)) return '';
  const sample = entries.find((entry: ScheduleEntry) => entry.shift_type)?.shift_type;
  if (!sample) return '';
  return '<p class="mine-legend">'
    + '<span class="mine-legend__item">' + shiftUnitHtml(sample, { variant: 'tile' }) + esc(t('schedule.mine.legendChanged')) + '</span>'
    + '<span class="mine-legend__item">' + shiftUnitHtml(sample, { variant: 'tile', plan: true }) + esc(t('schedule.mine.legendRotation')) + '</span></p>';
}

// ---------------------------------------------------------------- Woche (Liste)

/** Die sieben Tage der Woche, die `day` enthaelt (Wochenstart des Haushalts). */
export function weekDays(day = mine.weekCursor, weekStartPref = state.weekStartPref) {
  const from = startOfLocalWeekKey(day, weekStartIndex(weekStartPref));
  return Array.from({ length: 7 }, (_, i) => addLocalDays(from, i));
}

function weekRowHtml(row: any, timetable: boolean) {
  const { entry, cont } = row;
  const type = entry.shift_type;
  const meta = rowMeta(entry, timetable);
  // Ein Chip: Kuerzel, Titel, Meta - "Fruehdienst 6-14 · 3B"; am Stundenplan-Tag ohne Zeit (der Tageskopf traegt die Spanne).
  const time = cont ? untilText(entry) : (timetable ? '' : (hasClockTimes(type) ? shiftTimeShortText(type) : t('schedule.allDay')));
  const extra = entry.source === 'extra' ? '<span class="mine-wrow__extra">' + esc(t('schedule.extraBadgeLabel')) + '</span>' : '';
  return '<span class="mine-wrow mine-wrow--' + row.state + '">' + entryUnit(entry, 'tile')
    + '<span class="mine-wrow__main"><span class="mine-wrow__title">' + esc(rowTitle(entry, timetable)) + extra + '</span>'
    + (time ? '<span class="mine-wrow__time">' + esc(time) + '</span>' : '')
    + (meta ? '<span class="mine-wrow__meta">' + esc(meta) + '</span>' : '') + '</span>'
    + (row.state === 'now' ? '<span class="mine-wrow__badge">' + esc(t('schedule.today.badge')) + '</span>' : '') + '</span>';
}

/** Ein Tag der Wochenliste: Kopf (Tag, "heute", Zusammenfassung) und die Eintraege; ein freier Tag nur als Zeile. */
export function weekDayHtml(dateKey: string, cell: DayModel, { today = todayKey(), nowMinutes = null }: { today?: string; nowMinutes?: number | null } = {}) {
  const rows = dayRows([...cell.primary, ...cell.extras], cell.cont, { nowMinutes: dateKey === today ? nowMinutes : null });
  const several = rows.length > 1;
  const timetable = isTimetableDay(rows);
  const isToday = dateKey === today;
  const label = dateText(dateKey, { weekday: true });
  const own = rows.filter((row) => !row.cont).map((row) => row.entry);
  const summary = !rows.length ? t('schedule.today.freeShort') : several ? t('calendar.monthDayEntries', { count: rows.length }) + (longSpanText(own) ? ' \u00b7 ' + longSpanText(own) : '') : '';
  const names = rows.map((row) => rowSpokenName(row.entry, timetable) + (row.cont ? ' (' + untilText(row.entry) + ')' : (timetable || !hasClockTimes(row.entry.shift_type) ? '' : ' ' + shiftTimeText(row.entry.shift_type)))).join(', ');
  return '<button type="button" class="mine-wday' + (isToday ? ' is-today' : '') + (rows.length ? '' : ' is-free') + '" data-action="mine-open-day" data-date="' + esc(dateKey) + '"'
    + ' aria-label="' + esc(label + ': ' + (names || t('schedule.today.freeShort'))) + '">'
    + '<span class="mine-wday__head"><b>' + esc(label) + '</b>' + (isToday ? '<span class="mine-wday__today">' + esc(t('calendar.today')) + '</span>' : '')
    + (summary ? '<span class="mine-wday__summary">' + esc(summary) + '</span>' : '') + '</span>'
    + (rows.length ? '<span class="mine-wday__rows">' + rows.map((row) => weekRowHtml(row, timetable)).join('') + '</span>' : '')
    + '</button>';
}

export function weekListHtml(entries: ScheduleEntry[], { today = todayKey(), nowMinutes = null }: { today?: string; nowMinutes?: number | null } = {}) {
  const days = weekDays();
  const model = buildMonthModel(entries, days);
  return '<div class="mine-wlist" role="list">' + days.map((key) => '<div role="listitem">' + weekDayHtml(key, model.get(key)!, { today, nowMinutes }) + '</div>').join('') + '</div>';
}

function viewSegmentHtml() {
  const item = (value: any, label: string) => '<button type="button" class="segmented__item' + (mine.view === value ? ' is-active' : '') + '" data-action="mine-view" data-view="' + value + '" aria-pressed="' + (mine.view === value ? 'true' : 'false') + '">' + esc(label) + '</button>';
  return '<div class="segmented mine-view" role="group" aria-label="' + esc(t('schedule.household.layout')) + '">' + item('month', t('calendar.viewMonth')) + item('week', t('calendar.viewWeek')) + '</div>';
}

// ---------------------------------------------------------------- Personen

export function members() {
  return overview.people ?? [];
}

/** Die gewaehlte Person: gemerkt, sonst ich (wenn Haushaltsmitglied), sonst die erste. */
export function ensureUser(): number {
  const people = members();
  if (people.some((person) => Number(person.id) === Number(mine.userId))) return mine.userId!;
  const own = people.find((person) => Number(person.id) === Number(currentUserId));
  mine.userId = own ? own.id : (people[0]?.id ?? currentUserId);
  return mine.userId!;
}

function peopleChips(className: string) {
  const people = members();
  if (people.length < 2) return '';
  return personChipsHtml({ filter: 'mine-person', label: t('schedule.mine.peopleLabel'), people, isActive: (person) => Number(person.id) === Number(mine.userId), className });
}

// ---------------------------------------------------------------- Seite

function weekStepperHtml() {
  const days = weekDays();
  const label = dateRangeText(days[0], days[6]);
  const current = days.includes(todayKey());
  return '<div class="mine-stepper" role="group" aria-label="' + esc(label) + '">' + periodStepperHtml({
    prev: { label: t('calendar.prevWeek'), keys: periodArrowKeys().prev, attrs: { 'data-action': 'mine-week', 'data-direction': 'prev' } },
    value: { className: 'mine-stepper__label' + (current ? '' : ' period-stepper__value--away'), text: label, live: true },
    next: { label: t('calendar.nextWeek'), keys: periodArrowKeys().next, attrs: { 'data-action': 'mine-week', 'data-direction': 'next' } },
    reset: { label: t('calendar.today'), current, attrs: { 'data-action': 'mine-week', 'data-direction': 'today' } },
  }) + '</div>';
}

function stepperHtml() {
  if (mine.view === 'week') return weekStepperHtml();
  const [year, number] = mine.month.split('-').map(Number);
  const label = formatMonthYear(year, number);
  const current = mine.month === todayKey().slice(0, 7);
  return '<div class="mine-stepper" role="group" aria-label="' + esc(label) + '">' + periodStepperHtml({
    prev: { label: t('calendar.prevMonth'), keys: periodArrowKeys().prev, attrs: { 'data-action': 'mine-month', 'data-direction': 'prev' } },
    value: { className: 'mine-stepper__label' + (current ? '' : ' period-stepper__value--away'), text: label, live: true },
    next: { label: t('calendar.nextMonth'), keys: periodArrowKeys().next, attrs: { 'data-action': 'mine-month', 'data-direction': 'next' } },
    reset: { label: t('calendar.today'), current, attrs: { 'data-action': 'mine-month', 'data-direction': 'today' } },
  }) + '</div>';
}

export function renderMine() {
  if (mine.error) return '<section class="mine">' + loadErrorHTML({ title: t('common.errorGeneric'), error: mine.error, attrs: { 'data-action': 'mine-retry' } }) + '</section>';
  const userId = ensureUser();
  const today = todayKey();
  if (mine.view === 'week') {
    const now = nowFields();
    return '<section class="mine mine--week" data-user-id="' + esc(String(userId)) + '"' + (mine.loading ? ' aria-busy="true"' : '') + '>'
      + peopleChips('mine-people mine-people--row page-chip-row') + viewSegmentHtml()
      + '<div class="mine__main">' + weekListHtml(mine.loading ? [] : mine.entries, { today, nowMinutes: now.hour * 60 + now.minute }) + '</div>'
      + (mine.loading ? '<span class="sr-only" role="status" aria-live="polite">' + esc(t('common.loading')) + '</span>' : '')
      + '</section>';
  }
  const days = monthGridDays(mine.month);
  const model = buildMonthModel(mine.loading ? [] : mine.entries, days);
  const focusKey = mine.focusDate && days.includes(mine.focusDate) ? mine.focusDate : (days.includes(today) && today.slice(0, 7) === mine.month ? today : mine.month + '-01');
  const writable = canWrite(userId);
  const quick = writable
    ? '<div class="mine-quick"><button type="button" class="btn btn--secondary btn--sm" data-action="mine-fill-month"><i data-lucide="paintbrush" aria-hidden="true"></i>' + esc(t('schedule.mine.fillMonth')) + '</button>'
      + '<span class="mine-quick__text">' + esc(t('schedule.mine.orTapDay')) + '</span></div>' : '';
  const upcoming = nextShift(mine.upcoming, { today });
  return '<section class="mine" data-user-id="' + esc(String(userId)) + '"' + (mine.loading ? ' aria-busy="true"' : '') + '>'
    + peopleChips('mine-people mine-people--row page-chip-row') + viewSegmentHtml()
    + '<div class="mine__main">' + quick
    + monthGridHtml(model, days, { month: mine.month, today, focusKey })
    + legendHtml(userId, mine.entries) + '</div>'
    + '<div class="mine__rail">' + nextShiftCard(upcoming, today) + rotationCard(userId) + changesCard(userId, mine.month, days, model) + extrasCard(userId, mine.month) + '</div>'
    + (mine.loading ? '<span class="sr-only" role="status" aria-live="polite">' + esc(t('common.loading')) + '</span>' : '')
    + '</section>';
}

/** Der Center-Slot des Kopfs: Monat und (ab 768px) die Personen. */
export function renderMineNav() {
  const slot = root?.querySelector<HTMLElement>('.schedule-nav');
  if (!slot || activeView !== 'mine') return;
  slot.replaceChildren();
  slot.insertAdjacentHTML('beforeend', stepperHtml() + peopleChips('mine-people mine-people--nav'));
  window.lucide?.createIcons({ el: slot });
  wireChips(slot);
}

// ---------------------------------------------------------------- Laden

export function gridRange(month = mine.month) {
  const days = monthGridDays(month);
  // Einen Tag davor: eine Nachtschicht vom Vortag des ersten Rasterfelds reicht herein.
  return { from: addLocalDays(days[0], -1), to: days[days.length - 1] };
}

/** Die Woche plus einen Tag davor (eine Nachtschicht vom Vortag reicht herein). */
export function weekRange() {
  const days = weekDays();
  return { from: addLocalDays(days[0], -1), to: days[6] };
}

async function refresh() {
  const userId = ensureUser();
  const { from, to } = mine.view === 'week' ? weekRange() : gridRange();
  const today = todayKey();
  const id = mine.requestId;
  // Der Ausblick haengt weder am Monat noch am Blaettern: je Person und Tag einmal, ein
  // Schreibvorgang (reload) wirft ihn weg.
  const cached = mine.lookahead?.userId === Number(userId) && mine.lookahead.day === today;
  const [month, upcoming] = await Promise.all([
    api.get('/schedule/entries?from=' + from + '&to=' + to + '&user_id=' + Number(userId)),
    cached ? null : api.get('/schedule/entries?from=' + today + '&to=' + addLocalDays(today, UPCOMING_DAYS) + '&user_id=' + Number(userId)),
  ]);
  if (id !== mine.requestId) return false;
  mine.entries = month.data?.entries ?? [];
  if (!cached) mine.lookahead = { userId: Number(userId), day: today, entries: upcoming.data?.entries ?? [] };
  mine.upcoming = mine.lookahead.entries;
  mine.loading = false;
  return true;
}

export async function activate({ step = null, paint, bodyEl }: ViewActivation) {
  ensureUser();
  const hold = step !== null && !mine.loading && !mine.error;
  const id = ++mine.requestId;
  if (hold) {
    mine.error = false;
  } else {
    mine.entries = []; mine.upcoming = []; mine.loading = true; mine.error = false;
    paint();
  }
  try { await refresh(); }
  catch (error) {
    if (id !== mine.requestId) return;
    mine.loading = false; mine.error = error;
  }
  if (id !== mine.requestId) return;
  if (hold) swapPeriod(bodyEl(), step, renderSchedulePage);
  else renderSchedulePage();
}

/** Nach einem Schreibvorgang: der Monat der Person frisch (die Huelle hat die Seitendaten schon). */
export async function reload() {
  ++mine.requestId;
  mine.lookahead = null;
  try { await refresh(); }
  catch (error) { mine.loading = false; mine.error = error; }
}

export function reset() {
  mine.view = loadView();
  Object.assign(mine, { weekCursor: todayKey(), userId: null, month: todayKey().slice(0, 7), entries: [], upcoming: [], lookahead: null, loading: false, error: false, focusDate: null, pendingFocus: null });
}

// ---------------------------------------------------------------- Verdrahtung

function wireChips(host: HTMLElement) {
  host.querySelectorAll<HTMLElement>('[data-person-chips="mine-person"]').forEach((group) => {
    group.addEventListener('click', async (event: UiEvent) => {
      const chip = event.target.closest('[data-filter="mine-person"]');
      if (!chip || Number(chip.dataset.value) === Number(mine.userId)) return;
      mine.userId = Number(chip.dataset.value);
      mine.focusDate = null;
      await requestActivate('mine', { step: 0 });
      const visible = [...(root?.querySelectorAll<HTMLElement>('[data-filter="mine-person"][data-value="' + mine.userId + '"]') ?? [])].find((el) => el.offsetParent !== null);
      visible?.focus();
    });
  });
}

const GRID_STEP = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };

/** Derselbe Tag im Nachbarmonat; ein 31. wird zum letzten Tag des kuerzeren Monats. */
export function sameDayInMonth(dateKey: string, delta: number) {
  const month = shiftMonth(dateKey.slice(0, 7), delta);
  const last = Number(monthPeriodKeys(month).to.slice(8, 10));
  return month + '-' + String(Math.min(Number(dateKey.slice(8, 10)), last)).padStart(2, '0');
}

/** Tastatur des Rasters: Pfeile, Pos1/Ende (Woche), Bild auf/ab (Monat), Enter/Leertaste oeffnet den Tag. */
export function onGridKey(event: UiEvent, { rtl = false, open, focus, step }: { rtl?: boolean; open: (date: string) => unknown; focus: (date: string) => unknown; step: (direction: string, target: any) => unknown }) {
  const cell = event.target.closest?.('[role="gridcell"]');
  if (!cell || event.altKey || event.ctrlKey || event.metaKey) return false;
  const key = event.key;
  const date = cell.dataset.date;
  if (!key || !date) return false;
  if (key === 'Enter' || key === ' ') { event.preventDefault(); open(date); return true; }
  let target: string | null = null;
  if (key in GRID_STEP) target = addLocalDays(date, (rtl && Math.abs(GRID_STEP[key as keyof typeof GRID_STEP]) === 1 ? -1 : 1) * GRID_STEP[key as keyof typeof GRID_STEP]);
  else if (key === 'Home' || key === 'End') {
    const start = startOfLocalWeekKey(date, weekStartIndex(state.weekStartPref));
    target = key === 'Home' ? start : addLocalDays(start, 6);
  } else if (key === 'PageUp' || key === 'PageDown') {
    event.preventDefault();
    step(key === 'PageUp' ? 'prev' : 'next', sameDayInMonth(date, key === 'PageUp' ? -1 : 1));
    return true;
  }
  if (!target) return false;
  event.preventDefault();
  focus(target);
  return true;
}

export function afterRender(body: HTMLElement) {
  wireChips(body);
  const seg = body.querySelector<HTMLElement>('.mine-view');
  if (seg) attachSegmentIndicator(seg, { key: 'schedule-mine-view' });
  const grid = body.querySelector<HTMLElement>('.mine-grid');
  if (!grid) return;
  grid.addEventListener('keydown', (event: UiEvent) => onGridKey(event, {
    rtl: document.documentElement?.dir === 'rtl',
    open: (dateKey: string) => openDay(dateKey),
    focus: (dateKey: string) => {
      const cell = grid.querySelector<HTMLElement>('[data-date="' + dateKey + '"]');
      if (cell) {
        grid.querySelector<HTMLElement>('[role="gridcell"][tabindex="0"]')?.setAttribute('tabindex', '-1');
        cell.setAttribute('tabindex', '0');
        cell.focus();
        mine.focusDate = dateKey;
      } else {
        // Ueber den Rand des Monats hinaus: der Nachbarmonat, der Fokus folgt dem Tag.
        mine.focusDate = dateKey;
        mine.month = dateKey.slice(0, 7);
        requestActivate('mine', { step: dateKey < grid.querySelector<HTMLElement>('[role="gridcell"]')!.dataset.date! ? -1 : 1 })
          .then(() => root?.querySelector<HTMLElement>('.mine-grid [data-date="' + dateKey + '"]')?.focus());
      }
    },
    step: (direction: string, target: any) => {
      mine.pendingFocus = target;
      root?.querySelector<HTMLElement>('[data-action="mine-month"][data-direction="' + direction + '"]')?.click();
    },
  }));
  if (mine.focusDate && document.activeElement === document.body) body.querySelector<HTMLElement>('.mine-grid [data-date="' + mine.focusDate + '"]')?.focus();
}

export async function openDay(dateKey: string) {
  mine.focusDate = dateKey;
  await openDaySheet({ userId: ensureUser(), dateKey });
  const cell = root?.querySelector<HTMLElement>('.mine-grid [data-date="' + dateKey + '"]');
  if (cell && (document.activeElement === document.body || !document.activeElement)) cell.focus();
}

export const actions = {
  'mine-open-day': async (button: HTMLElement) => { await openDay(button.dataset.date!); },
  'mine-month': async (button: HTMLElement) => {
    const today = todayKey().slice(0, 7);
    const direction = button.dataset.direction;
    const next = direction === 'prev' ? shiftMonth(mine.month, -1) : direction === 'next' ? shiftMonth(mine.month, 1) : today;
    const towards = direction === 'today' ? Math.sign(next.localeCompare(mine.month)) : (direction === 'prev' ? -1 : 1);
    mine.month = next;
    // Bild auf/ab nennt den Tag, auf dem der Fokus im neuen Monat landet.
    const landing = mine.pendingFocus;
    mine.pendingFocus = null;
    mine.focusDate = landing;
    const focused = document.activeElement?.closest?.<HTMLElement>('[data-action="mine-month"]');
    const keep = focused && focused.dataset.direction !== 'today' ? focused.dataset.direction : null;
    await requestActivate('mine', { step: towards });
    if (keep) root?.querySelector<HTMLElement>('[data-action="mine-month"][data-direction="' + keep + '"]')?.focus();
    if (landing) root?.querySelector<HTMLElement>('.mine-grid [data-date="' + landing + '"]')?.focus();
  },
  'mine-week': async (button: HTMLElement) => {
    const direction = button.dataset.direction;
    const next = direction === 'prev' ? addLocalDays(mine.weekCursor, -7) : direction === 'next' ? addLocalDays(mine.weekCursor, 7) : todayKey();
    const towards = direction === 'today' ? Math.sign(next.localeCompare(mine.weekCursor)) : (direction === 'prev' ? -1 : 1);
    mine.weekCursor = next;
    const focused = document.activeElement?.closest?.<HTMLElement>('[data-action="mine-week"]');
    const keep = focused && focused.dataset.direction !== 'today' ? focused.dataset.direction : null;
    await requestActivate('mine', { step: towards });
    if (keep) root?.querySelector<HTMLElement>('[data-action="mine-week"][data-direction="' + keep + '"]')?.focus();
  },
  'mine-view': async (button: HTMLElement) => {
    const hadFocus = document.activeElement === button;
    const next = button.dataset.view === 'week' ? 'week' : 'month';
    if (next === mine.view) return;
    mine.view = next;
    saveView(next);
    // Die Woche folgt dem Monat und umgekehrt: der Monat der Woche, die Woche des angesehenen Monats (heute, wenn darin).
    if (next === 'week') mine.weekCursor = mine.month === todayKey().slice(0, 7) ? todayKey() : mine.month + '-01';
    else mine.month = mine.weekCursor.slice(0, 7);
    await requestActivate('mine', { step: 0 });
    if (hadFocus) root?.querySelector<HTMLElement>('[data-action="mine-view"][data-view="' + next + '"]')?.focus();
  },
  'mine-retry': async () => { await requestActivate('mine', {}); },
  'mine-go-setup': async () => { void navigate(scheduleRouteForView('setup')); },
  'mine-fill-month': async () => { await openMonthEditor({ userId: ensureUser(), month: mine.month }); },
  'mine-revert-week': async (button: HTMLElement) => {
    const userId = ensureUser();
    const { from, to } = button.dataset;
    // Alle Ausnahmen der sieben gezeigten Tage, auch die des Nachbarmonats.
    const rows = state.overrides.filter((row) => Number(row.user_id) === Number(userId) && row.date_key >= from! && row.date_key <= to!);
    if (!rows.length) return;
    await revertDays({ userId, rows, confirm: true, detail: t('schedule.mine.revertWeekDetail', { count: rows.length }) });
  },
};

export const readSafeActions = ['mine-open-day', 'mine-month', 'mine-week', 'mine-view', 'mine-retry', 'mine-go-setup'];

export const __test = { rotationCard, mine, weekDays, weekDayHtml, weekListHtml, weekRange, validityText, sameDayInMonth, shiftMonth, monthGridDays, buildMonthModel, dayCellHtml, monthGridHtml, nextShift, rotationFor, changesByWeek, renderMine, onGridKey };
