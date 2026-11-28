import { t, formatDayMonth } from '/i18n.js';
import { dateRangeText, dateText } from '/utils/date-format.js';
import { esc } from '/utils/html.js';
import { shiftTypeLabel } from '/utils/shift-label.js';
import { todayKey, addLocalDays, parseLocalDateKey } from '/utils/date.js';
import { memberRanks, memberRankOf } from '/utils/member-order.js';
import { emptyStateHTML } from '/utils/empty-state.js';
import { rowActionHtml } from '/utils/row-action.js';
import { canWrite, editDeleteMenu, emptyPatternState, emptyPlanningNeedsTypesState, formField, planningNeedsShiftTypes, readOnly, state, typeOptions, userName, scheduleErrorMessage, deleteUnlessGone, planFabIntent, renderSchedulePage, requestReload, openDialog } from '/pages/schedule/shared.js';
import { confirmModal, refocusAfterRender } from '/components/modal.js';
import { api } from '/api.js';

// ZWEISPALTIG: Teil der vollbreiten Schedule-Seite (pages/schedule.js) - ihre
// Zeilenlisten tragen deren Kopf und Bedienzeilen, kein eigenes Lesemass.

// Ein ROLLIERENDES 7-Tage-Fenster statt fester Kalenderwochen (Mo-So o.ae.):
// ein Schichtblock kann eine Wochengrenze ueberspannen (z.B. Do-Mo als
// zusammenhaengende fuenf Tage) - feste Wochen zerschneiden ihn dann in zwei
// Haelften, von denen keine allein die Schwelle reisst, obwohl die
// zusammenhaengenden sieben Tage es sehr wohl tun. Der Wochenstart des
// Haushalts ist hier deshalb irrelevant: jedes Fenster von genau sieben
// aufeinanderfolgenden Kalendertagen zaehlt, nicht nur die, die an einem
// bestimmten Wochentag beginnen. Gemeldet wird nur das SCHLIMMSTE Fenster
// (nicht die Summe ueber alle ueberlappenden Fenster - die teilen sich
// dieselben Tage mehrfach, das wuerde denselben Ueberschuss vielfach zaehlen).
// S-02: derselbe Check, den der Server ohnehin durchsetzt (server/routes/
// schedule.js: "SELECT 1 FROM schedule_pattern_days WHERE pattern_id=? AND
// position>=?"), hier VORAB gegen die bereits im Client vorliegenden
// Zyklustage - eine Verkuerzung, die eine bestehende Zeile ausschliessen
// wuerde, kam bisher erst als Rohtext ("cycle_length cannot exclude existing
// pattern days.") vom Server zurueck. Reine Funktion (kein state-Zugriff),
// damit ein Test echte Tage hineingeben kann - dasselbe Muster wie
// overtimeInfo()/rangeDifference() in diesem Modul. `days` ist bewusst KEIN
// state.patterns-Zugriff hier: erwartet wird das bereits geladene
// `pattern.days`-Array (ein Eintrag je tatsaechlich in der Tabelle
// vorhandenen Zyklustag), 1-indexierte Position im Rueckgabewert, weil die
// Kartenansicht Positionen selbst auch 1-indexiert beschriftet (`position + 1`).
export function patternDaysExceedingCycleLength(days, cycleLength) {
  const excludedPositions = (days ?? [])
    .map((day) => Number(day.position))
    .filter((position) => position >= cycleLength);
  if (!excludedPositions.length) return null;
  return { from: Math.min(...excludedPositions) + 1, to: Math.max(...excludedPositions) + 1 };
}

// S-04: Tage seit `fromKey` bis `toKey` (kann negativ sein, wenn `toKey` vor
// `fromKey` liegt) - beide sind reine YYYY-MM-DD-Schluessel, `parseLocalDateKey`
// baut daraus lokale Mitternachts-Zeitpunkte. Gerundet statt ganzzahlig geteilt:
// eine Zeitzone mit Sommerzeit-Umstellung zwischen den beiden Tagen liefert
// sonst 23h/25h-Differenzen, die knapp unter/ueber einem vollen Tag landen -
// derselbe Rundungs-Kommentar wie overtimeInfo()'s sixDaysMs-Fenster oben.
function daysBetweenKeys(fromKey, toKey) {
  return Math.round((parseLocalDateKey(toKey).getTime() - parseLocalDateKey(fromKey).getTime()) / 86400000);
}

