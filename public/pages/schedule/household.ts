import type { ScheduleView } from './types.ts';
import { accountKey } from '/utils/account-storage.ts';
import type { UiEvent } from './types.ts';
import type { ViewActivation } from './types.ts';
import type { ScheduleEntry, SchedulePerson, ShiftType } from './types.ts';
import { api } from '/api.js';
import { t, getLocale } from '/i18n.js';
import { dateRangeText, dateText, hourAxisText, shiftTimeText, clockText } from '/utils/date-format.ts';
import { esc } from '/utils/html.ts';
import { periodStepperHtml, periodArrowKeys, swapPeriod } from '/utils/period-stepper.ts';
import { initials } from '/utils/initials.ts';
import { shiftTypeLabel } from '/utils/shift-label.ts';
import { safeHexColor } from '/utils/color.ts';
import { todayKey, addLocalDays, weekStartIndex, startOfLocalWeekKey, parseLocalDateKey, defaultDateInPeriod } from '/shared/date.ts';
import { emptyStateHTML, loadErrorHTML } from '/utils/empty-state.ts';
import { attachSegmentIndicator } from '/utils/segment-indicator.ts';
import { renderAvatarStack, sharedSurname } from '/components/user-multi-select.ts';
import { openFilterSheet, filterChipsHtml } from '/utils/filter-sheet.ts';
import { nowFields } from '/shared/timezone.ts';
import { openDaySheet } from './day-sheet.ts';
import {
  activeView, requestActivate, setOverviewAlignPending, emptyPatternState, emptyPlanningNeedsTypesState, formatHours, overview, overviewAlignPending,
  overviewRequestId, planningNeedsShiftTypes, renderSchedulePage, root, setOverview, state, userName, planFabIntent, bumpOverviewRequestId,
  personDiscHtml, dayHeadHtml, shiftUnitHtml, shiftMinutes, tally, clockMinutes, hasClockTimes, isOffDay, MINUTES_PER_DAY, overlayLabel, compactSpanText, longSpanText, dayRows, personNowText, rowTitle, rowMeta, rowSpokenName, isTimetableDay, currentUserId } from './shared.ts';

// "Haushalt"-Tab: mehrere Haushaltsmitglieder nebeneinander (#1018). people
// kommt vorgefiltert vom Server (GET /schedule/household-members,
// householdMemberSql()); selectedIds ist rein clientseitig und loest nie einen
// Fetch aus - nur das Blaettern tut das (siehe refreshOverview()).
const OVERVIEW_SELECTION_KEY = 'yuvomi:schedule:overview:people';
const LAYOUT_KEY = 'yuvomi:schedule:household:layout';
// Ab dieser Breite des Inhalts stehen zwei Wochen im Raster (darunter eine).
const TWO_WEEKS_MIN_WIDTH = 1024;
// Geholt werden immer 14 Tage: Raster-Breite und Leisten-Wochen aendern so nie die Anfrage.
const FETCH_DAYS = 14;
const AXIS_HOURS = [0, 6, 12, 18];

/**
 * Reine Filterfunktion: eine gespeicherte Auswahl gegen die Liste der heute
 * tatsaechlich waehlbaren Personen pruefen. Eine veraltete Id (Haushaltshilfe
 * geworden, entfernter Gast, geloeschtes Konto) faellt still heraus statt
 * einen Fehler zu werfen - dieselbe Toleranz wie calendar.ts'
 * normalizeCalendarView() gegenueber einem unbekannten gespeicherten Wert.
 */
export function normalizeOverviewSelection(rawIds: unknown, eligibleIds: number[]) {
  if (!Array.isArray(rawIds)) return [];
  // IN DER REIHENFOLGE DER WAEHLBAREN, NICHT DER GESPEICHERTEN (#1644): die
  // Reihen stehen in der Haushaltsreihenfolge, in der `eligibleIds` vom Server kommt.
  const chosen = new Set(rawIds);
  return [...eligibleIds].filter((id) => chosen.has(id));
}

// Personal choices are kept per account (#3600): without a signed-in account nothing is read or kept.
export function loadSavedOverviewSelection(userId: number | null | undefined) {
  const key = accountKey(OVERVIEW_SELECTION_KEY, userId);
  if (!key) return [];
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.map(Number) : [];
  } catch { return []; }
}

/* Hat die Person je selbst gewaehlt? Eine gespeicherte LEERE Auswahl ist eine
 * Wahl ("Auswahl leeren") und bleibt leer; nur wer nie gewaehlt hat, bekommt
 * die Vorgabe aus initialOverviewSelection(). */
export function hasSavedOverviewSelection(userId: number | null | undefined) {
  const key = accountKey(OVERVIEW_SELECTION_KEY, userId);
  if (!key) return false;
  try { return localStorage.getItem(key) !== null; } catch { return false; }
}

/**
 * Die Auswahl, mit der der Haushalt aufgeht: die gespeicherte, und ohne eine
 * solche ALLE Haushaltsmitglieder - der Reiter heisst "Haushalt" und zeigt
 * sofort alle. Rein: Eingaben als Parameter, damit ein Test sie belegt.
 */
export function initialOverviewSelection({ saved, hasSaved, eligibleIds }: { saved: number[] | null | undefined; hasSaved: boolean; eligibleIds: number[] }) {
  if (hasSaved) return normalizeOverviewSelection(saved, eligibleIds);
  return [...eligibleIds];
}

function saveOverviewSelection(ids: number[]) {
  const key = accountKey(OVERVIEW_SELECTION_KEY, currentUserId);
  if (!key) return;
  try { localStorage.setItem(key, JSON.stringify(ids)); } catch {}
}

// Raster | Leisten, gemerkt wie frueher Woche/Tag. Der Wert lebt hier im Modul:
// der geteilte Zustand (shared.ts) kennt nur Woche/Tag.
const LAYOUTS = ['grid', 'lines', 'today'];

/** Die gespeicherte Wahl, sonst null: wer nie gewaehlt hat, bekommt die Vorgabe der Breite (currentLayout). */
function storedLayout() {
  const key = accountKey(LAYOUT_KEY, currentUserId);
  if (!key) return null;
  try { const value = localStorage.getItem(key); return value !== null && LAYOUTS.includes(value) ? value : null; } catch { return null; }
}

export function loadSavedLayout() {
  return storedLayout() ?? 'grid';
}

function saveLayout(value: any) {
  const key = accountKey(LAYOUT_KEY, currentUserId);
  if (!key) return;
  try { localStorage.setItem(key, value); } catch {}
}

/** The entries of the shown days, by `userId|dateKey` (indexEntries()). */
type DayIndex = Map<string, ScheduleEntry[]>;

/** What every layout of the household view draws from. */
interface GridContext {
  days: string[];
  people: number[];
  index: DayIndex;
  today: string;
  loading: boolean;
}

