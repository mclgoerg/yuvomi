import { api } from '/api.js';
import { t } from '/i18n.js';
import { clockText, dateRangeText, dateText } from '/utils/date-format.js';
import { esc } from '/utils/html.js';
import { periodStepperHtml, periodArrowKeys, swapPeriod } from '/utils/period-stepper.js';
import { initials } from '/utils/initials.js';
import { shiftTypeLabel } from '/utils/shift-label.js';
import { todayKey, addLocalDays, parseLocalDateKey, weekStartIndex, startOfLocalWeekKey } from '/utils/date.js';
import { openModal } from '/components/modal.js';
import { emptyStateHTML, loadErrorHTML } from '/utils/empty-state.js';
import { attachSegmentIndicator } from '/utils/segment-indicator.js';
import { renderAvatarStack, sharedSurname } from '/components/user-multi-select.js';
import { openFilterSheet, filterChipsHtml } from '/utils/filter-sheet.js';
import { hourOffset, scrollGridToNow, timeGridDayHeadHtml, timeGridHoursHtml, timeGridHourLinesHtml, timeGridNowLineHtml } from '/utils/time-grid.js';
import { nowFields } from '/utils/timezone.js';
import { activeView, requestActivate, saveOverviewViewMode, setOverviewAlignPending, clockLabel, emptyPatternState, emptyPlanningNeedsTypesState, overview, overviewRequestId, planningNeedsShiftTypes, renderSchedulePage, root, setOverview, state, userName, overviewAlignPending, planFabIntent, bumpOverviewRequestId, currentUserId } from '/pages/schedule/shared.js';
import { wireScrollFade } from '/utils/ux.js';

// "Uebersicht"-Tab: mehrere Haushaltsmitglieder nebeneinander vergleichen
// (#1018 - Stundenplaene mehrerer Kinder). people kommt vorgefiltert vom
// Server (GET /schedule/household-members, householdMemberSql()); selectedIds
// ist rein clientseitig und loest nie einen Fetch aus - nur der Wochenwechsel
// tut das (siehe refreshOverview()).
const OVERVIEW_SELECTION_KEY = 'yuvomi:schedule:overview:people';

/**
 * Reine Filterfunktion: eine gespeicherte Auswahl gegen die Liste der heute
 * tatsaechlich waehlbaren Personen pruefen. Eine veraltete Id (Haushaltshilfe
 * geworden, entfernter Gast, geloeschtes Konto) faellt still heraus statt
 * einen Fehler zu werfen - dieselbe Toleranz wie calendar.js'
 * normalizeCalendarView() gegenueber einem unbekannten gespeicherten Wert.
 */
export function normalizeOverviewSelection(rawIds, eligibleIds) {
  if (!Array.isArray(rawIds)) return [];
  // IN DER REIHENFOLGE DER WAEHLBAREN, NICHT DER GESPEICHERTEN (#1644). Die
  // Spuren stehen in der Haushaltsreihenfolge, in der `eligibleIds` vom Server
  // kommt. Die gespeicherte Folge war die des Auswahlfelds beim letzten
  // Antippen - nach einem Umordnen der Familie haette sie die alte Ordnung
  // gehalten, bis jemand ein Haekchen anfasst.
  const chosen = new Set(rawIds);
  return [...eligibleIds].filter((id) => chosen.has(id));
}