/**
 * S-04: naechstes Datum (>= todayKeyValue), an dem Zyklusposition `position`
 * (1-indexiert, wie die Kartenanzeige sie schon beschriftet) eintritt. Das
 * Muster wiederholt sich alle `cycleLength` Tage in BEIDE Richtungen ab
 * `anchor` - ein Tag VOR dem Anker ist kein Sonderfall, sondern dieselbe
 * Rechnung rueckwaerts (S-04: genau das war bisher unerklaert). Reine Funktion
 * (kein state-Zugriff) mit Vorgabewert fuer `todayKeyValue`, damit ein Test
 * ein festes "heute" hineingeben kann, ohne die Systemuhr zu faelschen.
 */
export function cycleDayNextDate(anchor, cycleLength, position, todayKeyValue = todayKey()) {
  const length = Number(cycleLength);
  if (!anchor || !Number.isInteger(length) || length < 1) return anchor;
  const normalize = (value) => ((value % length) + length) % length;
  const target = normalize(position - 1);
  const diff = daysBetweenKeys(anchor, todayKeyValue);
  const delta = normalize(target - normalize(diff));
  return addLocalDays(anchor, diff + delta);
}

/**
 * S-04: die Kopfzeile einer Zyklusposition ("1 · Do 10.09.") - dieselbe
 * Wochentag-Kurzform wie renderOverview()'s Tageskopf weiter unten
 * (`calendar.dayShort<Weekday>` + formatDayMonth()), hier fuer einen einzelnen
 * Zyklustag statt einer ganzen Woche. Faellt die naechste Wiederholung
 * ausserhalb eines gesetzten Gueltigkeitsfensters (valid_from/valid_until),
 * zeigt der Kopf stattdessen die ERSTE Wiederholung (anchor + position - 1) -
 * nie ein Datum, das das Muster laut seinem eigenen Fenster gar nicht zeigen
 * wuerde.
 */
export function cycleDayHeaderLabel(anchor, cycleLength, validFrom, validUntil, position, todayKeyValue = todayKey()) {
  if (!anchor || !cycleLength) return String(position);
  let date = cycleDayNextDate(anchor, cycleLength, position, todayKeyValue);
  if ((validFrom && date < validFrom) || (validUntil && date > validUntil)) {
    date = addLocalDays(anchor, position - 1);
  }
  const weekday = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][parseLocalDateKey(date).getDay()];
  return `${position} · ${t(`calendar.dayShort${weekday}`)} ${formatDayMonth(date)}`;
}

// S-05: Ueberlappungsfenster zweier Gueltigkeitsfenster (valid_from/valid_until,
// leer = unbegrenzt) - dieselbe Bedingung, die der Server beim Aufloesen
// bereits durchsetzt (server/services/schedule.js#resolveEntries:
// "valid_from <= date_key AND valid_until >= date_key"), hier als reiner
// Intervall-Vergleich statt Tag-fuer-Tag. String-Vergleich reicht wieder
// (YYYY-MM-DD sortiert lexikographisch identisch zur Kalenderordnung, siehe
// rangeDifference() oben).
export function windowsOverlap(aFrom, aUntil, bFrom, bUntil) {
  const aStart = aFrom || '0000-01-01';
  const aEnd = aUntil || '9999-12-31';
  const bStart = bFrom || '0000-01-01';
  const bEnd = bUntil || '9999-12-31';
  return aStart <= bEnd && bStart <= aEnd;
}

// S-05: findet eine ANDERE aktive Musterkarte derselben Person, deren Fenster
// das neue/gerade bearbeitete ueberschneidet - Grundlage sowohl fuer die
// Rueckfrage vor dem Anlegen (saveCreatedSchedule()) als auch fuer die
// Reaktivieren-Rueckfrage (submitForm()' pattern-update-Zweig).
export function findOverlappingActivePattern(patterns, userId, validFrom, validUntil, excludeId = null) {
  return patterns.find((pattern) => pattern.is_active
    && Number(pattern.user_id) === Number(userId)
    && (excludeId == null || Number(pattern.id) !== Number(excludeId))
    && windowsOverlap(pattern.valid_from, pattern.valid_until, validFrom, validUntil));
}

// S-05: dieselbe Prioritaet wie der Server (server/services/schedule.js#
// scheduleData: "ORDER BY user_id, valid_from DESC, id DESC") - SQLite sortiert
// NULL in DESC zuletzt, ein unbegrenztes valid_from verliert also gegen jedes
// gesetzte Datum.
function comparePatternPriority(a, b) {
  const aFrom = a.valid_from ?? null;
  const bFrom = b.valid_from ?? null;
  if (aFrom !== bFrom) {
    if (aFrom == null) return 1;
    if (bFrom == null) return -1;
    return aFrom < bFrom ? 1 : -1;
  }
  return Number(b.id) - Number(a.id);
}