let layoutChoice = storedLayout();
// Ein schmaler Inhalt (Telefon) beginnt bei "Heute", ohne eigene Wahl; sonst das Raster. Die gespeicherte Wahl gewinnt immer.
const PHONE_MAX_WIDTH = 719;
function currentLayout() {
  if (layoutChoice) return layoutChoice;
  // Die Breite des Inhalts; noch nicht gemessen (erster Aufbau), die des Fensters.
  const width = root?.querySelector<HTMLElement>('.schedule-body')?.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 0) || 0;
  return width > 0 && width <= PHONE_MAX_WIDTH ? 'today' : 'grid';
}
let forcedWeeks: number | null = null; // nur der Test
let nowOverride: { hour: number; minute: number; dateKey?: string } | null = null; // nur der Test
let redraw = () => renderSchedulePage(); // der Test faengt das Neuzeichnen ab
let renderedWeeks = 1;

/** Eine oder zwei Wochen im Raster: nach der Breite des Inhalts, nie nach dem Geraet. */
export function visibleWeeks() {
  if (forcedWeeks) return forcedWeeks;
  const width = root?.querySelector<HTMLElement>('.schedule-body')?.clientWidth ?? 0;
  return width >= TWO_WEEKS_MIN_WIDTH ? 2 : 1;
}

/**
 * Einen Tag vor dem ersten sichtbaren Tag mitholen: eine Nachtschicht oder ein
 * 24-h-Dienst auf dem letzten Tag der VORIGEN Woche wird sonst nie geladen, und
 * ihre Fortsetzung auf dem ersten sichtbaren Tag faellt ersatzlos weg
 * (#1022). Die Feiertage brauchen das nicht, sie kennen keine Fortsetzung.
 */
export function overviewFetchRange(weekCursor: string, weekStartPref: string | null | undefined) {
  const weekStart = weekStartIndex(weekStartPref);
  const from = startOfLocalWeekKey(weekCursor, weekStart);
  return { entriesFrom: addLocalDays(from, -1), from, to: addLocalDays(from, FETCH_DAYS - 1) };
}

export async function refreshOverview() {
  const requestId = overviewRequestId;
  const { entriesFrom, from, to } = overviewFetchRange(overview.weekCursor, state.weekStartPref);
  const [entriesRes, holidaysRes] = await Promise.all([
    api.get(`/schedule/entries?from=${entriesFrom}&to=${to}`),
    api.get(`/calendar/holidays?from=${from}&to=${to}`).catch(() => ({ data: [] })),
  ]);
  if (requestId !== overviewRequestId) return; // ueberholt - siehe refreshStatistics()
  setOverview({
    ...overview,
    entries: entriesRes.data?.entries ?? [],
    holidays: holidaysRes.data ?? [],
    loading: false,
  });
}

// ---------------------------------------------------------------------------
// Reine Bausteine: Tage, Eintraege je Person und Tag, Balken der Leisten.
// ---------------------------------------------------------------------------

/** Die sichtbaren Tage: Leisten eine Woche, Raster eine oder zwei. */
export function householdDays(weekCursor = overview.weekCursor, weeks = visibleWeeks(), mode = currentLayout()) {
  if (mode === 'today') return [weekCursor];
  const from = startOfLocalWeekKey(weekCursor, weekStartIndex(state.weekStartPref));
  const count = mode === 'lines' ? 7 : 7 * weeks;
  return Array.from({ length: count }, (_, i) => addLocalDays(from, i));
}

const isWeekend = (dateKey: string) => [0, 6].includes(parseLocalDateKey(dateKey).getDay());

/**
 * Eintraege je Tag und Person. Ein Frei-Marker (kein Schichtart) faellt weg,
 * sobald am selben Tag eine echte Schicht steht; je Tag chronologisch (ohne
 * Uhrzeit zuerst) - GET /entries sortiert nicht (Migration 188, mehrere
 * Bloecke je Zyklustag).
 */
export function indexEntries(entries: ScheduleEntry[]) {
  const byKey = new Map();
  for (const entry of entries ?? []) {
    const key = `${entry.date_key}:${entry.user_id}`;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(entry);
  }
  const start = (entry: ScheduleEntry) => (hasClockTimes(entry.shift_type) ? clockMinutes(entry.shift_type.start_time) : -1);
  for (const [key, list] of byKey) {
    const typed = list.filter((entry: ScheduleEntry) => entry.shift_type);
    byKey.set(key, (typed.length ? typed : list).sort((a: any, b: any) => start(a) - start(b)));
  }
  return byKey;
}

const dayEntries = (index: DayIndex, dateKey: string, userId: number) => index.get(`${dateKey}:${userId}`) ?? [];

/**
 * Die Balken EINER Person an EINEM Tag (Leisten): `{ entry, type, start, end,
 * band, cont, row }` in Minuten des Tages. Ganztaegiges (ohne Uhrzeit) ist ein Band
 * ueber den ganzen Tag; was ueber Mitternacht reicht (Nachtschicht, 24-h-Dienst)
 * endet an 24:00 und kommt am Folgetag als Fortsetzung (`cont`) von 00:00 bis zu
 * seinem Ende. Ueberlappendes rutscht in eine weitere Zeile (`rows`). `free`: kein
 * Balken - ein freier und ein leerer Tag lesen sich in der Spur gleich.
 */
export function laneBars(index: DayIndex, dateKey: string, userId: number) {
  const bars: any[] = [];
  for (const entry of dayEntries(index, dateKey, userId)) {
    const type = entry.shift_type;
    if (!type) continue;
    if (!hasClockTimes(type)) { bars.push({ entry, type, start: 0, end: MINUTES_PER_DAY, band: true, cont: false }); continue; }
    const start = clockMinutes(type.start_time);
    bars.push({ entry, type, start, end: Math.min(start + shiftMinutes(type), MINUTES_PER_DAY), band: false, cont: false });
  }
  for (const entry of dayEntries(index, addLocalDays(dateKey, -1), userId)) {
    const type = entry.shift_type;
    if (!hasClockTimes(type)) continue;
    const end = clockMinutes(type.start_time) + shiftMinutes(type);
    if (end > MINUTES_PER_DAY) bars.push({ entry, type, start: 0, end: end - MINUTES_PER_DAY, band: false, cont: true });
  }
  bars.sort((a, b) => a.start - b.start || b.end - a.end);
  const rowEnds: number[] = [];
  for (const bar of bars) {
    let row = rowEnds.findIndex((end) => end <= bar.start);
    if (row === -1) row = rowEnds.length;
    rowEnds[row] = bar.end;
    bar.row = row;
  }
  return { bars, rows: Math.max(1, rowEnds.length), free: isOffDay(dayEntries(index, dateKey, userId), dayEntries(index, addLocalDays(dateKey, -1), userId)) };
}

/** Wer an diesem Tag frei hat (`isOffDay`, shared.ts): auch Urlaub und krank sind nicht frei, eine laufende Nacht oder ein 24-h-Dienst ebenso. */
export function freePeopleOn(index: DayIndex, dateKey: string, userIds: number[]) {
  return userIds.filter((id: number) => isOffDay(dayEntries(index, dateKey, id), dayEntries(index, addLocalDays(dateKey, -1), id)));
}

// ---------------------------------------------------------------------------
// Personen, Beschriftungen
// ---------------------------------------------------------------------------

