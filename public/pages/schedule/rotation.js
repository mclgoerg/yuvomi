// Die Rhythmus-Hilfen: Zyklustage-Editor, Zyklus-Datumsrechnung und Plan-Prioritaet.
// Ohne eigene Oberflaeche - der Plan-Dialog (pages/schedule.js) und Mein Plan nutzen sie.
import { t, formatDayMonth } from '/i18n.js';
import { esc } from '/utils/html.js';
import { todayKey, addLocalDays, parseLocalDateKey } from '/utils/date.js';
import { rowActionHtml } from '/utils/row-action.js';
import { formField, state, typeOptions } from '/pages/schedule/shared.js';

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
export function daysBetweenKeys(fromKey, toKey) {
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
export function comparePatternPriority(a, b) {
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
export function patternDaysByPosition(pattern) {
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