/**
 * S-05: welches Muster gewinnt HEUTE fuer diese Person - null, solange sich
 * keine zwei aktiven Muster ueberhaupt ueberschneiden (eine einzelne aktive
 * Karte braucht kein "gewinnt"-Abzeichen, siehe patternCard()).
 */
export function resolveWinningPatternId(patterns, userId, dateKey) {
  const candidates = patterns.filter((pattern) => pattern.is_active
    && Number(pattern.user_id) === Number(userId)
    && (!pattern.valid_from || pattern.valid_from <= dateKey)
    && (!pattern.valid_until || pattern.valid_until >= dateKey));
  if (candidates.length < 2) return null;
  return [...candidates].sort(comparePatternPriority)[0].id;
}

// EIN <select> je Zyklustag reichte, solange ein Tag hoechstens eine Klasse
// trug. Fuer einen Stundenplan (mehrere Klassen zu verschiedenen Zeiten am
// selben Tag) traegt jede Position jetzt eine variable Anzahl Zeilen (0..N),
// mit "+"/"x" zum lokalen Hinzufuegen/Entfernen - erst der Save-Klick schreibt
// etwas. save-days' Handler bleibt unveraendert: er sammelt ohnehin JEDES
// [data-day]-Element, unabhaengig davon, wie viele dieselbe Position tragen.
// Der Feld-Unterblock einer Zeile, sourced aus dem Schichttyp des GERADE
// gewaehlten Werts - dieselbe Funktion baut ihn beim ersten Rendern UND beim
// Nachziehen nach einem Schichttyp-Wechsel (siehe der 'change'-Zweig in
// renderShell() weiter unten), damit beide Wege garantiert dasselbe Markup
// erzeugen.
// `writable=false` disabled JEDES Eingabefeld eines Zyklustags mit, nicht nur
// den Entfernen-Knopf: ein fremdes Muster (patternCard()'s `writable`) rendert
// diese Zeile rein lesend, und ein aktives <select>/<input> ohne Speicherpfad
// (save-days schreibt ohnehin nur nach einem Klick auf den - hier fehlenden -
// Speichern-Knopf) waere eine Eingabe, die niemals ankommt.
export function dayRowFieldsHtml(shiftTypeId, fieldValues = {}, writable = true) {
  const type = state.types.find((t) => Number(t.id) === Number(shiftTypeId));
  if (!type?.fields.length) return '';
  const disabledAttr = writable ? '' : ' disabled';
  return '<div class="schedule-day-row-fields" data-day-row-fields>' + type.fields.map((field) =>
    formField(field.name, '<input class="form-input" data-field-value="' + field.id + '" maxlength="500" value="' + esc(fieldValues[field.id] ?? '') + '"' + disabledAttr + '>')
  ).join('') + '</div>';
}

export function dayRowHtml(position, shiftTypeId, writable, fieldValues = {}) {
  const remove = writable ? rowActionHtml({ icon: 'x', action: 'remove-pattern-day-row', label: t('schedule.removeCycleDayShift', { day: position + 1 }) }) : '';
  const disabledAttr = writable ? '' : ' disabled';
  return '<div class="schedule-day-row" data-day-row>'
    + '<div class="schedule-day-row__main"><select class="form-input" data-day="' + position + '"' + disabledAttr + '>' + typeOptions(shiftTypeId) + '</select>' + remove + '</div>'
    + dayRowFieldsHtml(shiftTypeId, fieldValues, writable)
    + '</div>';
}

/** Die Zeilen eines Zyklustags aus den gespeicherten Tagen, je Position. */
function patternDaysByPosition(pattern) {
  const assigned = new Map();
  for (const day of pattern.days ?? []) {
    const position = Number(day.position);
    if (!assigned.has(position)) assigned.set(position, []);
    assigned.get(position).push({ shiftTypeId: day.shift_type_id, fieldValues: day.field_values ?? {} });
  }
  return assigned;
}