function overviewPerson(userId: number) {
  const person = overview.people.find((p) => Number(p.id) === Number(userId));
  const name = person?.display_name ?? userName(userId) ?? '';
  return { id: userId, display_name: name, avatar_color: person?.avatar_color ?? null, avatar_data: person?.avatar_data ?? null };
}

// Der Vorname ohne den gemeinsamen Nachnamen (sharedSurname, dieselbe Regel wie
// die Personen-Chips); der volle Name bleibt der zugaengliche Name.
function nameParts(userId: number, surname: string) {
  const name = String(overviewPerson(userId).display_name ?? '').trim();
  const short = surname && name.endsWith(` ${surname}`) ? name.slice(0, -(surname.length + 1)) : name;
  return { name, short };
}

/** Scheibe, Vorname und - wo gegeben - eine Zeile darunter (Stunden). */
export function personHeadHtml(userId: number, { surname = sharedSurname(overview.people), hours = null, size = 32, className = '' }: { surname?: string; hours?: { text: string; label: string } | null; size?: number; className?: string } = {}) {
  const { name, short } = nameParts(userId, surname);
  const full = short !== name ? `<span class="sr-only"> ${esc(surname)}</span>` : '';
  return `<div class="schedule-household__who${className ? ` ${className}` : ''}" title="${esc(name)}" data-user="${Number(userId)}">${personDiscHtml(overviewPerson(userId), { size })}<span class="schedule-household__who-text"><span class="schedule-household__name">${esc(short)}${full}</span>${hours ? `<span class="schedule-household__meta" title="${esc(hours.label)}">${esc(hours.text)}<span class="sr-only">. ${esc(hours.label)}</span></span>` : ''}</span></div>`;
}

const entryTimeText = (type: ShiftType | null | undefined) => (hasClockTimes(type) ? shiftTimeText(type) : t('schedule.allDay'));

// Der Name eines Eintrags: Schichtart, bei einem Stundenplan auch das Fach ("1. Stunde, Mathe").
const entryTitle = (entry: ScheduleEntry) => shiftTypeLabel(entry.shift_type) + (overlayLabel(entry.shift_type, entry.field_values) ? ', ' + overlayLabel(entry.shift_type, entry.field_values) : '');

function describeEntries(list: ScheduleEntry[]) {
  if (!list.length) return t('schedule.household.nothingPlanned');
  return list.map((entry: ScheduleEntry) => (entry.shift_type
    ? `${entryTitle(entry)} ${entryTimeText(entry.shift_type)}${entry.source === 'pattern' ? ` · ${t('schedule.household.fromRotation')}` : ''}${entry.source === 'extra' ? ` · ${t('schedule.extraBadgeLabel')}` : ''}`
    : t('schedule.freeDay'))).join(', ');
}

const cellLabel = (userId: number, dateKey: string, what: string) => t('schedule.household.cellLabel', { name: nameParts(userId, '').name, date: dateText(dateKey, { weekday: true }), what });

const openDayAttrs = (userId: number, dateKey: string) => `data-action="household-open-day" data-user="${Number(userId)}" data-date="${esc(dateKey)}"`;

function holidaysOn(dateKey: string) {
  return overview.holidays.filter((holiday) => holiday.start_date <= dateKey && holiday.end_date >= dateKey);
}

const holidayTitle = (h: { name?: string | null; regions?: string[] }) => (h.regions?.length ? `${h.name} (${h.regions.join(', ')})` : String(h.name ?? ''));

function dayHeadWithHolidays(dateKey: string, today: string) {
  const holidays = holidaysOn(dateKey)
    .map((h) => `<div class="schedule-household__holiday" style="--holi-color:${esc(safeHexColor(h.color, 'var(--color-text-tertiary)'))}" title="${esc(holidayTitle(h))}"><span>${esc(h.regions?.length === 1 ? `${h.regions[0]} \u00b7 ${h.name}` : holidayTitle(h))}</span></div>`).join('');
  return `${dayHeadHtml(dateKey, { today })}${holidays ? `<div class="schedule-household__holidays">${holidays}</div>` : ''}`;
}

const dayClass = (dateKey: string, today: string) => `${dateKey === today ? ' is-today' : ''}${isWeekend(dateKey) ? ' is-weekend' : ''}`;

// ---------------------------------------------------------------------------
// Raster: Personen x Tage (breit), Tage x Personen mit Kuerzel-Kacheln (schmal)
// ---------------------------------------------------------------------------

// Haengt etwas an das Ende der Einheit (ihr letztes </span>), damit die Fortsetzung
// in derselben Kante steht wie die Schicht selbst.
const withTail = (unit: string, tail: string) => unit.replace(/<\/span>$/, `${tail}</span>`);

// Ab drei Eintraegen an einem Tag (ein Stundenplan) wird die Zelle EIN Block: die Spanne vom fruehesten Beginn bis zum spaetesten Ende
// und die Zahl ("8-13:20 · 6"). Zwei Eintraege (Schule + Schwimmen) bleiben einzeln. Die Kante traegt die Farbe, wenn alle Eintraege
// sie teilen, sonst eine neutrale: eine Farbe der ersten Stunde sagte etwas ueber die anderen aus, was nicht stimmt. Zusatzschichten
// zaehlen mit und tragen ihr "+". Nachtschichten enden am Folgetag (Beginn + Dauer, nicht auf 24:00 gekappt), das Ende steht in der Uhrzeit des Folgetags.
export const COMPACT_ENTRIES = 3;

export { compactSpanText };

function compactUnit(list: ScheduleEntry[]) {
  const colors = new Set(list.map((entry: ScheduleEntry) => safeHexColor(entry.shift_type?.color, '')));
  const color = colors.size === 1 && [...colors][0] ? [...colors][0] : 'var(--color-border-strong)';
  const span = compactSpanText(list);
  const title = describeEntries(list);
  const extra = list.some((entry: ScheduleEntry) => entry.source === 'extra') ? '<span class="schedule-household__extra" aria-hidden="true">+</span>' : '';
  // Auch im Stapel des Telefons (Kachelhoehe 28 px) traegt der Block die Spanne: ihre Zeit ist sein Zweck, die Zelle dort ist breit genug.
  const inner = `<span class="schedule-shift__code schedule-shift__span">${esc(span || String(list.length)).replace(/([\u2013-])/, '$1<wbr>')}</span><span class="schedule-shift__time">\u00b7 ${list.length}${extra}</span>`;
  return `<span class="schedule-shift schedule-shift--block schedule-shift--stack" style="--shift-color:${esc(color)}" title="${esc(title)}">${inner}</span>`;
}

function cellUnits(list: ScheduleEntry[], variant: string) {
  if (!list.length) return '<span class="schedule-household__empty" aria-hidden="true"></span>';
  if (list.length >= COMPACT_ENTRIES) return compactUnit(list);
  return list.map((entry: ScheduleEntry) => {
    const unit = shiftUnitHtml(entry.shift_type, { variant, plan: entry.source === 'pattern', free: !entry.shift_type, values: entry.field_values });
    // Eine Zusatzschicht traegt ein "+": sie kommt zu dem dazu, was geplant ist, und sieht sonst aus wie ein zweiter Eintrag.
    return entry.source === 'extra' ? withTail(unit, '<span class="schedule-household__extra" aria-hidden="true">+</span>') : unit;
  }).join('');
}