export function loadSavedOverviewSelection() {
  try {
    const raw = localStorage.getItem(OVERVIEW_SELECTION_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.map(Number) : [];
  } catch { return []; }
}

/* Hat die Person je selbst gewaehlt? Eine gespeicherte LEERE Auswahl ist eine
 * Wahl ("Auswahl leeren") und bleibt leer; nur wer nie gewaehlt hat, bekommt
 * die Vorgabe aus initialOverviewSelection(). */
export function hasSavedOverviewSelection() {
  try { return localStorage.getItem(OVERVIEW_SELECTION_KEY) !== null; } catch { return false; }
}

/**
 * Die Auswahl, mit der der Vergleich aufgeht (Entscheidung R17, E1): die
 * gespeicherte, und ohne eine solche DIE EIGENE PERSON - der Startreiter zeigt
 * sofort einen Plan statt der Aufforderung, erst jemanden zu waehlen. Wer
 * selbst nicht waehlbar ist (kein Haushaltsmitglied in der Liste), startet
 * leer wie bisher. Rein: Eingaben als Parameter, damit ein Test sie belegt.
 */
export function initialOverviewSelection({ saved, hasSaved, eligibleIds, ownId }) {
  if (hasSaved) return normalizeOverviewSelection(saved, eligibleIds);
  return normalizeOverviewSelection(ownId == null ? [] : [Number(ownId)], eligibleIds.map(Number));
}

function saveOverviewSelection(ids) {
  try { localStorage.setItem(OVERVIEW_SELECTION_KEY, JSON.stringify(ids)); } catch {}
}

/**
 * Einen Tag vor dem ersten sichtbaren Tag mitholen: eine Nachtschicht auf dem
 * letzten Tag der VORIGEN Woche wird sonst nie geladen, und ihre Fortsetzung
 * auf dem ersten sichtbaren Tag der neuen Woche faellt ersatzlos weg statt zu
 * erscheinen (Review-Fund 2026-09-05, #1022). buildOverviewLanes() rendert
 * diesen zusaetzlichen Tag nie selbst als Spalte - er dient nur als Quelle
 * fuer eine Fortsetzung, die auf einen Tag aus `weekDays` faellt. Die
 * Feiertage brauchen das nicht, sie kennen keine Fortsetzung ueber Mitternacht.
 */
export function overviewFetchRange(weekCursor, weekStartPref) {
  const weekStart = weekStartIndex(weekStartPref);
  const from = startOfLocalWeekKey(weekCursor, weekStart);
  return { entriesFrom: addLocalDays(from, -1), from, to: addLocalDays(from, 6) };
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

// Note plus jedes ueberlagerungssichtbare Feld mit einem Wert, gemeinsam eine
// Zeile - dieselbe Form nutzen die Uebersicht-Bloecke hier UND calendar.js'
// scheduleEntryTitle()-Tooltip, damit "was ergaenzt den Namen" an genau einer
// Stelle definiert ist statt zweimal (leicht) verschieden nachgebaut zu werden.
// Bewusst NUR die Felder, deren show_in_overlay gesetzt ist - ein Feld ohne
// diesen Haken ist im Editor pflegbar, aber hier absichtlich unsichtbar.
export function overlayMeta(entry) {
  const overlayFields = (entry.shift_type?.fields ?? []).filter((field) => field.show_in_overlay && entry.field_values?.[field.id]);
  return [entry.note, ...overlayFields.map((field) => `${field.name}: ${entry.field_values[field.id]}`)].filter(Boolean).join(' · ');
}

// S-17: Eintraege selbst tragen keine einzelne durchgehende Id - welche Spalte
// zaehlt (pattern_day_id/override_id/extra_id), haengt von `source` ab (siehe
// server/services/schedule.js#scheduleData). Diese zusammengesetzte Kennung
// aus Datum+Person+Herkunft+Herkunfts-Id reicht, um einen Klick auf eine
// gerenderte Zeile/einen Block (Heute-Karte, Uebersicht-Bloecke) wieder auf
// genau dieses Objekt zurueckzufuehren, ohne den Eintrag selbst als
// Data-Attribut zu serialisieren.
export function scheduleEntryMatchKey(entry) {
  const sourceId = entry.source === 'pattern' ? (entry.pattern_day_id ?? `p${entry.pattern_id}`)
    : entry.source === 'override' ? entry.override_id : entry.extra_id;
  return [entry.date_key, entry.user_id, entry.source, sourceId].join(':');
}

// Sucht in BEIDEN moeglichen Quellen (Heute-Karte und Uebersicht-Tab laden
// unabhaengig voneinander) - der Schluessel ist global eindeutig (Datum +
// Person + Herkunft + Herkunfts-Id), welche Liste ihn traegt, ist fuer die
// Suche selbst gleichgueltig.
function findScheduleEntry(key) {
  return [...state.entries, ...overview.entries].find((entry) => scheduleEntryMatchKey(entry) === key);
}

function scheduleEntryOriginLabel(entry) {
  if (entry.source === 'pattern') {
    const pattern = state.patterns.find((item) => Number(item.id) === Number(entry.pattern_id));
    return pattern ? `${t('schedule.pattern')} · ${pattern.name}` : t('schedule.pattern');
  }
  if (entry.source === 'override') return t('schedule.override');
  return t('schedule.extraBadgeLabel');
}

/**
 * S-17: read-only Detailinhalt fuer EIN aufgeloestes Vorkommen - kein neues
 * Popover-System (DESIGN.md untersagt eine weitere Kontextmenue-/Popover-
 * Implementierung), dasselbe kleine Modal wie ueberall sonst im Modul.
 * Feldwerte OHNE die show_in_overlay-Einschraenkung von overlayMeta(): die
 * Detailansicht ist ein bewusster Klick, keine beilaeufige Kachel, jedes
 * gepflegte Feld darf hier stehen.
 */
function renderScheduleEntryDetailContent(entry) {
  const type = entry.shift_type;
  const swatchColor = type ? type.color : 'var(--color-border)';
  const icon = type?.icon ? '<i data-lucide="' + esc(type.icon) + '" class="schedule-type-icon" aria-hidden="true"></i>' : '';
  const label = type ? esc(shiftTypeLabel(type)) : esc(t('schedule.freeDay'));
  const time = type ? esc(clockLabel(type)) : '';
  const fieldRows = (type?.fields ?? [])
    .filter((field) => entry.field_values?.[field.id])
    .map((field) => '<div class="schedule-entry-detail__row"><dt>' + esc(field.name) + '</dt><dd>' + esc(entry.field_values[field.id]) + '</dd></div>')
    .join('');
  return '<div class="schedule-entry-detail">'
    + '<div class="schedule-entry-detail__head"><span class="schedule-swatch" style="--schedule-color:' + esc(swatchColor) + '"></span>' + icon + '<span class="u-card-title u-compact">' + label + '</span>' + (time ? '<small>' + time + '</small>' : '') + '</div>'
    + '<dl class="schedule-entry-detail__rows">'
    + '<div class="schedule-entry-detail__row"><dt>' + esc(t('schedule.owner')) + '</dt><dd>' + esc(userName(entry.user_id)) + '</dd></div>'
    + (entry.note ? '<div class="schedule-entry-detail__row"><dt>' + esc(t('schedule.note')) + '</dt><dd>' + esc(entry.note) + '</dd></div>' : '')
    + fieldRows
    + '<div class="schedule-entry-detail__row"><dt>' + esc(t('schedule.origin')) + '</dt><dd>' + esc(scheduleEntryOriginLabel(entry)) + '</dd></div>'
    + '</dl></div>';
}

function openScheduleEntryDetailModal(entry) {
  // dirtyGuard:false - reine Leseansicht ohne Formularfelder, es gibt nichts
  // zu verwerfen.
  openModal({ title: t('schedule.entryDetailTitle'), size: 'sm', content: renderScheduleEntryDetailContent(entry), dirtyGuard: false });
}

// Uebersicht-Tab: mehrere Personen nebeneinander vergleichen.
//
// Feste Spur je Person, nie nach Aktivitaet umsortiert. Die Reihenfolge kommt
// in der Haushaltsreihenfolge (#1644; seit R22 ordnet openOverviewPeople() die
// Wahl danach, vorher die DOM-Reihenfolge des Multi-Select-Widgets) - NICHT aus der Klickreihenfolge,
// wie ein frueherer Stand dieses Kommentars behauptete (Review-Fund
// 2026-09-05, #1022). Das ist das richtige Verhalten, nur die Beschreibung
// war falsch: die Haushaltsreihenfolge bleibt stabil ueber jede Auswahlaenderung hinweg,
// eine Klickreihenfolge wuerde sich bei jedem Abwaehlen/Neuwaehlen verschieben.
// Der ganze Sinn der Ansicht ist, dass "Kind 2s Spalte" jeden Tag an
// derselben Stelle steht, damit das Auge sie ueber eine Woche verfolgen kann;
// eine Person mit vielen Eintraegen darf ihr nicht mehr Platz oder eine
// andere Position erkaufen (anders als layoutOverlaps() in calendar.js, das
// bewusst dynamisch ist - dort geht es um sich ueberschneidende Termine EINER
// Spalte, nicht um Personen-Identitaet). Jede Spur wird gerendert, auch mit
// leerem entries-Array - eine ausgelassene Spur wuerde jede spaetere Spur an
// diesem Tag verschieben und genau das Scan-Muster zerstoeren, fuer das die
// Ansicht existiert.
export function isOvernightEntry(entry) {
  const type = entry.shift_type;
  return !!(type?.start_time && type?.end_time && type.end_time <= type.start_time);
}

export function buildOverviewLanes(days, selectedUserIds, entries) {
  const byDayAndUser = new Map();
  for (const entry of entries) {
    const key = `${entry.date_key}:${entry.user_id}`;
    if (!byDayAndUser.has(key)) byDayAndUser.set(key, []);
    byDayAndUser.get(key).push(entry);
  }
  // Eine Nachtschicht (Ende <= Beginn, ueber Mitternacht) bekommt eine ZWEITE
  // Zeile auf dem FOLGETag - 00:00 bis zum echten Ende - sonst verschwindet
  // ihre zweite Haelfte komplett, sobald der Starttag vorbei ist (nur die
  // ersten paar Stunden bis Mitternacht waren je sichtbar). Aus den
  // ORIGINALEN Eintraegen erzeugt, nie aus bereits eingefuegten
  // Fortsetzungen - sonst kaeme jeden Tag eine weitere hinzu.
  for (const entry of entries) {
    if (!isOvernightEntry(entry)) continue;
    const nextKey = `${addLocalDays(entry.date_key, 1)}:${entry.user_id}`;
    // Ein "frei"-Eintrag (kein Schichttyp) fuer den Folgetag ist irrefuehrend,
    // sobald eine Fortsetzung von gestern noch bis in den Morgen reicht - die
    // Person ist erst ab Schichtende wirklich frei, nicht den ganzen Tag, und
    // der unbezeitete "Frei"-Block wuerde sonst optisch mit der Fortsetzung
    // an derselben Stelle (oben in der Spur) kollidieren.
    const withoutFreeMarker = (byDayAndUser.get(nextKey) ?? []).filter((item) => item.shift_type);
    byDayAndUser.set(nextKey, [...withoutFreeMarker, { ...entry, __continuation: true }]);
  }
  // Chronologisch innerhalb der Spur - eine Fortsetzung zaehlt als 00:00 (sie
  // IST der Tagesanfang), dann untimed (frei), dann nach Beginn. Wichtig,
  // weil GET /entries keine Sortiergarantie ueber mehrere Bloecke desselben
  // Tages gibt (Migration 188, mehrere Bloecke je Zyklustag).
  const startMinutes = (entry) => {
    if (entry.__continuation) return -1;
    const start = entry.shift_type?.start_time;
    if (!start) return -1;
    const [h, m] = start.split(':').map(Number);
    return h * 60 + m;
  };
  for (const list of byDayAndUser.values()) list.sort((a, b) => startMinutes(a) - startMinutes(b));
  return days.map((dateKey) => ({
    dateKey,
    lanes: selectedUserIds.map((userId, laneIndex) => ({
      userId,
      laneIndex,
      entries: byDayAndUser.get(`${dateKey}:${userId}`) ?? [],
    })),
  }));
}

function overviewVisibleDays() {
  if (overview.viewMode === 'day') return [overview.weekCursor];
  const weekStart = weekStartIndex(state.weekStartPref);
  const from = startOfLocalWeekKey(overview.weekCursor, weekStart);
  return Array.from({ length: 7 }, (_, i) => addLocalDays(from, i));
}

/** Haushaltsweite Ferien-/Feiertagsbanner ueber dem Wochenraster - kein user_id, also keine eigene Spur. */
function overviewHolidaysOnDay(dateKey) {
  return overview.holidays.filter((holiday) => holiday.start_date <= dateKey && holiday.end_date >= dateKey);
}

// DIE UEBERSICHT STEHT AUF DEM RASTER DES KALENDERS (Critique R22, a3 P2
// "zwei Wochenraster", D6). Bis R22 baute sie ein eigenes: Kopf "Mo 19.10."
// linksbuendig, eine verdichtete Stundenskala nur aus den belegten Stunden,
// keine Jetzt-Linie, und die Woche begann um 00:00 - wer aus dem Kalender kam,
// las dieselbe Woche in einer zweiten Grammatik. Jetzt kommen Tageskopf
// („MO 19", Heute-Kreis), Stundenachse (24 Stunden, `--cal-hour-height`),
// Stundenlinien und Jetzt-Linie aus dem geteilten Zeitraster
// (utils/time-grid.js, styles/time-grid.css), und das Raster steht beim Oeffnen
// auf der laufenden Stunde (scrollGridToNow, derselbe Weg wie die Woche des
// Kalenders). Die verdichtete Skala ist entfallen: auf der vollen Achse
// ist eine 45-Minuten-Stunde 42px hoch, lesbar wie vorher, und die leeren
// Stunden scrollen, statt zu verschwinden.
//
// DIE WERKZEUGE STEHEN IM KOPF: Zeitraum, Woche/Tag und die Personen.
// Die Personen waren eine Chipreihe ueber der Woche (mobil eine eigene
// Zeile); jetzt ist es ein Knopf mit den Gesichtern der Gewaehlten, der das
// Personenblatt des Kalenders oeffnet (utils/filter-sheet.js) - dieselbe
// Chip-Grammatik, derselbe Ort (Popover am Desktop, Blatt am Telefon).
//
// DIE BAUART DER KALENDER-WOCHE (R24 S7b, Entscheidung S7-F1; nimmt R22 D6
// "die Seite scrollt" fuer den Schichtplan zurueck). R22 hatte die Woche aus
// einem 70vh hohen Kasten geholt, weil der Kopf darueber nie andockte; dafuer
// scrollte die Seite, und Werkzeugzeile samt Tageskoepfen klebten unter einem
// Kopf, der mit negativem `top` andockte - die Ausrichtung auf jetzt dockte
// ihn beim Laden schon an (R24 G1-Schichtplan-P2-1). Jetzt ist die Seite
// gedeckelt wie Kalender und Budget: die Werkzeuge stehen im Kopf, das Raster
// rollt in einem eigenen Port (`#schedule-week-scroll`, wie `#week-scroll`),
// und der Kopf klappt beim Scrollen per Klasse ein - das Andock-Problem von
// D6 loest die einklappende Kopfzeile. Waagerecht (viele Personen, schmale
// Tage) rollt derselbe Port; die Kopfzeile folgt ihm (wireOverviewScroll()).
const OVERVIEW_DAY_KEYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function overviewPerson(userId) {
  const person = overview.people.find((p) => Number(p.id) === Number(userId));
  const name = person?.display_name ?? userName(userId) ?? '';
  return { id: userId, display_name: name, color: person?.avatar_color ?? null, avatar_data: person?.avatar_data ?? null };
}

// Der Kopf einer Spur: Scheibe und Vorname. Den geteilten Nachnamen traegt er
// nicht (sharedSurname, dieselbe Regel wie die Personen-Chips): sieben Tage
// mal "Alex Johnson · Linda Johnson" waren vierzehnmal "Johnson". Der volle
// Name bleibt der zugaengliche Name.
export function overviewLaneHeader(userId, surname = sharedSurname(overview.people)) {
  const person = overview.people.find((p) => Number(p.id) === Number(userId));
  const name = String(person?.display_name ?? userName(userId) ?? '').trim();
  const short = surname && name.endsWith(` ${surname}`) ? name.slice(0, -(surname.length + 1)) : name;
  const inner = person?.avatar_data ? `<img src="${esc(person.avatar_data)}" alt="" loading="lazy">` : esc(initials(name));
  return `<div class="schedule-overview__lane-head" title="${esc(name)}"><span class="schedule-overview__lane-avatar" aria-hidden="true" style="background-color:${esc(person?.avatar_color ?? 'var(--color-border)')}">${inner}</span><span class="schedule-overview__lane-name">${esc(short)}${short !== name ? `<span class="sr-only"> ${esc(surname)}</span>` : ''}</span></div>`;
}

function overviewMinutes(time) {
  const [h, m] = String(time).split(':').map(Number);
  return h * 60 + m;
}

export function overviewEntryBlock(entry) {
  const type = entry.shift_type;
  const overlay = overlayMeta(entry);
  const label = type ? shiftTypeLabel(type) : t('schedule.freeDay');
  // S-17: read-only Detailansicht bei Klick/Enter/Space - dieselbe Aktion wie
  // der Kalender-Ueberlagerung, derselbe zusammengesetzte Schluessel
  // (scheduleEntryMatchKey()) findet den Eintrag wieder unabhaengig davon, ob
  // dieser Block eine Fortsetzungszeile (`__continuation`) ist oder nicht.
  const detailAttrs = ` role="button" tabindex="0" data-action="view-schedule-entry" data-schedule-key="${esc(scheduleEntryMatchKey(entry))}" aria-label="${esc(scheduleOverviewEntryTitle(entry))}"`;
  if (!type?.start_time || !type?.end_time) {
    return `<div class="schedule-overview__block schedule-overview__block--allday"${type ? ` style="--schedule-color:${esc(type.color)}"` : ''} title="${esc(scheduleOverviewEntryTitle(entry))}"${detailAttrs}><span class="schedule-overview__block-title">${esc(overlay ? `${label} · ${overlay}` : label)}</span></div>`;
  }
  // Eine Fortsetzungszeile (siehe buildOverviewLanes()) IST der Tagesanfang -
  // sie beginnt bei 00:00, nicht beim echten (gestrigen) Beginn der Schicht.
  // Die ORIGINALZeile auf dem Starttag endet an Mitternacht.
  const startMin = entry.__continuation ? 0 : overviewMinutes(type.start_time);
  const endRaw = overviewMinutes(type.end_time);
  const endMin = entry.__continuation ? endRaw : (endRaw <= startMin ? 24 * 60 : endRaw);
  const duration = Math.max(endMin - startMin, 30);
  // S-30 (UX-Audit): eine Fortsetzungszeile sitzt auf dem FOLGETAG bei 00:00 -
  // die volle Spanne ("22:00-06:00 +1") daneben liest sich, als begaenne die
  // Schicht heute erneut um 22 Uhr. Ein eigener, kuerzerer Text nennt nur das
  // Ende und benennt die Fortsetzung, statt die Herkunftszeile zu wiederholen.
  const timeLine = entry.__continuation
    ? t('schedule.continuesUntil', { time: clockText(type.end_time, { suffix: false }) })
    : overlay ? `${clockLabel(type)} · ${overlay}` : clockLabel(type);
  return `<div class="schedule-overview__block"${entry.__continuation ? '' : ` data-start="${startMin}"`} style="top:${hourOffset(startMin)};height:calc(${hourOffset(duration)} - 2px);--schedule-color:${esc(type.color)}" title="${esc(scheduleOverviewEntryTitle(entry))}"${detailAttrs}><span class="schedule-overview__block-title">${esc(label)}</span><small class="schedule-overview__block-time">${esc(timeLine)}</small></div>`;
}

function scheduleOverviewEntryTitle(entry) {
  const type = entry.shift_type;
  const base = type ? shiftTypeLabel(type) : t('schedule.freeDay');
  const overlay = overlayMeta(entry);
  const who = userName(entry.user_id);
  return [base, who, overlay].filter(Boolean).join(' · ');
}

function overviewIsTimed(entry) {
  return Boolean(entry.shift_type?.start_time && entry.shift_type?.end_time);
}

/** Der Knopf der Personenwahl: die Gesichter der Gewaehlten, ihre Zahl im Namen. */
function overviewPeopleButtonHtml() {
  const chosen = overview.selectedIds.map(overviewPerson);
  const label = chosen.length ? t('schedule.overviewPeopleCount', { count: chosen.length }) : t('schedule.overviewPeopleLabel');
  return `<button type="button" class="btn btn--secondary schedule-overview__people" data-action="overview-people" aria-haspopup="dialog" aria-label="${esc(label)}" title="${esc(t('schedule.overviewPeopleLabel'))}">${chosen.length ? renderAvatarStack(chosen, { size: 24, maxVisible: 3 }) : '<i data-lucide="users" aria-hidden="true"></i>'}</button>`;
}

function overviewToolbarHtml(weekDays) {
  const showsToday = weekDays.includes(todayKey());
  const weekLabel = overview.viewMode === 'day'
    ? dateText(weekDays[0])
    : dateRangeText(weekDays[0], weekDays[weekDays.length - 1]);
  const viewToggle = `<div class="segmented schedule-overview__mode" role="group" aria-label="${esc(t('calendar.viewWeek'))}/${esc(t('calendar.viewDay'))}">
    <button type="button" class="segmented__item${overview.viewMode === 'week' ? ' is-active' : ''}" data-action="overview-view-mode" data-mode="week" aria-pressed="${overview.viewMode === 'week' ? 'true' : 'false'}">${esc(t('calendar.viewWeek'))}</button>
    <button type="button" class="segmented__item${overview.viewMode === 'day' ? ' is-active' : ''}" data-action="overview-view-mode" data-mode="day" aria-pressed="${overview.viewMode === 'day' ? 'true' : 'false'}">${esc(t('calendar.viewDay'))}</button>
  </div>`;
  // DER ZEITRAUM-KOPF DER APP (DESIGN.md, R16): zurueck, Wert, vor - und
  // DAHINTER der Reset, wie Kalender, Wochenplan, Budget und die Berichte der
  // Haushaltshilfe. Markup und Reset-Regel aus dem EINEN Baustein
  // (utils/period-stepper.js); "Heute" steht nur, wenn der heutige Tag NICHT
  // zu sehen ist. Die Reihenfolge steht im MARKUP (= Tab-Folge).
  // Drei Kinder des Center-Slots im Kopf (renderPage): Zeitraum, Woche/Tag,
  // Personen. Bis R24 S7b eine klebende Inhaltszeile (`.schedule-overview__dock`).
  return `<div class="schedule-overview__stepper" role="group" aria-label="${esc(weekLabel)}">${periodStepperHtml({
      prev: { label: t(overview.viewMode === 'day' ? 'calendar.prevDay' : 'calendar.prevWeek'), keys: periodArrowKeys().prev, attrs: { 'data-action': 'overview-week', 'data-direction': 'prev' } },
      value: { className: `schedule-overview__week-label${showsToday ? '' : ' period-stepper__value--away'}`, text: weekLabel, live: true },
      next: { label: t(overview.viewMode === 'day' ? 'calendar.nextDay' : 'calendar.nextWeek'), keys: periodArrowKeys().next, attrs: { 'data-action': 'overview-week', 'data-direction': 'next' } },
      reset: { label: t('calendar.today'), current: showsToday, attrs: { 'data-action': 'overview-week', 'data-direction': 'today' } },
    })}
    </div>
    ${viewToggle}
    ${overviewPeopleButtonHtml()}`;
}

export function renderOverview() {
  // DER STARTREITER FUEHRT ZUR ERSTEN HANDLUNG (Entscheidung R17, E1). Ohne
  // Schichtart und ohne Plan gibt es nichts zu vergleichen - Personenwahl,
  // Wochenstepper und ein leeres Raster waeren Verwaltung vor dem Inhalt. Der
  // Reiter zeigt stattdessen den Leerzustand, der das Fehlende anlegt:
  // derselbe wie auf "Schichtarten" (Vorlagen + "Schichtart hinzufuegen") bzw.
  // wie auf "Planung" ("Schichtplan hinzufuegen"). Nach dem Speichern steht
  // man weiter hier (reloadAfterWrite()) und sieht den naechsten Schritt.
  // Der Vergleich ist eine Leseansicht ohne FAB: ohne Schichtart fuehrt EIN
  // Weg dorthin, wo sie entsteht - derselbe Leerzustand wie in der Planung.
  if (planningNeedsShiftTypes()) return `<section class="schedule-overview schedule-overview--start">${emptyPlanningNeedsTypesState()}</section>`;
  if (overviewIsStart()) {
    return `<section class="schedule-overview schedule-overview--start">${emptyPatternState()}</section>`;
  }
  const weekDays = overviewVisibleDays();
  if (overview.error) {
    return `<section class="schedule-overview">${loadErrorHTML({ title: t('common.errorGeneric'), error: overview.error, attrs: { 'data-action': 'retry-overview' } })}</section>`;
  }
  if (!overview.selectedIds.length) {
    return `<section class="schedule-overview">${emptyStateHTML({ title: t('schedule.overviewEmptyTitle'), description: t('schedule.overviewEmptyDescription') })}</section>`;
  }

  // LADEN ZEIGT DAS RASTER, NICHT EINE LISTE (D4): Kopf, Achse und Spuren
  // stehen in ihrer Zielform, nur ohne Bloecke - beim Eintreffen der Daten
  // springt nichts. Der Satz bleibt fuer Screenreader (`role="status"`).
  const lanesByDay = buildOverviewLanes(weekDays, overview.selectedIds, overview.loading ? [] : overview.entries);
  const laneCount = overview.selectedIds.length;
  const today = todayKey();
  const cols = `--schedule-days:${weekDays.length};--schedule-lanes:${laneCount}`;
  const showLaneHeads = laneCount > 1;
  const surname = sharedSurname(overview.people);
  const now = nowFields();

  const heads = lanesByDay.map(({ dateKey, lanes }) => {
    const date = parseLocalDateKey(dateKey);
    const holidays = overviewHolidaysOnDay(dateKey)
      .map((h) => `<div class="schedule-overview__holiday" style="--holi-color:${esc(h.color)}" title="${esc(h.name)}"><span>${esc(h.name)}</span></div>`).join('');
    // Der Tageskopf fuehrt in den Tag, wie im Kalender - nur in der Woche.
    const attrs = overview.viewMode === 'week'
      ? { role: 'button', tabindex: '0', 'data-action': 'overview-open-day', 'data-date': dateKey, 'aria-label': t('calendar.monthOpenDay', { date: dateText(dateKey) }) }
      : { 'data-date': dateKey };
    const laneCells = lanes.map((lane) => `<div class="schedule-overview__lane-cell" data-user="${lane.userId}">${showLaneHeads ? overviewLaneHeader(lane.userId, surname) : ''}${lane.entries.filter((entry) => !overviewIsTimed(entry)).map(overviewEntryBlock).join('')}</div>`).join('');
    return `<div class="schedule-overview__day-head">${timeGridDayHeadHtml({
      dayName: t(`calendar.dayShort${OVERVIEW_DAY_KEYS[date.getDay()]}`),
      dayNum: date.getDate(),
      isToday: dateKey === today,
      attrs,
    })}${holidays ? `<div class="schedule-overview__holidays">${holidays}</div>` : ''}<div class="schedule-overview__lane-cells">${laneCells}</div></div>`;
  }).join('');

  const days = lanesByDay.map(({ dateKey, lanes }) => `<div class="schedule-overview__day" data-date="${dateKey}">${timeGridHourLinesHtml()}
      <div class="schedule-overview__lanes">${lanes.map((lane) => `<div class="schedule-overview__lane" data-user="${lane.userId}">${lane.entries.filter(overviewIsTimed).map(overviewEntryBlock).join('')}</div>`).join('')}</div>
      ${dateKey === today ? timeGridNowLineHtml(now.hour * 60 + now.minute) : ''}
    </div>`).join('');

  const status = overview.loading ? `<span class="sr-only" role="status" aria-live="polite">${esc(t('common.loading'))}</span>` : '';
  // DIE BAUART DER KALENDER-WOCHE (R24 S7b, S7-F1): Tageskoepfe ueber einem
  // eigenen Port (`#schedule-week-scroll`, wie `#week-scroll`), der durch die
  // Stunden rollt - der Kopf des Moduls steht darueber und klappt per Klasse
  // ein. Waagerecht rollt derselbe Port, die Kopfzeile folgt ihm
  // (wireOverviewScroll()).
  return `<section class="schedule-overview schedule-overview--grid" style="${cols}"${overview.loading ? ' aria-busy="true"' : ''}>${status}
    <div class="schedule-overview__head"><div class="schedule-overview__head-row"><div class="schedule-overview__corner" aria-hidden="true"></div>${heads}</div></div>
    <div class="schedule-overview__scroll page-scrollport" data-scroll-port="schedule-overview" id="schedule-week-scroll"><div class="schedule-overview__grid">
      <div class="week-view__times schedule-overview__times" aria-hidden="true">${timeGridHoursHtml()}</div>
      ${days}
    </div></div>
  </section>`;
}

/** Ohne Plan, Ausnahme und Zusatzschicht ist die Uebersicht ihr Startzustand (R17/E1). */
function overviewIsStart() {
  return !state.patterns.length && !state.overrides.length && !state.extras.length && !overview.loading && !overview.error && !overview.entries.length;
}

/** Der Center-Slot des Kopfs: auf der Uebersicht ihre Werkzeuge, sonst leer. */
export function renderOverviewNav() {
  const slot = root?.querySelector('.schedule-nav');
  if (!slot) return;
  const shows = activeView === 'household' && !planningNeedsShiftTypes() && !overviewIsStart();
  slot.replaceChildren();
  if (!shows) return;
  slot.insertAdjacentHTML('beforeend', overviewToolbarHtml(overviewVisibleDays()));
  window.lucide?.createIcons({ el: slot });
  // Woche/Tag entsteht mit jedem Neuaufbau neu: der Schluessel laesst die
  // neue Kapsel von der Stelle der alten gleiten.
  const mode = slot.querySelector('.schedule-overview__mode');
  if (mode) attachSegmentIndicator(mode, { key: 'schedule-overview-mode' });
}

/**
 * Kopfzeile und Raster rollen waagerecht gemeinsam, gleich wo der Finger liegt.
 * Die Tageskoepfe stehen ueber dem Port (wie im Kalender), der Port rollt in
 * beiden Achsen; die Kopfzeile folgt ihm ohne eigene Leiste.
 */
export function wireOverviewScroll(body) {
  const grid = body.querySelector('.schedule-overview__scroll');
  const head = body.querySelector('.schedule-overview__head');
  if (!grid || !head) return;
  let leader = null;
  const follow = (from, to) => () => {
    if (leader && leader !== from) return;
    leader = from;
    to.scrollLeft = from.scrollLeft;
    requestAnimationFrame(() => { leader = null; });
  };
  grid.addEventListener('scroll', follow(grid, head), { passive: true });
  head.addEventListener('scroll', follow(head, grid), { passive: true });
}

/**
 * Den Port auf die laufende Stunde stellen - DERSELBE Weg wie die Woche des
 * Kalenders (utils/time-grid.js, scrollGridToNow): morgens ab 07:00 oder ab
 * der ersten Schicht, sonst so, dass die laufende Stunde ganz im Bild steht;
 * die Tab-Leiste unten zaehlt nicht als sichtbar. Gemessen am Raster, nicht
 * aus einer zweiten Stundenzahl.
 *
 * Bis R24 S7b scrollte hier die SEITE (R22 D6): die Klebekante war die
 * Unterkante des angedockten Kopfs plus Werkzeugzeile, der Kopf musste beim
 * Ausrichten gehalten werden, damit er nicht sofort andockte, und der Titel
 * einer laufenden Schicht wurde per Rechnung unter die Kante gerueckt. Im
 * eigenen Port steht der Kopf darueber, und das alles entfaellt.
 */
export function alignOverviewToNow() {
  const section = root?.querySelector('.schedule-overview');
  const port = section?.querySelector('.schedule-overview__scroll');
  const grid = port?.querySelector('.schedule-overview__grid');
  const axis = grid?.querySelector('.schedule-overview__times');
  if (!port || !grid || !axis) return;
  // Ein Fortsetzungsblock (Nachtschicht von gestern) beginnt um 00:00 und
  // zaehlt nicht als Morgen - dieselbe Regel wie im Kalender.
  scrollGridToNow(port, grid, { hour: nowFields().hour, blocks: '.schedule-overview__lane > .schedule-overview__block' });
  // Und waagerecht auf heute (R22-Sichtpruefung): mobil passen keine sieben
  // Tage ins Bild, die Woche stand auf Montag und heute lag rechts ausserhalb.
  // Heute steht gleich hinter der klebenden Stundenachse; die Kopfzeile wird
  // hier gleich mitgesetzt (wireOverviewScroll).
  const head = section.querySelector('.schedule-overview__head');
  const todayColumn = grid.querySelector(`.schedule-overview__day[data-date="${todayKey()}"]`);
  if (todayColumn && port.scrollWidth > port.clientWidth) {
    const left = todayColumn.getBoundingClientRect().left - port.getBoundingClientRect().left
      + port.scrollLeft - axis.getBoundingClientRect().width;
    port.scrollLeft = Math.max(0, Math.round(left));
    if (head) head.scrollLeft = port.scrollLeft;
  }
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
    anchor: () => root?.querySelector('[data-action="overview-people"]') ?? null,
  });
  panel?.addEventListener('click', (e) => {
    const chip = e.target.closest?.('[data-filter="overview-person"]');
    if (!chip) return;
    const id = Number(chip.dataset.value);
    const chosen = new Set(overview.selectedIds.map(Number));
    if (chosen.has(id)) chosen.delete(id);
    else chosen.add(id);
    // Die Haushaltsreihenfolge, nicht die Klickreihenfolge (Kommentar an
    // buildOverviewLanes()): die Spur einer Person steht jeden Tag an derselben Stelle.
    setOverview({ ...overview, selectedIds: people.map((p) => Number(p.id)).filter((pid) => chosen.has(pid)) });
    saveOverviewSelection(overview.selectedIds);
    panel.querySelectorAll('[data-filter="overview-person"]').forEach((el) => {
      const on = chosen.has(Number(el.dataset.value));
      el.classList.toggle('filter-chip--active', on);
      el.setAttribute('aria-pressed', String(on));
    });
    renderSchedulePage();
  });
}