/* EIN Zyklustag im Editor: Kopfzeile, seine Zeilen, "Hinzufuegen".
 * S-04: die Kopfzeile nennt das naechste tatsaechliche Datum dieser Position
 * ("1 · Do 10.09."), nicht nur eine nackte Nummer - `data-day-group-label` ist
 * der Anker, an dem updateCycleDayHeadersFor() den Text austauscht, sobald
 * Start oder Zykluslaenge sich aendern, ohne die Zeilen neu zu bauen. */
export function dayGroupHtml(position, classes, writable, { anchor, cycleLength, validFrom, validUntil }) {
  const rows = (classes ?? [{ shiftTypeId: null, fieldValues: {} }]).map((day) => dayRowHtml(position, day.shiftTypeId, writable, day.fieldValues)).join('');
  const add = writable ? '<button type="button" class="btn btn--secondary" data-action="add-pattern-day-row" data-position="' + position + '">' + esc(t('common.add')) + '</button>' : '';
  const label = cycleDayHeaderLabel(anchor, cycleLength, validFrom, validUntil, position + 1);
  return '<div class="form-field schedule-day-group" data-day-group="' + position + '"><span class="form-label" data-day-group-label>' + esc(label) + '</span><div class="schedule-day-rows">' + rows + '</div>' + add + '</div>';
}

export function patternDaysEditorHtml(pattern, writable) {
  const assigned = patternDaysByPosition(pattern);
  const window_ = { anchor: pattern.anchor_date, cycleLength: pattern.cycle_length, validFrom: pattern.valid_from, validUntil: pattern.valid_until };
  const days = Array.from({ length: pattern.cycle_length }, (_, position) => dayGroupHtml(position, assigned.get(position), writable, window_)).join('');
  return `<h3 class="u-card-title">${esc(t('schedule.cycleDays'))}</h3><p class="u-meta schedule-cycle-hint" data-cycle-hint>${esc(t('schedule.cycleDaysHint', { count: pattern.cycle_length }))}</p><div class="schedule-days" data-pattern-days>${days}</div>`;
}

/* EINE ZEILE JE SCHICHTPLAN, BEARBEITEN IM DIALOG (Entscheidung R17, E1). Bis
 * R17 ein Akkordeon mit Angaben-Formular UND Zyklustage-Editor, je mit eigenem
 * "Speichern"; sieben Zyklustage waren mobil 964px Karte. Jetzt dieselbe Zeile
 * wie Ausnahmen und Zusatzschichten. Ein fremder Plan bleibt lesbar: "Details
 * anzeigen" oeffnet denselben Dialog ohne Schreibweg. */
export function patternRow(pattern) {
  const writable = canWrite(pattern.user_id);
  // S-05: nur sichtbar, wenn dieser Plan HEUTE tatsaechlich gegen einen anderen
  // aktiven Plan derselben Person konkurriert (resolveWinningPatternId()
  // liefert sonst null) - ein einzelner aktiver Plan traegt kein Abzeichen.
  const winningId = resolveWinningPatternId(state.patterns, pattern.user_id, todayKey());
  const winsBadge = winningId != null && Number(winningId) === Number(pattern.id)
    ? '<span class="schedule-wins-badge">' + esc(t('schedule.patternWinsBadge')) + '</span>'
    : '';
  const meta = userName(pattern.user_id);
  const actions = writable
    ? editDeleteMenu({ key: `pattern-${pattern.id}`, name: pattern.name, edit: { action: 'edit-pattern', id: pattern.id }, remove: { action: 'delete-pattern', id: pattern.id } })
    : '<span class="row-actions schedule-row-actions">' + rowActionHtml({ icon: 'eye', action: 'edit-pattern', label: t('common.showDetails') + ': ' + pattern.name, attrs: { 'data-id': pattern.id } }) + '</span>';
  return `<div class="list-row schedule-pattern-row" data-pattern-row="${pattern.id}"><div class="list-row__main"><span class="list-row__name">${esc(pattern.name)}${winsBadge}</span><span class="list-row__meta">${esc(meta)}</span></div>${actions}</div>`;
}

/**
 * Fasst zusammenhaengende Tage derselben Person mit derselben Schichtart/Notiz
 * zu EINER Zeile zusammen - reine Anzeige- und Sammelaktions-Ebene, die
 * Tabelle bleibt unveraendert ein Eintrag pro Tag. Ohne das zeigte ein
 * zweiwoechiger "frei"-Bereich vierzehn identische Zeilen und liess sich nur
 * Tag fuer Tag bearbeiten oder loeschen - genau die Muehe, die `overrides/fill`
 * beim Anlegen schon abgenommen hatte (Nutzer-Feedback nach dem Live-Test).
 */