// Stunden je Woche: die Zeile nennt nur die Werte, das Etikett (title, Screenreader) welche Woche welcher ist.
function hoursMeta(userId: number, days: string[], entries: ScheduleEntry[]) {
  const weeks = [];
  for (let i = 0; i < days.length; i += 7) {
    const week = days.slice(i, i + 7);
    const set = new Set(week);
    weeks.push({ range: dateRangeText(week[0], week[week.length - 1]), hours: formatHours(tally(entries.filter((entry: ScheduleEntry) => Number(entry.user_id) === Number(userId) && set.has(entry.date_key))).minutes) });
  }
  const text = weeks.length > 1 ? t('schedule.household.hoursWeeks', { first: weeks[0].hours, second: weeks[1].hours }) : t('schedule.household.hoursWeek', { hours: weeks[0].hours });
  return { text, label: weeks.map((w) => t('schedule.household.weekHours', w)).join(', ') };
}

function rosterHtml({ days, people, index, entries, today, loading }: GridContext & { entries: ScheduleEntry[] }) {
  const surname = sharedSurname(overview.people);
  const head = `<div class="schedule-household__corner"></div>${days.map((dateKey: string, i: number) => `<div class="schedule-household__day-head${dayClass(dateKey, today)}${i > 0 && i % 7 === 0 ? ' is-week-start' : ''}" data-date="${esc(dateKey)}">${dayHeadWithHolidays(dateKey, today)}</div>`).join('')}`;
  const rows = people.map((userId: number) => `<div class="schedule-household__person">${personHeadHtml(userId, { surname, hours: loading ? null : hoursMeta(userId, days, entries) })}</div>${days.map((dateKey: string, i: number) => {
    const list = dayEntries(index, dateKey, userId);
    return `<button type="button" class="schedule-household__cell${dayClass(dateKey, today)}${i > 0 && i % 7 === 0 ? ' is-week-start' : ''}" ${openDayAttrs(userId, dateKey)} aria-label="${esc(cellLabel(userId, dateKey, describeEntries(list)))}">${cellUnits(list, 'block')}</button>`;
  }).join('')}`).join('');
  // Wer frei ist - die Familienfrage hinter einem gemeinsamen Plan.
  const freeRow = loading ? '' : `<div class="schedule-household__person schedule-household__person--free"><span class="schedule-household__who-text"><span class="schedule-household__name">${esc(t('schedule.household.free'))}</span><span class="schedule-household__meta">${esc(t('schedule.household.freeHint'))}</span></span></div>${days.map((dateKey: string, i: number) => {
    const free = freePeopleOn(index, dateKey, people);
    const label = free.length ? t('schedule.household.freeNames', { names: new Intl.ListFormat(getLocale(), { style: 'narrow', type: 'conjunction' }).format(free.map((id: number) => nameParts(id, '').name)) }) : '';
    return `<div class="schedule-household__cell schedule-household__cell--free${dayClass(dateKey, today)}${i > 0 && i % 7 === 0 ? ' is-week-start' : ''}"${label ? ` role="img" aria-label="${esc(label)}"` : ''}>${free.map((id: number) => personDiscHtml(overviewPerson(id), { size: 22 })).join('')}</div>`;
  }).join('')}`;
  return `<div class="schedule-household__roster" style="--days:${days.length}" role="group" aria-label="${esc(t('schedule.household.rosterLabel'))}">${head}${rows}${freeRow}</div>`;
}

// Schmal: Tage untereinander, Personen nebeneinander, Schichten als Kuerzel-Kachel.
function stackHtml({ days, people, index, today }: Omit<GridContext, 'loading'>) {
  const surname = sharedSurname(overview.people);
  const heads = people.map((userId: number) => personHeadHtml(userId, { surname, size: 28, className: 'schedule-household__who--stacked' })).join('');
  const rows = days.map((dateKey: string) => `<div class="schedule-household__stack-day${dayClass(dateKey, today)}" data-date="${esc(dateKey)}"><div class="schedule-household__stack-head">${dayHeadWithHolidays(dateKey, today)}</div>${people.map((userId: number) => {
    const list = dayEntries(index, dateKey, userId);
    return `<button type="button" class="schedule-household__stack-cell" ${openDayAttrs(userId, dateKey)} aria-label="${esc(cellLabel(userId, dateKey, describeEntries(list)))}">${cellUnits(list, 'tile')}</button>`;
  }).join('')}</div>`).join('');
  return `<div class="schedule-household__stack" style="--people:${people.length}" role="group" aria-label="${esc(t('schedule.household.rosterLabel'))}"><div class="schedule-household__stack-people"><span></span>${heads}</div>${rows}</div>`;
}

function legendHtml(days: string[], entries: ScheduleEntry[]) {
  const visible = new Set(days);
  const used = new Map();
  let planType: ShiftType | null = null;
  for (const entry of entries) {
    if (!visible.has(entry.date_key) || !entry.shift_type) continue;
    used.set(Number(entry.shift_type.id), entry.shift_type);
    if (entry.source === 'pattern' && !planType) planType = entry.shift_type;
  }
  if (!used.size) return '';
  const items = [...used.values()].map((type) => `<span class="schedule-household__legend-item">${shiftUnitHtml(type, { variant: 'tile' })}<span>${esc(type.name)}</span></span>`);
  if (planType) items.push(`<span class="schedule-household__legend-item">${shiftUnitHtml(planType, { variant: 'tile', plan: true })}<span>${esc(t('schedule.household.fromRotation'))}</span></span>`);
  return `<p class="schedule-household__legend" aria-label="${esc(t('schedule.household.legend'))}">${items.join('')}</p>`;
}

// ---------------------------------------------------------------------------
// Leisten: je Tag eine Karte, je Person eine 0-24-h-Spur
// ---------------------------------------------------------------------------

const pct = (minutes: number) => `${((minutes / MINUTES_PER_DAY) * 100).toFixed(3)}%`;

function barHtml(bar: any, rows: number, userId: number) {
  const { type, entry, cont, band } = bar;
  const unit = entry.source === 'extra'
    ? withTail(shiftUnitHtml(type, { variant: 'pill', values: entry.field_values }), '<span class="schedule-household__extra" aria-hidden="true">+</span>')
    : shiftUnitHtml(type, { variant: 'pill', plan: entry.source === 'pattern', values: entry.field_values });
  const until = cont ? `<span class="schedule-household__until">${esc(t('schedule.household.until', { time: clockText(type.end_time, { suffix: false }) }))}</span>` : '';
  const what = `${entryTitle(entry)} ${cont ? t('schedule.household.until', { time: clockText(type.end_time, { suffix: false }) }) : entryTimeText(type)}${entry.source === 'pattern' ? ` · ${t('schedule.household.fromRotation')}` : ''}${entry.source === 'extra' ? ` · ${t('schedule.extraBadgeLabel')}` : ''}`;
  const place = `inset-inline-start:min(${pct(bar.start)}, calc(100% - var(--bar-min)));inline-size:${pct(bar.end - bar.start)};inset-block-start:${(bar.row * 100) / rows}%;block-size:${100 / rows}%`;
  return `<button type="button" class="schedule-household__bar${cont ? ' is-cont' : ''}${band ? ' is-band' : ''}" style="${place}" ${openDayAttrs(userId, entry.date_key)} aria-label="${esc(cellLabel(userId, entry.date_key, what))}">${until ? withTail(unit, until) : unit}</button>`;
}