/**
 * data-action-Handler des Haushalt-Reiters (Klick-Delegat in der Huelle).
 * Die Huelle (pages/schedule.js) vereint alle Tabellen in action(); jede Aktion
 * hier liest nur (READ_SAFE) oder prueft ihr Recht selbst.
 */
const actions = {
  // Reine Leseansicht (S-17): auch ein Nur-lesen-Mitglied darf einen Eintrag ansehen.
  'view-schedule-entry': async (button) => {
    const entry = findScheduleEntry(button.dataset.scheduleKey);
    if (entry) openScheduleEntryDetailModal(entry);
  },
  'retry-overview': async () => {
    await requestActivate('household');
    return;
  },
  'overview-week': async (button) => {
    const step = overview.viewMode === 'day' ? 1 : 7;
    const days = button.dataset.direction === 'prev' ? -step : button.dataset.direction === 'next' ? step : null;
    // Richtung des Schritts; "Heute" kommt von dort, wo heute liegt
    // (Tagesschluessel vergleichen sich als Text).
    const today = todayKey();
    const towards = days ? Math.sign(days) : (today === overview.weekCursor ? 0 : (today < overview.weekCursor ? -1 : 1));
    setOverview({ ...overview, weekCursor: days ? addLocalDays(overview.weekCursor, days) : today });
    if (!days) setOverviewAlignPending(true);
    // Der Stepper entsteht mit dem Neuaufbau neu: wer per Tastatur blaettert
    // (Pfeile oder Enter), behaelt den Fokus auf demselben Pfeil, statt auf
    // <body> zu fallen (Critique R21, Persona Alex).
    // Gefragt wird der FOKUSSIERTE Teil, nicht der ausgeloeste: die
    // Pfeiltasten (wirePeriodArrowKeys) loesen den anderen Pfeil aus, waehrend
    // der Fokus bleibt, wo er war - mit dem Ausloeser verglichen fiel er nach
    // Links auf "weiter" auf <body> (gemessen R24 S7b).
    const focused = document.activeElement?.closest?.('[data-action="overview-week"]');
    const keepFocus = focused && focused.dataset.direction !== 'today' ? focused.dataset.direction : null;
    await requestActivate('household', { step: towards });
    if (keepFocus) root?.querySelector(`[data-action="overview-week"][data-direction="${keepFocus}"]`)?.focus();
    return;
  },
  'overview-people': async () => {
    openOverviewPeople();
    return;
  },
  'overview-open-day': async (button) => {
    setOverview({ ...overview, viewMode: 'day', weekCursor: button.dataset.date });
    saveOverviewViewMode(overview.viewMode);
    renderSchedulePage();
    root?.querySelector('[data-action="overview-view-mode"][data-mode="day"]')?.focus();
    return;
  },
  'overview-view-mode': async (button) => {
    // Das Segment entsteht im Kopf neu: der Fokus geht auf den neuen Knopf,
    // statt auf <body> zu fallen (R24 S7b).
    const hadFocus = document.activeElement === button;
    setOverview({ ...overview, viewMode: button.dataset.mode });
    saveOverviewViewMode(overview.viewMode);
    renderSchedulePage();
    if (hadFocus) root?.querySelector(`[data-action="overview-view-mode"][data-mode="${overview.viewMode}"]`)?.focus();
    return;
  },
};