// Zwei field_values-Objekte gelten als gleich, wenn sie dieselben Schluessel
// UND Werte tragen - Schluesselreihenfolge ist bei einem aus JSON geparsten
// Objekt kein verlaessliches Merkmal, deshalb kein blosser JSON.stringify()-Vergleich.
export function sameFieldValues(a = {}, b = {}) {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((key) => a[key] === b[key]);
}

/**
 * Vergleich fuer Zeilen, die an einer Person haengen: Haushaltsreihenfolge
 * (#1644), bei Gleichstand die user_id. `state.users` ist das Kontenverzeichnis
 * und traegt die Position; wer dort fehlt, steht am Ende. Die user_id bleibt
 * als letzter Schluessel, damit die Zeilen EINER Person zusammenstehen - das
 * Verschmelzen aufeinanderfolgender Tage darunter verlaesst sich darauf.
 */
function byPersonThenDate(people = state.users) {
  const ranks = memberRanks(people);
  return (a, b) => memberRankOf(ranks, a.user_id) - memberRankOf(ranks, b.user_id)
    || Number(a.user_id) - Number(b.user_id) || a.date_key.localeCompare(b.date_key);
}

/**
 * Die Muster in der Haushaltsreihenfolge ihrer Personen (#1644). Der Server
 * liefert sie nach user_id und darin das juengste zuerst; `sort` ist stabil,
 * die Folge je Person bleibt also, wie sie kam.
 */
export function patternsInMemberOrder(patterns = state.patterns, people = state.users) {
  const ranks = memberRanks(people);
  return [...patterns].sort((a, b) => memberRankOf(ranks, a.user_id) - memberRankOf(ranks, b.user_id)
    || Number(a.user_id) - Number(b.user_id));
}

export function overrideGroups(overrides = state.overrides) {
  const sorted = [...overrides].sort(byPersonThenDate());
  const groups = [];
  for (const row of sorted) {
    const last = groups[groups.length - 1];
    const sameSeries = last
      && Number(last.user_id) === Number(row.user_id)
      && ((last.shift_type_id == null && row.shift_type_id == null) || Number(last.shift_type_id) === Number(row.shift_type_id));
    // field_values tragen dieselbe "muss uebereinstimmen, um zu verschmelzen"-
    // Regel wie note schon immer - zwei Tage mit unterschiedlichen Werten sind
    // keine eine Reihe, auch wenn Schichttyp und Notiz zufaellig gleich sind.
    const consecutive = sameSeries && (last.note ?? '') === (row.note ?? '') && sameFieldValues(last.field_values, row.field_values) && addLocalDays(last.to, 1) === row.date_key;
    if (consecutive) {
      last.to = row.date_key;
      last.ids.push(row.id);
    } else {
      groups.push({ user_id: row.user_id, shift_type_id: row.shift_type_id, note: row.note, field_values: row.field_values ?? {}, from: row.date_key, to: row.date_key, ids: [row.id] });
    }
  }
  return groups;
}

// Dieselbe Grammatik wie die Muster- und Schichtarten-Leerzustaende
// (emptyStateHTML) statt eines blossen Absatzes - die drei Tabs derselben
// Seite sollen sich wie ein Modul lesen, nicht wie drei verschiedene.
//
// KOMPAKT (R18, 2026-10-07): in der Planung standen drei volle Leerzustaende
// untereinander (Schichtplaene, Ausnahmen, Zusatzschichten) - dreimal
// dasselbe Zeichen, drei Ueberschriften unter drei Abschnittskoepfen. Der
// volle gehoert dem Hauptabschnitt (emptyPatternState); Ausnahmen und
// Zusatzschichten sind Nebenabschnitte und sagen es in einem Satz, mit ihrem
// Anlege-Weg darunter.
export function emptyOverrideState() {
  return emptyStateHTML({
    compact: true,
    description: t('schedule.emptyOverridesDescription'),
    action: readOnly() ? null : { label: t('schedule.createOverride'), icon: 'plus', tone: 'secondary', attrs: { 'data-action': 'open-create-override' } },
  });
}