function linesHtml({ days, people, index, today, loading }: GridContext) {
  const surname = sharedSurname(overview.people);
  const now = nowOverride ?? nowFields();
  const axis = `<div class="schedule-household__axis" aria-hidden="true"><span></span><div>${AXIS_HOURS.map((h) => `<span style="inset-inline-start:${pct(h * 60)}">${esc(hourAxisText(h))}</span>`).join('')}</div></div>`;
  const cards = days.map((dateKey: string) => {
    const lanes = people.map((userId: number) => {
      const { bars, rows, free } = loading ? { bars: [], rows: 1, free: false } : laneBars(index, dateKey, userId);
      const { name } = nameParts(userId, surname);
      return `<div class="schedule-household__lane" data-user="${Number(userId)}"><span class="schedule-household__lane-who" title="${esc(name)}">${personDiscHtml(overviewPerson(userId), { size: 28 })}<span class="sr-only">${esc(name)}</span></span><div class="schedule-household__track" style="--rows:${rows}">${bars.map((bar) => barHtml(bar, rows, userId)).join('')}${free ? `<span class="schedule-household__lane-free">${esc(t('schedule.household.free'))}</span>` : ''}</div></div>`;
    }).join('');
    const nowLine = dateKey === today ? `<div class="schedule-household__now" aria-hidden="true"><span style="inset-inline-start:${pct(now.hour * 60 + now.minute)}"></span></div>` : '';
    return `<article class="schedule-household__day${dayClass(dateKey, today)}" data-date="${esc(dateKey)}"><header class="schedule-household__day-title">${dayHeadWithHolidays(dateKey, today)}</header><div class="schedule-household__lanes">${axis}${lanes}${nowLine}</div></article>`;
  }).join('');
  return `<div class="schedule-household__lines" role="group" aria-label="${esc(t('schedule.household.linesLabel'))}">${cards}</div>`;
}

// ---------------------------------------------------------------------------
// Seite und Kopf
// ---------------------------------------------------------------------------

/** Der Knopf der Personenwahl: die Gesichter der Gewaehlten, ihre Zahl im Namen. */
function overviewPeopleButtonHtml() {
  const chosen = overview.selectedIds.map(overviewPerson);
  const label = chosen.length ? t('schedule.overviewPeopleCount', { count: chosen.length }) : t('schedule.overviewPeopleLabel');
  return `<button type="button" class="btn btn--secondary schedule-overview__people" data-action="household-people" aria-haspopup="dialog" aria-label="${esc(label)}" title="${esc(t('schedule.overviewPeopleLabel'))}">${chosen.length ? `<span class="schedule-overview__people-faces">${renderAvatarStack(chosen, { size: 24, maxVisible: 3 })}</span><span class="schedule-overview__people-count" aria-hidden="true"><i data-lucide="users"></i>${chosen.length}</span>` : '<i data-lucide="users" aria-hidden="true"></i>'}</button>`;
}

function layoutSegmentHtml() {
  const item = (value: any, label: string) => `<button type="button" class="segmented__item${currentLayout() === value ? ' is-active' : ''}" data-action="household-layout" data-layout="${value}" aria-pressed="${currentLayout() === value ? 'true' : 'false'}">${esc(label)}</button>`;
  return `<div class="segmented schedule-overview__mode" role="group" aria-label="${esc(t('schedule.household.layout'))}">${item('grid', t('schedule.household.layoutGrid'))}${item('lines', t('schedule.household.layoutLines'))}${item('today', t('schedule.household.layoutToday'))}</div>`;
}

// ---------------------------------------------------------------------------
// Heute: ein Tag, eine Karte je Person - was jetzt laeuft und was danach kommt, ohne zu tippen
// ---------------------------------------------------------------------------

const minutesNow = () => { const now = nowOverride ?? nowFields(); return now.hour * 60 + now.minute; };

/** Der Satz einer Person fuer den Kopf der Karte: leer ("frei"), ein Eintrag (Titel und Zeit) oder mehrere (Zahl und Spanne). */
function todaySummary(rows: any[]) {
  if (!rows.length) return t('schedule.today.freeShort');
  if (rows.length === 1) {
    const { entry, cont } = rows[0];
    const type = entry.shift_type;
    return `${rowTitle(entry, false)} \u00b7 ${cont ? t('schedule.mine.until', { time: clockText(type.end_time, { suffix: false }) }) : entryTimeText(type)}`;
  }
  const span = longSpanText(rows.filter((row: any) => !row.cont).map((row: any) => row.entry));
  return `${t('calendar.monthDayEntries', { count: rows.length })}${span ? ` \u00b7 ${span}` : ''}`;
}

function todayNowLineHtml(rows: any[]) {
  const text = personNowText(rows);
  if (text.kind === 'free') return '';
  const detail = [text.title, text.meta].filter(Boolean).join(' \u00b7 ');
  const lead = text.kind === 'now' || text.kind === 'allday' ? `<span class="today-now__dot" aria-hidden="true"></span><b>${esc(text.lead)}</b>` : `<b>${esc(text.lead)}</b>`;
  return `<span class="today-now today-now--${text.kind}">${lead}${detail ? ` ${esc(detail)}` : ''}${text.trail ? ` <span class="today-muted">${esc(text.trail)}</span>` : ''}${text.then ? ` <span class="today-muted">\u00b7 ${esc(text.then)}</span>` : ''}</span>`;
}

function todayRowHtml(userId: number, dateKey: string, row: any, timetable: boolean) {
  const { entry, cont, state: rowState } = row;
  const type = entry.shift_type;
  const time = cont ? t('schedule.mine.until', { time: clockText(type.end_time, { suffix: false }) }) : hasClockTimes(type) ? clockText(type.start_time, { suffix: false }) : t('calendar.allDayShort');
  const meta = rowMeta(entry, timetable);
  const label = `${rowSpokenName(entry, timetable)}${meta ? `, ${meta}` : ''}, ${cont ? time : entryTimeText(type)}${rowState === 'now' ? `, ${t('schedule.today.badge')}` : ''}`;
  return `<li><button type="button" class="today-row today-row--${rowState}" ${openDayAttrs(userId, dateKey)} aria-label="${esc(label)}">
    <span class="today-row__time">${esc(time)}</span>${shiftUnitHtml(type, { variant: 'tile', values: entry.field_values, plan: entry.source === 'pattern' })}
    <span class="today-row__main"><span class="today-row__title">${esc(rowTitle(entry, timetable))}</span>${meta ? `<span class="today-row__meta">${esc(meta)}</span>` : ''}</span>
    ${rowState === 'now' ? `<span class="today-badge">${esc(t('schedule.today.badge'))}</span>` : ''}</button></li>`;
}