const readSafeActions = ['view-schedule-entry', 'retry-overview', 'overview-week', 'overview-people', 'overview-open-day', 'overview-view-mode'];

/**
 * Laden beim Oeffnen des Reiters. `step` setzt nur das Blaettern: dann bleibt
 * der gezeigte Zeitraum stehen, bis die Antwort da ist, und der neue kommt
 * gerichtet herein (swapPeriod) - vorher leerte jeder Schritt die Flaeche in
 * eine Ladekarte. `paint()` zeichnet (mit Blende beim Reiterwechsel).
 */
async function activate({ step = null, paint, bodyEl }) {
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
    // Fehlerzustand der Flaeche nennt die Ursache aus dem Fehler und bleibt
    // stehen - ein Toast daneben sagte dasselbe ein zweites Mal.
    setOverview({ ...overview, loading: false, error });
  }
  if (requestId === overviewRequestId) {
    if (hold) swapPeriod(bodyEl(), step, renderSchedulePage);
    else renderSchedulePage();
  }
}

/**
 * Neu laden nach einem Schreibvorgang (die Huelle hat die Seitendaten schon
 * geholt): steht der Haushalt offen, kommt seine Woche mit - eine dort
 * angelegte Schichtart oder ein dort angelegter Plan muss im Raster stehen.
 */