function overrideRows() {
  const groups = overrideGroups();
  if (!groups.length) return emptyOverrideState();
  return '<div class="row-carrier">' + groups.map((group) => {
    const type = state.types.find((item) => Number(item.id) === Number(group.shift_type_id));
    const swatchColor = type ? type.color : 'var(--color-border)';
    // DER ZEILENTITEL IST DAS OBJEKT (R24, Critique G1-Schichtplan-P3-2): was
    // gilt („U · Urlaub"), darunter wann und fuer wen. Bis R24 stand das Datum
    // als Titel und die Schicht nur in der Metazeile - eine Liste von Daten.
    const typeLabel = type ? (shiftTypeLabel(type)) : t('schedule.freeDay');
    const when = dateRangeText(group.from, group.to);
    const meta = [when, userName(group.user_id), group.note].filter(Boolean).join(' · ');
    const label = typeLabel;
    const actions = canWrite(group.user_id)
      ? editDeleteMenu({
        key: `override-${group.user_id}-${group.from}`,
        name: `${typeLabel}, ${when}`,
        edit: { action: 'edit-override', attrs: { 'data-from': group.from, 'data-user-id': group.user_id } },
        remove: { action: 'delete-override-range', attrs: { 'data-from': group.from, 'data-to': group.to, 'data-user-id': group.user_id } },
      })
      : '';
    const icon = type?.icon ? '<i data-lucide="' + esc(type.icon) + '" class="schedule-type-icon" aria-hidden="true"></i>' : '';
    return '<div class="list-row schedule-override"><span class="schedule-swatch" style="--schedule-color:' + esc(swatchColor) + '"></span>' + icon + '<div class="list-row__main"><span class="list-row__name">' + esc(label) + '</span><span class="list-row__meta">' + esc(meta) + '</span></div>' + actions + '</div>';
  }).join('') + '</div>';
}

// Additiv zu Muster/Override, nie ein Ersatz - dieselbe Kennzeichnung ueberall,
// wo ein Eintrag mit source==='extra' auftauchen kann (Heute-Liste hier,
// Uebersichts-Kachel in dashboard.js, Kalender-Ueberlagerung in calendar.js),
// damit Bereitschaft neben einer regulaeren Schicht auf den ersten Blick als
// ZUSAETZLICH erkennbar bleibt, nicht wie ein zweiter Haupttermin.
function extraBadge() {
  return '<i data-lucide="layers" class="schedule-extra-badge" aria-label="' + esc(t('schedule.extraBadgeLabel')) + '"></i>';
}

export function emptyExtraShiftsState() {
  return emptyStateHTML({
    compact: true,
    description: t('schedule.emptyExtraShiftsDescription'),
    action: readOnly() ? null : { label: t('schedule.addExtraShift'), icon: 'plus', tone: 'secondary', attrs: { 'data-action': 'open-create-extra' } },
  });
}

/**
 * Dieselbe Zusammenfassung wie overrideGroups(), plus eine Achse, die
 * Overrides nicht kennen: reminder_offset_minutes. "Aufeinanderfolgend"
 * verlangt weiterhin den naechsten Kalendertag - zwei Zusatzschichten am
 * SELBEN Tag (erlaubt, Extras duerfen sich stapeln) verschmelzen deshalb nie,
 * das bleiben zwei Gruppen mit identischem Datum statt einer falsch
 * zusammengefassten.
 */
// Parameter mit state-Default wie overrideGroups(): so laesst sich das
// Verschmelzen behavioral testen, ohne state von aussen zu beschreiben.
export function extraGroups(extras = state.extras) {
  const sorted = [...extras].sort(byPersonThenDate());
  const groups = [];
  for (const row of sorted) {
    const last = groups[groups.length - 1];
    const sameSeries = last
      && Number(last.user_id) === Number(row.user_id)
      && Number(last.shift_type_id) === Number(row.shift_type_id)
      && (last.note ?? '') === (row.note ?? '')
      && (last.reminder_offset_minutes ?? null) === (row.reminder_offset_minutes ?? null)
      && sameFieldValues(last.field_values, row.field_values);
    const consecutive = sameSeries && addLocalDays(last.to, 1) === row.date_key;
    if (consecutive) {
      last.to = row.date_key;
      last.ids.push(row.id);
    } else {
      groups.push({ user_id: row.user_id, shift_type_id: row.shift_type_id, note: row.note, reminder_offset_minutes: row.reminder_offset_minutes, field_values: row.field_values ?? {}, from: row.date_key, to: row.date_key, ids: [row.id] });
    }
  }
  return groups;
}