function todayCardHtml({ userId, dateKey, index, nowMinutes, surname }: { userId: number; dateKey: string; index: DayIndex; nowMinutes: number | null; surname: string }) {
  const rows = dayRows(dayEntries(index, dateKey, userId), dayEntries(index, addLocalDays(dateKey, -1), userId), { nowMinutes });
  const { name, short } = nameParts(userId, surname);
  const several = rows.length > 1;
  const timetable = isTimetableDay(rows);
  const list = dayEntries(index, dateKey, userId);
  return `<article class="today-card" data-user="${Number(userId)}"><button type="button" class="today-card__main" ${openDayAttrs(userId, dateKey)} aria-label="${esc(cellLabel(userId, dateKey, describeEntries(list)))}">
    <span class="today-card__head">${personDiscHtml(overviewPerson(userId), { size: 32 })}<span class="today-card__who"><b>${esc(short)}${short !== name ? `<span class="sr-only"> ${esc(name.slice(short.length + 1))}</span>` : ''}</b><span class="today-muted">${esc(todaySummary(rows))}</span></span></span>
    ${nowMinutes !== null ? todayNowLineHtml(rows) : ''}</button>
    ${several ? `<ol class="today-rows">${rows.map((row) => todayRowHtml(userId, dateKey, row, timetable)).join('')}</ol>` : ''}</article>`;
}

/** Der Streifen "Jetzt": ein Chip je Person mit dem, was gerade laeuft ("ab 10:00", "fertig", "frei"); nur an einem heutigen Tag. */
function todayStripHtml({ people, dateKey, index, nowMinutes }: { people: number[]; dateKey: string; index: DayIndex; nowMinutes: number }) {
  const chips = people.map((userId: number) => {
    const text = personNowText(dayRows(dayEntries(index, dateKey, userId), dayEntries(index, addLocalDays(dateKey, -1), userId), { nowMinutes }));
    const word = text.kind === 'now' || text.kind === 'allday' ? text.title : text.kind === 'done' ? t('schedule.today.doneShort') : text.lead;
    const rows = dayRows(dayEntries(index, dateKey, userId), dayEntries(index, addLocalDays(dateKey, -1), userId), { nowMinutes });
    const running = rows.find((row) => row.state === 'now' || row.state === 'allday');
    const spoken = running && isTimetableDay(rows) ? ` (${rowSpokenName(running.entry, true)})` : '';
    return `<span class="today-chip">${personDiscHtml(overviewPerson(userId), { size: 20 })}<span><span class="sr-only">${esc(nameParts(userId, '').name)}: </span>${esc(word)}${spoken ? `<span class="sr-only">${esc(spoken)}</span>` : ''}</span></span>`;
  }).join('');
  return `<div class="today-strip" role="group" aria-label="${esc(t('schedule.today.now'))}"><span class="today-strip__label">${esc(t('schedule.today.now'))}</span>${chips}</div>`;
}

export function todayHtml({ days, people, index, today, loading }: GridContext) {
  const dateKey = days[0];
  if (loading) return `<div class="today" aria-hidden="true">${people.map(() => '<div class="today-card today-card--loading"></div>').join('')}</div>`;
  const nowMinutes = dateKey === today ? minutesNow() : null;
  const surname = sharedSurname(overview.people);
  return `<div class="today">${nowMinutes !== null ? todayStripHtml({ people, dateKey, index, nowMinutes }) : ''}${people.map((userId: number) => todayCardHtml({ userId, dateKey, index, nowMinutes, surname })).join('')}</div>`;
}

function toolbarHtml(days: string[]) {
  const showsToday = days.includes(todayKey());
  const dayMode = currentLayout() === 'today';
  // "Heute": ein Tag, der Kopf blaettert um Tage ("Heute, Mo., 30.11." - sonst nur das Datum).
  const label = dayMode ? (showsToday ? t('schedule.today.heading', { date: dateText(days[0], { weekday: true }) }) : dateText(days[0], { weekday: true })) : dateRangeText(days[0], days[days.length - 1]);
  // DER ZEITRAUM-KOPF DER APP (DESIGN.md, R16): zurueck, Wert, vor - und DAHINTER
  // der Reset (utils/period-stepper.ts); "Heute" steht nur, wenn heute NICHT zu
  // sehen ist. Geblaettert wird um eine Woche, auch bei zwei sichtbaren.
  return `<div class="schedule-overview__stepper" role="group" aria-label="${esc(label)}">${periodStepperHtml({
      prev: { label: t(dayMode ? 'calendar.prevDay' : 'calendar.prevWeek'), keys: periodArrowKeys().prev, attrs: { 'data-action': 'household-step', 'data-direction': 'prev' } },
      value: { className: `schedule-overview__week-label${showsToday ? '' : ' period-stepper__value--away'}`, text: label, live: true },
      next: { label: t(dayMode ? 'calendar.nextDay' : 'calendar.nextWeek'), keys: periodArrowKeys().next, attrs: { 'data-action': 'household-step', 'data-direction': 'next' } },
      reset: { label: t('calendar.today'), current: showsToday, attrs: { 'data-action': 'household-step', 'data-direction': 'today' } },
    })}
    </div>
    <div class="schedule-overview__tools">
      ${layoutSegmentHtml()}
      ${overviewPeopleButtonHtml()}
    </div>`;
}

/** Ohne Plan, Ausnahme und Zusatzschicht zeigt der Haushalt den Leerzustand, der den ersten Plan anlegt. */
function overviewIsStart() {
  return !state.patterns.length && !state.overrides.length && !state.extras.length && !overview.loading && !overview.error && !overview.entries.length;
}

export function renderOverview() {
  // OHNE Schichtart und ohne Plan gibt es nichts zu vergleichen: der Reiter zeigt den Leerzustand, der das Fehlende anlegt.
  if (planningNeedsShiftTypes()) return `<section class="schedule-household schedule-household--start">${emptyPlanningNeedsTypesState()}</section>`;
  if (overviewIsStart()) return `<section class="schedule-household schedule-household--start">${emptyPatternState()}</section>`;
  if (overview.error) {
    return `<section class="schedule-household">${loadErrorHTML({ title: t('common.errorGeneric'), error: overview.error, attrs: { 'data-action': 'retry-household' } })}</section>`;
  }
  if (!overview.selectedIds.length) {
    return `<section class="schedule-household">${emptyStateHTML({ title: t('schedule.overviewEmptyTitle'), description: t('schedule.overviewEmptyDescription') })}</section>`;
  }
  renderedWeeks = visibleWeeks();
  const days = householdDays();
  const entries = overview.loading ? [] : overview.entries;
  const ctx = { days, people: overview.selectedIds, index: indexEntries(entries), entries, today: todayKey(), loading: overview.loading };
  // LADEN ZEIGT DIE ZIELFORM, NICHT EINE LISTE (D4): dieselben Zeilen und Spalten, nur ohne
  // Eintraege - beim Eintreffen der Daten springt nichts. Der Satz bleibt fuer Screenreader.
  const status = overview.loading ? `<span class="sr-only" role="status" aria-live="polite">${esc(t('common.loading'))}</span>` : '';
  const layout = currentLayout();
  const body = layout === 'lines' ? linesHtml(ctx) : layout === 'today' ? todayHtml(ctx) : `${rosterHtml(ctx)}${stackHtml(ctx)}${legendHtml(days, entries)}`;
  return `<section class="schedule-household schedule-household--${layout}"${overview.loading ? ' aria-busy="true"' : ''}>${status}${body}</section>`;
}