async function reload() {
  const requestId = bumpOverviewRequestId();
  try { await refreshOverview(); }
  catch (error) {
    if (requestId === overviewRequestId) setOverview({ ...overview, loading: false, error });
  }
}

/** Raster verdrahten: Fade, gemeinsames Scrollen, Kopfzeile, und beim Oeffnen auf die laufende Stunde. */
function afterRender(body) {
  const port = body.querySelector('.page-scrollport');
  const head = body.querySelector('.schedule-overview__head');
  if (port && head) head.scrollLeft = port.scrollLeft;
  if (!body.querySelector('.schedule-overview--grid')) return;
  wireScrollFade(body.querySelector('.schedule-overview__scroll'));
  wireOverviewScroll(body);
  // Beim Oeffnen (und bei "Heute") steht das Raster auf der laufenden Stunde;
  // Blaettern und Personenwahl behalten den Scrollstand.
  if (overviewAlignPending) {
    alignOverviewToNow();
    if (!overview.loading) setOverviewAlignPending(false);
  }
}

/** Nach jedem Laden der Seitendaten: die waehlbaren Personen und die Auswahl (gespeichert, sonst die eigene Person). */
function afterLoad({ householdMembers }) {
  setOverview({
    ...overview,
    people: householdMembers,
    selectedIds: initialOverviewSelection({
      saved: loadSavedOverviewSelection(),
      hasSaved: hasSavedOverviewSelection(),
      eligibleIds: householdMembers.map((person) => person.id),
      ownId: currentUserId,
    }),
  });
}

/** Bei jedem Seitenbesuch: der Wochenanker ist heute, nichts vom letzten Besuch steht mehr da. */
function reset() {
  setOverview({ ...overview, weekCursor: todayKey(), entries: [], holidays: [], error: false });
}

/** Der Reiter-Deskriptor: die Huelle (pages/schedule.js) schlaegt ihn nur nach. */
export const view = {
  id: 'household',
  render: renderOverview,
  /** Das Raster bringt seinen eigenen Scroll-Port mit. */
  isGrid: (panel) => panel.includes('schedule-overview--grid'),
  renderNav: renderOverviewNav,
  activate,
  afterLoad,
  reset,
  reload,
  afterRender,
  fabIntent: planFabIntent,
  actions,
  readSafeActions,
  testApi: { renderOverview, renderOverviewNav, overviewLaneHeader, buildOverviewLanes, initialOverviewSelection, normalizeOverviewSelection, isOvernightEntry, overviewEntryBlock, alignOverviewToNow, overviewFetchRange, overlayMeta, scheduleEntryMatchKey, setOverviewForTest: (next) => { setOverview({ ...overview, ...next }); } },
};