function extraRows() {
  const groups = extraGroups();
  if (!groups.length) return emptyExtraShiftsState();
  return '<div class="row-carrier">' + groups.map((group) => {
    const type = state.types.find((item) => Number(item.id) === Number(group.shift_type_id));
    const swatchColor = type ? type.color : 'var(--color-border)';
    // Wie die Ausnahme: die Schicht ist der Titel, Datum und Person die Meta.
    const when = dateRangeText(group.from, group.to);
    const typeLabel = type ? (shiftTypeLabel(type)) : t('schedule.extraBadgeLabel');
    const meta = [when, userName(group.user_id), group.note].filter(Boolean).join(' · ');
    const label = typeLabel;
    const icon = type?.icon ? '<i data-lucide="' + esc(type.icon) + '" class="schedule-type-icon" aria-hidden="true"></i>' : '';
    const actions = canWrite(group.user_id)
      ? editDeleteMenu({
        key: `extra-${group.ids.join('-')}`,
        name: `${typeLabel}, ${when}`,
        edit: { action: 'edit-extra-range', attrs: { 'data-ids': group.ids.join(',') } },
        remove: { action: 'delete-extra-range', attrs: { 'data-ids': group.ids.join(','), 'data-user-id': group.user_id, 'data-from': group.from, 'data-to': group.to } },
      })
      : '';
    return '<div class="list-row schedule-override"><span class="schedule-swatch" style="--schedule-color:' + esc(swatchColor) + '"></span>' + icon + extraBadge() + '<div class="list-row__main"><span class="list-row__name">' + esc(label) + '</span><span class="list-row__meta">' + esc(meta) + '</span></div>' + actions + '</div>';
  }).join('') + '</div>';
}

export function planningPanel() {
  if (planningNeedsShiftTypes()) {
    return '<section class="schedule-library schedule-library--patterns"><h2 class="u-section-title">' + esc(t('schedule.patterns')) + '</h2>' + emptyPlanningNeedsTypesState() + '</section>';
  }
  return '<section class="schedule-library schedule-library--patterns"><h2 class="u-section-title">' + esc(t('schedule.patterns')) + '</h2>' + (state.patterns.length ? '<div class="row-carrier">' + patternsInMemberOrder().map(patternRow).join('') + '</div>' : emptyPatternState()) + '</section>'
        // App-weite UX-Durchsicht 2026-09-12 (Batch 4, "bis zu vier
        // konkurrierende Anlege-Wege"): Override/Extra trugen bisher JE EINEN
        // Anlege-Knopf im Abschnittskopf, IMMER sichtbar - zusaetzlich zur
        // eigenen leeren-Zustand-CTA (emptyOverrideState()/
        // emptyExtraShiftsState(), nur ohne Eintraege) und zum globalen FAB
        // ("Add entry", oeffnet dasselbe Formular mit demselben Modus - siehe
        // 'open-create-override'/'open-create-extra' weiter unten, die schon
        // vorher nur openScheduleCreateModal('mine', {mode}) aufriefen).
        // Bei leerem Abschnitt standen so ZWEI identische Knoepfe uebereinander.
        // DESIGN.md untersagt genau das ("kein zweiter Anlege-Weg neben einem
        // sichtbaren, es sei denn unter DERSELBEN Bedingung") - jetzt EIN
        // Kopf ohne eigenen Knopf, wie ihn die Muster-Sektion direkt darueber
        // schon immer hatte: der FAB bleibt der durchgehende Weg, die
        // Leerzustand-CTA bleibt der kontextuelle (nur wenn wirklich nichts
        // da ist) - nichts entfernt, nur nicht mehr doppelt angeboten.
        + '<section class="schedule-library schedule-library--overrides"><h2 class="u-section-title">' + esc(t('schedule.overrides')) + '</h2>' + overrideRows() + '</section>'
        + '<section class="schedule-library schedule-library--extras"><h2 class="u-section-title">' + esc(t('schedule.extraShifts')) + '</h2>' + extraRows() + '</section>';
}