/** Der Center-Slot des Kopfs: auf dem Haushalt seine Werkzeuge, sonst leer. */
export function renderOverviewNav() {
  const slot = root?.querySelector<HTMLElement>('.schedule-nav');
  if (!slot) return;
  const shows = activeView === 'household' && !planningNeedsShiftTypes() && !overviewIsStart();
  slot.replaceChildren();
  if (!shows) return;
  slot.insertAdjacentHTML('beforeend', toolbarHtml(householdDays()));
  window.lucide?.createIcons({ el: slot });
  // Das Segment entsteht mit jedem Neuaufbau neu: der Schluessel laesst die
  // neue Kapsel von der Stelle der alten gleiten.
  const mode = slot.querySelector<HTMLElement>('.schedule-overview__mode');
  if (mode) attachSegmentIndicator(mode, { key: 'schedule-household-layout' });
}

function openOverviewPeople() {
  const people = overview.people;
  const items = people.map((u) => ({
    value: String(u.id),
    label: String(u.display_name ?? ''),
    active: overview.selectedIds.some((id) => Number(id) === Number(u.id)),
    swatchColor: u.avatar_color ?? null,
    swatchLabel: initials(u.display_name),
  }));
  const panel = openFilterSheet({
    title: t('schedule.overviewPeopleLabel'),
    // Der Titel nennt die Frage schon; eine zweite Ueberschrift "Personen"
    // darunter wiederholte sie (die Gruppe behaelt ihren Namen im Baum).
    groups: [{ heading: '', html: filterChipsHtml('overview-person', t('schedule.overviewPeopleLabel'), items) }],
    resetLabel: null,
    anchor: () => root?.querySelector<HTMLElement>('[data-action="household-people"]') ?? null,
  });
  panel?.addEventListener('click', (e: UiEvent) => {
    const chip = e.target.closest?.('[data-filter="overview-person"]');
    if (!chip) return;
    const id = Number(chip.dataset.value);
    const chosen = new Set(overview.selectedIds.map(Number));
    if (chosen.has(id)) chosen.delete(id);
    else chosen.add(id);
    // Die Haushaltsreihenfolge, nicht die Klickreihenfolge: die Zeile einer
    // Person steht jeden Tag an derselben Stelle.
    setOverview({ ...overview, selectedIds: people.map((p) => Number(p.id)).filter((pid) => chosen.has(pid)) });
    saveOverviewSelection(overview.selectedIds);
    panel.querySelectorAll<HTMLElement>('[data-filter="overview-person"]').forEach((el) => {
      const on = chosen.has(Number(el.dataset.value));
      el.classList.toggle('filter-chip--active', on);
      el.setAttribute('aria-pressed', String(on));
    });
    renderSchedulePage();
  });
}

/**
 * data-action-Handler des Haushalt-Reiters (Klick-Delegat in der Huelle).
 * Die Huelle (pages/schedule/index.ts) vereint alle Tabellen in action(); jede Aktion
 * hier liest nur (READ_SAFE) - das Tagesblatt prueft sein Schreibrecht selbst.
 */
const actions = {
  'retry-household': async () => {
    await requestActivate('household', {});
  },
  'household-step': async (button: HTMLElement) => {
    const unit = currentLayout() === 'today' ? 1 : 7;
    const days = button.dataset.direction === 'prev' ? -unit : button.dataset.direction === 'next' ? unit : null;
    // Richtung des Schritts; "Heute" kommt von dort, wo heute liegt
    // (Tagesschluessel vergleichen sich als Text).
    const today = todayKey();
    const towards = days ? Math.sign(days) : (today === overview.weekCursor ? 0 : (today < overview.weekCursor ? -1 : 1));
    setOverview({ ...overview, weekCursor: days ? addLocalDays(overview.weekCursor, days) : today });
    if (!days) setOverviewAlignPending(true);
    // Der Stepper entsteht mit dem Neuaufbau neu: wer per Tastatur blaettert,
    // behaelt den Fokus auf demselben Pfeil, statt auf <body> zu fallen. Gefragt
    // wird der FOKUSSIERTE Teil, nicht der ausgeloeste (Pfeiltasten loesen den
    // anderen Pfeil aus, waehrend der Fokus bleibt).
    const focused = document.activeElement?.closest?.<HTMLElement>('[data-action="household-step"]');
    const keepFocus = focused && focused.dataset.direction !== 'today' ? focused.dataset.direction : null;
    await requestActivate('household', { step: towards });
    if (keepFocus) root?.querySelector<HTMLElement>(`[data-action="household-step"][data-direction="${keepFocus}"]`)?.focus();
  },
  'household-people': async () => {
    openOverviewPeople();
  },
  'household-layout': async (button: HTMLElement) => {
    // Das Segment entsteht im Kopf neu: der Fokus geht auf den neuen Knopf.
    const hadFocus = document.activeElement === button;
    const picked = button.dataset.layout ?? '';
    layoutChoice = LAYOUTS.includes(picked) ? picked : 'grid';
    saveLayout(layoutChoice);
    setOverviewAlignPending(true);
    renderSchedulePage();
    if (hadFocus) root?.querySelector<HTMLElement>(`[data-action="household-layout"][data-layout="${layoutChoice}"]`)?.focus();
  },
  // Zelle, Block oder Balken: das Tagesblatt der Person.
  'household-open-day': async (button: HTMLElement) => {
    await openDaySheet({ userId: Number(button.dataset.user), dateKey: button.dataset.date! });
  },
};

const readSafeActions = ['retry-household', 'household-step', 'household-people', 'household-layout', 'household-open-day'];

/**
 * Laden beim Oeffnen des Reiters. `step` setzt nur das Blaettern: dann bleibt
 * der gezeigte Zeitraum stehen, bis die Antwort da ist, und der neue kommt
 * gerichtet herein (swapPeriod) - vorher leerte jeder Schritt die Flaeche in
 * eine Ladekarte. `paint()` zeichnet (mit Blende beim Reiterwechsel).
 */