/** data-action-Handler dieses Reiters (Klick-Delegat in pages/schedule.js). Ein Handler, der `{ reload: true, asked }` liefert, laesst die Huelle neu laden, zeichnen und melden. */
const actions = {
  'edit-pattern': async (button) => {
    const pattern = state.patterns.find((item) => Number(item.id) === Number(button.dataset.id));
    if (pattern) openDialog('pattern-edit', pattern);
    return;
  },
  'edit-override': async (button) => {
    const group = overrideGroups().find((item) => item.from === button.dataset.from && Number(item.user_id) === Number(button.dataset.userId));
    if (group) openDialog('override-edit', group);
    return;
  },
  // Ein Muster loeschen nimmt seine Zyklustage mit (ON DELETE CASCADE): eine
  // Achttage-Rotation ist mit einem Fingertipp weg, und es gibt keinen Weg
  // zurueck. Deshalb fragt genau DIESE Loeschung nach und nennt dabei, was
  // dranhaengt - die anderen beiden sind je eine Zeile und ohne Nachfrage.
  'delete-pattern': async (button) => {
    const pattern = state.patterns.find((item) => Number(item.id) === Number(button.dataset.id));
    const confirmed = await confirmModal(
      t('schedule.deletePatternTitle', { name: pattern?.name ?? '' }),
      {
        danger: true,
        confirmLabel: t('schedule.delete'),
        detail: t('schedule.deletePatternDetail', { count: pattern?.cycle_length ?? 0 }),
      },
    );
    if (!confirmed) return;
    await deleteUnlessGone(`/schedule/patterns/${button.dataset.id}`, 'schedule_pattern_not_found');
    return { reload: true, asked: true };
  },
  // Ein Bereich kann viele Tage tragen, darum fragt das Loeschen hier nach,
  // anders als ein Einzeltag frueher (der jetzt selbst eine Gruppe der
  // Groesse 1 ist und denselben Weg nimmt - eine Rueckfrage fuer einen Tag
  // ist kein Verlust, eine fehlende fuer vierzehn waere einer).
  'delete-override-range': async (button) => {
    const { from, to, userId } = button.dataset;
    const confirmed = await confirmModal(
      t('schedule.deleteOverrideRangeTitle'),
      { danger: true, confirmLabel: t('schedule.delete'), detail: t('schedule.deleteOverrideRangeDetail', { from: dateText(from), to: dateText(to), user: userName(userId) }) },
    );
    if (!confirmed) return;
    await api.delete(`/schedule/overrides?user_id=${userId}&from=${from}&to=${to}`);
    return { reload: true, asked: true };
  },
  'open-create-extra': async () => {
    openDialog('create', 'mine', { mode: 'add' });
    return;
  },
  'open-create-override': async () => {
    openDialog('create', 'mine', { mode: 'replace' });
    return;
  },
  'edit-extra-range': async (button) => {
    const group = extraGroups().find((item) => item.ids.join(',') === button.dataset.ids);
    if (group) openDialog('extra-edit', group);
    return;
  },
  // Dieselbe Begruendung wie 'delete-override-range': ein Bereich kann viele
  // Tage tragen, darum fragt das Loeschen hier nach - ein Extra-Tag ist
  // seitdem selbst nur eine Gruppe der Groesse 1 und nimmt denselben Weg.
  'delete-extra-range': async (button) => {
    const { from, to, userId } = button.dataset;
    const confirmed = await confirmModal(
      t('schedule.deleteOverrideRangeTitle'),
      { danger: true, confirmLabel: t('schedule.delete'), detail: t('schedule.deleteOverrideRangeDetail', { from: dateText(from), to: dateText(to), user: userName(userId) }) },
    );
    if (!confirmed) return;
    try {
      for (const id of button.dataset.ids.split(',')) {
        await deleteUnlessGone(`/schedule/extras/${id}`, 'schedule_extra_shift_not_found');
      }
    } catch (error) {
      // Extras haben kein Range-Delete-Endpoint - die Schleife loescht Zeile
      // fuer Zeile, und ein Fehlschlag in der Mitte hat bereits einige davon
      // entfernt, bevor der Fehler auftrat. Ohne Neuladen bliebe die alte
      // (jetzt falsche) Liste stehen und taeuschte vor, nichts sei passiert.
      await requestReload();
      renderSchedulePage();
      refocusAfterRender();
      window.yuvomi?.showToast(scheduleErrorMessage(error), 'danger');
      return;
    }
    return { reload: true, asked: true };
  },
};

const readSafeActions = ['edit-pattern'];

/** Der Reiter-Deskriptor: die Huelle (pages/schedule.js) schlaegt ihn nur nach. */
export const view = {
  id: 'mine',
  render: planningPanel,
  fabIntent: planFabIntent,
  actions,
  readSafeActions,
  testApi: { planningPanel, patternRow, patternDaysEditorHtml, overrideGroups, extraGroups, patternsInMemberOrder, emptyOverrideState, emptyExtraShiftsState, sameFieldValues, patternDaysExceedingCycleLength, cycleDayNextDate, cycleDayHeaderLabel, windowsOverlap, findOverlappingActivePattern, resolveWinningPatternId },
};