async function activate({ step = null, paint, bodyEl }: ViewActivation) {
  if (step === null) setOverviewAlignPending(true);
  const requestId = bumpOverviewRequestId();
  const hold = step !== null && !overview.loading && !overview.error;
  if (hold) {
    setOverview({ ...overview, error: false });
  } else {
    setOverview({ ...overview, entries: [], holidays: [], loading: true, error: false });
    paint();
  }
  try { await refreshOverview(); }
  catch (error) {
    if (requestId !== overviewRequestId) return; // eine juengere Anfrage entscheidet, nicht diese veraltete
    // Das Fehlerobjekt selbst, und KEIN Toast (Critique R19): der
    // Fehlerzustand der Flaeche nennt die Ursache und bleibt stehen.
    setOverview({ ...overview, loading: false, error });
  }
  if (requestId === overviewRequestId) {
    if (hold) swapPeriod(bodyEl(), step, renderSchedulePage);
    else renderSchedulePage();
  }
}

/**
 * Neu laden nach einem Schreibvorgang (die Huelle hat die Seitendaten schon
 * geholt): steht der Haushalt offen, kommt seine Woche mit.
 */
async function reload() {
  const requestId = bumpOverviewRequestId();
  try { await refreshOverview(); }
  catch (error) {
    if (requestId === overviewRequestId) setOverview({ ...overview, loading: false, error });
  }
}

let widthObserver: ResizeObserver | null = null;
let observedBody: HTMLElement | null = null;

// Die Mindestbreite eines Balkens (28 px) macht aus einer 45-Minuten-Stunde auf schmaler Spur eine, die den Nachbarn ueberdeckt.
// Messen statt raten: stoesst in einer Spur ein Balken an den naechsten derselben Zeile, gilt dort die wahre Breite (`is-dense`).
function spaceBars(body: HTMLElement) {
  const found = body.querySelectorAll?.<HTMLElement>('.schedule-household__track');
  if (!found?.[Symbol.iterator]) return;
  const tracks = [...found];
  for (const track of tracks) track.classList.remove('is-dense');
  const dense = tracks.filter((track) => {
    const bars = [...track.querySelectorAll<HTMLElement>('.schedule-household__bar')].map((bar) => ({ row: bar.style.insetBlockStart, rect: bar.getBoundingClientRect() }));
    return bars.some((a, i) => bars.some((b, j) => j > i && a.row === b.row && Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left) > 0.5));
  });
  for (const track of dense) track.classList.add('is-dense');
}

// Die Wochenzahl des Rasters folgt der Breite des Inhalts: ueber die Schwelle
// zeichnet der Reiter neu (ohne neuen Abruf, es sind immer 14 Tage geladen).
function watchWidth(body: HTMLElement) {
  if (typeof ResizeObserver === 'undefined' || observedBody === body) return;
  widthObserver?.disconnect();
  observedBody = body;
  widthObserver = new ResizeObserver(() => {
    if (activeView === 'household' && currentLayout() === 'lines') spaceBars(body);
    if (activeView === 'household' && currentLayout() === 'grid' && !forcedWeeks && visibleWeeks() !== renderedWeeks) redraw();
  });
  widthObserver.observe(body);
}

/** Nach dem Zeichnen: Breite beobachten; beim Oeffnen und bei "Heute" steht die Leiste von heute im Bild. */
function afterRender(body: HTMLElement) {
  watchWidth(body);
  if (currentLayout() === 'lines') spaceBars(body);
  if (!overviewAlignPending) return;
  if (!overview.loading) setOverviewAlignPending(false);
  const port = body.querySelector<HTMLElement>('.page-scrollport');
  const card = currentLayout() === 'lines' ? body.querySelector<HTMLElement>('.schedule-household__day.is-today') : null;
  if (!port || !card) return;
  port.scrollTop += card.getBoundingClientRect().top - port.getBoundingClientRect().top - 8;
}

/** Nach jedem Laden der Seitendaten: die waehlbaren Personen und die Auswahl (gespeichert, sonst alle). */
function afterLoad({ householdMembers }: { householdMembers: SchedulePerson[] }) {
  setOverview({
    ...overview,
    people: householdMembers,
    selectedIds: initialOverviewSelection({
      saved: loadSavedOverviewSelection(currentUserId),
      hasSaved: hasSavedOverviewSelection(currentUserId),
      eligibleIds: householdMembers.map((person: SchedulePerson) => person.id),
    }),
  });
}

/** Bei jedem Seitenbesuch: der Wochenanker ist heute, nichts vom letzten Besuch steht mehr da. */
function reset() {
  // Die Startseiten-Kachel oeffnet "Heute" (?view=today): fuer diesen Besuch, ohne die gespeicherte Wahl zu ueberschreiben.
  // Ohne den Parameter gilt wieder die gespeicherte Wahl (oder die Vorgabe der Breite): ein frueherer Besuch ueber die Kachel bleibt nicht haengen.
  let fromTile = false;
  try { fromTile = new URLSearchParams(window.location?.search ?? '').get('view') === 'today'; } catch {}
  layoutChoice = fromTile ? 'today' : storedLayout();
  setOverview({ ...overview, weekCursor: todayKey(), entries: [], holidays: [], error: false });
}

/** Der Reiter-Deskriptor: die Huelle (pages/schedule/index.ts) schlaegt ihn nur nach. */
// Das Datum fuer "+ Eintrag" (siehe `fabDate` im Deskriptor).
function viewedDefaultDate() {
  const shown = householdDays();
  return defaultDateInPeriod(shown[0], shown.at(-1));
}

export const view: ScheduleView = {
  id: 'household',
  render: renderOverview,
  renderNav: renderOverviewNav,
  activate,
  afterLoad,
  reset,
  reload,
  afterRender,
  fabIntent: planFabIntent,
  // "+ Eintrag" nimmt die angesehene Woche (ihren Monat) und die Person, wenn genau eine gewaehlt ist, sonst mich.
  fabUserId: () => (overview.selectedIds.length === 1 ? Number(overview.selectedIds[0]) : null),
  // Das Datum liegt in den sichtbaren Tagen: heute, wenn die (bei zwei Wochen: eine der) Woche(n) heute enthaelt, sonst der erste Tag der ersten
  // Woche (Wochenstart des Haushalts). Der Monat folgt DEM DATUM: eine Woche ueber zwei Monate oeffnet den Monats-Editor im Monat des Datums.
  fabDate: viewedDefaultDate,
  fabMonth: () => viewedDefaultDate().slice(0, 7),
  actions,
  readSafeActions,
  testApi: {
    renderOverview, renderOverviewNav, personHeadHtml, indexEntries, laneBars, freePeopleOn, householdDays, overviewFetchRange,
    initialOverviewSelection, normalizeOverviewSelection, saveOverviewSelection, loadSavedLayout, saveLayout,
    setOverviewForTest: (next: any) => { setOverview({ ...overview, ...next }); },
    setLayoutForTest: (next: any) => { layoutChoice = next; },
    currentLayout, todayHtml,
    setNowForTest: (next: any) => { nowOverride = next; },
    setRedrawForTest: (next: any) => { redraw = next ?? (() => renderSchedulePage()); },
    visibleWeeks, watchWidth,
    setWeeksForTest: (next: any) => { forcedWeeks = next; },
  },
};
