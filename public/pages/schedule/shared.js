import { api } from '/api.js';
import { t, getNumberFormat } from '/i18n.js';
import { clockText, dayNumberText, shiftTimeText, shiftTimeShortText, NEXT_DAY_MARK } from '/utils/date-format.js';
import { esc, REQUIRED_MARK } from '/utils/html.js';
import { shiftTypeLabel, shortCodeAddsToName } from '/utils/shift-label.js';
import { todayKey, parseLocalDateKey } from '/utils/date.js';
import { emptyStateHTML } from '/utils/empty-state.js';
import { rowMenuHtml } from '/utils/row-action.js';
import { isNavModuleReadOnly } from '/permissions.js';
import { USER_COLOR_DEFAULT, safeHexColor } from '/utils/color.js';
import { colorPickerHtml } from '/utils/color-picker.js';
import { renderAvatarStack } from '/components/user-multi-select.js';
import { timeGridDayHeadHtml } from '/utils/time-grid.js';
import { errorSentence, isAlreadyDeleted } from '/utils/friendly-error.js';

// ---------------------------------------------------------------------------
// Seitenzustand, den die Huelle (pages/schedule.js) und alle Reiter teilen.
// Ein ES-Modul-Binding ist fuer den Importeur schreibgeschuetzt, deshalb hat
// jedes `let` hier einen Setter; gelesen wird ueber die lebendige Bindung.
// ---------------------------------------------------------------------------
export let root;
export const setRoot = (value) => { root = value; };
export let currentUserId = null;
export const setCurrentUserId = (value) => { currentUserId = value; };
export let canManageOthers = false;
export const setCanManageOthers = (value) => { canManageOthers = value; };
// Der Vorgabewert gilt nur, bevor jemals entschieden wurde (render() in
// pages/schedule.js entscheidet beim ersten Laden und danach nie wieder).
export let activeView = 'mine';
export const setActiveView = (value) => { activeView = value; };
export let state = { users: [], types: [], customFields: [], patterns: [], overrides: [], extras: [], entries: [], warnings: [], reminderOffsetMinutes: null, weeklyHours: null, overtimeEnabled: true, hiddenTemplates: [] };
export const setState = (value) => { state = value; };
export let statistics = { userId: null, range: 'current', monthFrom: '', monthTo: '', from: '', to: '', entries: [], previous: [], bounds: null, loading: false, error: false };
export const setStatistics = (value) => { statistics = value; };
// Generationszaehler gegen ein Wettrennen zweier ueberlappender Ladevorgaenge
// (schnelles Tab-Wechseln/Woche-Vor-Zurueck/erneutes Absenden des Filters):
// jeder Aufruf reserviert sich vor dem eigentlichen Fetch die naechste Nummer,
// und nur wer beim Zurueckkommen noch die AKTUELLE Nummer traegt, darf sein
// Ergebnis uebernehmen.
export let statisticsRequestId = 0;
export const bumpStatisticsRequestId = () => ++statisticsRequestId;
// Der naechste fertige Haushalt-Zeichenvorgang rollt auf den heutigen Tag (afterRender() in household.js) -
// beim Oeffnen des Reiters und bei "Heute".
export let overviewAlignPending = false;
export const setOverviewAlignPending = (value) => { overviewAlignPending = value; };
export let overviewRequestId = 0;
export const bumpOverviewRequestId = () => ++overviewRequestId;

// Zustand des Haushalt-Tabs (intern weiter `overview`, wie die Route `/schedule/overview`, die dorthin umleitet): mehrere
// Haushaltsmitglieder nebeneinander (#1018 - Stundenplaene mehrerer Kinder). people kommt vorgefiltert vom
// Server (GET /schedule/household-members, householdMemberSql()); selectedIds
// ist rein clientseitig und loest nie einen Fetch aus - nur der Wochenwechsel
// tut das (siehe refreshOverview()).
export let overview = { people: [], selectedIds: [], weekCursor: todayKey(), entries: [], holidays: [], loading: false, error: false };
export const setOverview = (value) => { overview = value; };

// Die Huelle haengt hier ihre Neuzeichnen-/Aktivieren-Funktionen ein, damit ein
// Reiter sie rufen kann, ohne die Huelle zu importieren (kein Importzyklus).
const host = {};
export function registerScheduleHost(next) { Object.assign(host, next); }
export const renderSchedulePage = () => host.renderPage();
export const requestActivate = (view, options) => host.activateView(view, options);
// Neu laden nach einem Schreibvorgang (Seitendaten + das, was der offene Reiter nachzieht).
export const requestReload = () => host.reloadAfterWrite();
// Die geteilten Dialoge wohnen in der Huelle: 'create', 'pattern-edit', 'override-edit',
// 'extra-edit', 'shift-type-edit', 'custom-field'.
export const openDialog = (name, ...args) => host.dialogs[name](...args);

/**
 * Loeschen, das schon erledigt ist (jemand anderes war schneller), ist kein
 * Fehler: `reason` nennt, was hier geloescht werden sollte.
 */
export async function deleteUnlessGone(path, reason) {
  try {
    await api.delete(path);
  } catch (error) {
    if (!isAlreadyDeleted(error, reason)) throw error;
  }
}

/** Das Ziel des FAB auf Mein Plan/Haushalt: der Plan-Dialog, ohne Schichtart die Schichtart. */
export const planFabIntent = () => (planningNeedsShiftTypes() ? 'setup' : 'mine');


const SHIFT_COLOR_FALLBACK = USER_COLOR_DEFAULT;

export const option = (value, label, selected = false) => `<option value="${esc(String(value ?? ''))}"${selected ? ' selected' : ''}>${esc(label)}</option>`;

export const userName = (id) => state.users.find((user) => Number(user.id) === Number(id))?.display_name
  || state.users.find((user) => Number(user.id) === Number(id))?.username
  || String(id);

export const selectedOwner = () => currentUserId ?? state.users[0]?.id ?? '';

/**
 * Nur-lesen-Mitglied fuer das Schedule-Modul (Modulrecht 'read'): der Server
 * blockt jedes POST/PUT/DELETE unter /schedule ohnehin mit 403 (zentrales Gate,
 * server/index.js + moduleAccessVerdict()) - diese Abfrage ist die ehrliche
 * UI-Entsprechung dazu, nicht die eigentliche Sperre. Als Funktion statt einer
 * Konstante, weil ein Rechtewechsel ohne Reload ankommt und jedes Re-Render neu
 * fragen soll. Selbes Muster wie readOnly() in public/pages/waste.js.
 */
export function readOnly() {
  return isNavModuleReadOnly('schedule');
}

// canWrite/canEditType tragen jetzt BEIDE Achsen: die Eigentuemer-Pruefung
// (wem gehoert die Zeile) UND das Modul-Nur-lesen-Recht (darf diese Person
// ueberhaupt etwas im Modul schreiben, egal wessen Zeile). Eine zentrale
// Stelle statt eines Extra-`&& !readOnly()` an jeder Aufrufstelle - patternCard(),
// shiftTypeCard(), customFieldRow(), overrideRows() und extraRows() lesen
// beide Funktionen ohnehin schon fuer ihre "gehoert es mir"-Frage.
export const canWrite = (userId) => !readOnly() && (canManageOthers || Number(userId) === Number(currentUserId));

// Ein Schichttyp gehoert dem Haushalt und nicht einer Person: jeder darf einen
// anlegen, aendern und loeschen nur der Ersteller oder ein Admin. Ein Typ, dessen
// Ersteller nicht mehr da ist, traegt `created_by = null` und liegt bei den Admins.
// Ohne diese Pruefung stuenden Formular und Loeschknopf bei jedem - und endeten
// verlaesslich in 403.
export const canEditType = (type) => !readOnly() && (canManageOthers
  || (type?.created_by != null && Number(type.created_by) === Number(currentUserId)));

// Die Spanne im Zeitformat des Nutzers (R23, D11): hier stand sie roh als
// "22:00-06:00", auch wer 12 Stunden eingestellt hat, und anders als dieselbe
// Schicht im Kalender. Jetzt fragen beide utils/date-format.js.
export const clockLabel = (shiftType) => shiftTimeText(shiftType) || t('schedule.allDay');

// DER SATZ DER APP, NIE DER DES SERVERS (#1909). Bis dahin ordnete diese
// Seite drei Texte des Servers an ihrem WORTLAUT einem Satz zu (S-02) und
// zeigte jeden anderen unveraendert - englisch, in jeder Sprache. Jetzt nennt
// der Server den Fall (`reason`, server/routes/schedule.js), und
// utils/friendly-error.js (CASE_MESSAGES) haelt den Satz dazu: "Von nach Bis"
// (#1777), Schichtart noch in Benutzung, Zyklus zu kurz, keine Schichtart
// gewaehlt, und was es inzwischen nicht mehr gibt. Alles andere bekommt den
// allgemeinen Satz.
export function scheduleErrorMessage(error) {
  return errorSentence(error);
}

export function monthKey(dateKey = todayKey()) { return dateKey.slice(0, 7); }

export function shiftMinutes(shiftType) {
  if (!shiftType?.start_time || !shiftType?.end_time) return null;
  const start = clockMinutes(shiftType.start_time);
  let end = clockMinutes(shiftType.end_time);
  if (end <= start) end += MINUTES_PER_DAY;
  return end - start;
}

export function formatHours(minutes) {
  const hours = minutes / 60;
  // Locale-abhaengiges Dezimaltrennzeichen (Komma im Deutschen) statt eines
  // festen toFixed(1) - der geteilte Zahlenformatierer (i18n.js) traegt
  // dieselbe Rundung auf eine Nachkommastelle, faellt aber bei einer ganzen
  // Zahl von selbst auf keine Nachkommastelle zurueck (minimumFractionDigits
  // bleibt bei 0), genau das vorherige "9" statt "9.0".
  const value = getNumberFormat({ maximumFractionDigits: 1 }).format(hours);
  return t('schedule.hoursValue', { value });
}

/** Zeit und Dauer einer Schichtart in einer Zeile ("06:00 - 14:00 · 8 h"); ein 24-h-Dienst nennt seine Dauer selbst, ohne Zeiten steht "ganztaegig". */
export function shiftTimeLine(type) {
  if (!hasClockTimes(type)) return t('schedule.allDay');
  return shiftTimeText(type) + (isFullDayShift(type) ? '' : ' · ' + formatHours(shiftMinutes(type)));
}

/**
 * SCHICHTARTEN NACH TAGESZEIT, GANZTAEGIGES FUER SICH (R20, Re-Critique
 * 2026-10-17 a3 P3). Die Liste kam lexikalisch vom Server: "24 · 24-Stunden",
 * "E · Fruehschicht", "S · Krank", "N · Nachtschicht", "LAB · Praktikum" -
 * Urlaub zwischen Vorlesung und Tagschicht. Jetzt zwei Gruppen: mit Uhrzeit,
 * nach Beginn sortiert (dann Name), und ganztaegig (Urlaub, Krank) nach Name.
 * Pure, damit test:schedule die Ordnung ohne DOM prueft.
 */
export function shiftTypeGroups(types = state.types) {
  const byName = (a, b) => String(a.name ?? '').localeCompare(String(b.name ?? ''));
  const timed = types.filter((type) => type.start_time && type.end_time)
    .sort((a, b) => a.start_time.localeCompare(b.start_time) || byName(a, b));
  const allDay = types.filter((type) => !(type.start_time && type.end_time)).sort(byName);
  return [
    { key: 'timed', label: t('schedule.typesWithTime'), types: timed },
    { key: 'allDay', label: t('schedule.allDay'), types: allDay },
  ].filter((group) => group.types.length);
}

export function typeOptions(selected, includeFree = true) {
  const free = includeFree ? option('', t('schedule.freeDay'), selected == null || selected === '') : '';
  return `${free}${state.types.map((type) => option(type.id, shiftTypeLabel(type), Number(selected) === Number(type.id))).join('')}`;
}

/**
 * Wer als Besitzer:in angeboten wird (#1207): die Haushaltsmitglieder aus
 * GET /schedule/household-members und wer schon einen Plan hat. `state.users`
 * bleibt das Namensverzeichnis fuer bestehende Zeilen - auch Hauspersonal kann
 * einen Plan haben -, angeboten wird daraus aber niemand, der nichts besitzt
 * und kein Mitglied ist. Die Vorauswahl eines NEUEN Formulars (selectedOwner())
 * macht niemanden waehlbar: POST /schedule/patterns lehnt so jemanden ab.
 */
function ownerIds() {
  const ids = new Set((overview.people ?? []).map((person) => Number(person.id)));
  for (const row of [...state.patterns, ...state.overrides, ...state.extras]) ids.add(Number(row.user_id));
  return ids;
}

export function userOptions(selected) {
  const eligible = ownerIds();
  return state.users.filter((user) => eligible.has(Number(user.id)) && (canManageOthers || Number(user.id) === Number(currentUserId))).map((user) => option(user.id, user.display_name || user.username, Number(selected) === Number(user.id))).join('');
}

// Label und Feld gehoeren zusammen: ohne `for`/`id` hoerte ein Screenreader
// in beiden Schichtplan-Dialogen nur "Eingabefeld" (A2 P1-1). Das erste
// beschriftbare Feld des Controls (input ausser hidden, select, textarea)
// bekommt eine fortlaufende id, sofern es keine eigene traegt; die
// Datumsauswahl benennt ihr inneres Feld selbst ueber ihr `label`-Attribut,
// der Symbol-Knopf ueber seinen Text.
let formFieldSeq = 0;

const LABELABLE_CONTROL = /<(input|select|textarea)\b(?![^>]*\stype="hidden")([^>]*)>/;

// DER STERN FOLGT DER PFLICHT (R23, D8, Q1): traegt das Feld `required`, steht
// hinter seinem Label `REQUIRED_MARK` - die Dialoge mischen Pflicht- und
// Kannfelder. Filterzeilen (Statistik-Zeitraum) fragen nichts ab, was man
// vergessen koennte, und schalten ihn mit `{ star: false }` ab.
const REQUIRED_CONTROL = /^\s*<(?:input|select|textarea|yuvomi-datepicker)\b(?![^>]*type="color")[^>]*\srequired\b/;

export function formField(label, control, className = '', { star = true } = {}) {
  let html = control;
  let forAttr = '';
  const match = LABELABLE_CONTROL.exec(control);
  if (match) {
    const own = /\sid="([^"]+)"/.exec(match[2]);
    const id = own ? own[1] : 'schedule-field-' + (++formFieldSeq);
    if (!own) html = control.slice(0, match.index) + '<' + match[1] + ' id="' + id + '"' + control.slice(match.index + 1 + match[1].length);
    forAttr = ' for="' + id + '"';
  }
  const mark = star && REQUIRED_CONTROL.test(control) ? REQUIRED_MARK : '';
  return '<div class="form-field ' + className + '"><label class="form-label"' + forAttr + '>' + esc(label) + mark + '</label>' + html + '</div>';
}

// Die Farbe ist der geteilte Waehler (utils/color-picker.js, Critique R24
// E6): eine radiogroup, also eine Gruppe mit sichtbarem Namen statt eines
// `<label for>` - formField() wuerde sonst das "Eigene"-Feld darin benennen.
export function colorField(value) {
  const labelId = 'schedule-color-label-' + (++formFieldSeq);
  return '<div class="form-field schedule-color-field"><span class="form-label" id="' + labelId + '">' + esc(t('schedule.color')) + '</span>'
    + colorPickerHtml({ name: 'color', value: value ?? SHIFT_COLOR_FALLBACK, labelledBy: labelId }) + '</div>';
}

/* EINE ZEILE JE SCHICHTART, BEARBEITEN IM DIALOG (Entscheidung R17, E1). Bis
 * R17 war jede Schichtart ein Akkordeon mit dem ganzen Formular und zwei
 * "Speichern" (Angaben, eigene Felder). Jetzt dieselbe Zeile wie Ausnahmen und
 * Zusatzschichten darunter: Punkt, Symbol, Name, Uhrzeit, rechts "Bearbeiten"
 * und "Loeschen". Wer die Schichtart nicht aendern darf, liest in der
 * Metazeile, wem sie gehoert. */
/**
 * Bearbeiten und Loeschen einer Listenzeile als EIN Mehr-Knopf (Entscheidung
 * 2026-10-07, utils/row-action.js). Hier standen je Zeile zwei Textkapseln,
 * "Bearbeiten" und ein rot umrandetes "Loeschen" - fuenf Listen, in den
 * Schichtarten sieben rote Rahmen untereinander, und unter 640px eine zweite
 * Zeile nur fuer die zwei Knoepfe. Die Eintraege tragen dieselben
 * data-Attribute wie die Knoepfe vorher; action() liest sie unveraendert.
 */
export function editDeleteMenu({ key, name, edit, remove }) {
  return '<span class="row-actions schedule-row-actions">' + rowMenuHtml({
    id: `schedule-menu-${key}`,
    label: t('common.moreActionsNamed', { name }),
    items: [
      { ...edit, icon: 'pencil', label: t('common.edit') },
      { ...remove, icon: 'trash-2', label: t('schedule.delete'), danger: true },
    ],
  }) + '</span>';
}

/**
 * OHNE eine einzige Schichtart und ohne irgendetwas Geplantes (Re-Critique 2026-09-28, A2 P2-6) zeigt jeder Reiter ausser
 * Einrichten EINEN Leerzustand mit EINEM Weg (zu Einrichten), und der FAB legt dort die fehlende Schichtart an
 * (scheduleFabIntent()): mehrere Leerzustaende mit je einem Anlege-Knopf waeren vier Wege in dieselbe Sackgasse, nur der erste
 * nennte die Vorbedingung. Sobald es eine Schichtart gibt - oder schon etwas geplant ist, etwa ein freier Tag -, kommen die
 * Reiter mit ihrem Inhalt zurueck.
 */
export function planningNeedsShiftTypes() {
  return !state.types.length && !state.patterns.length && !state.overrides.length && !state.extras.length;
}

export function emptyPlanningNeedsTypesState() {
  return emptyStateHTML({
    icon: 'calendar-clock',
    title: t('schedule.planningNeedsTypesTitle'),
    description: t('schedule.planningNeedsTypesDescription'),
    action: { label: t('schedule.goToSetup'), icon: 'arrow-right', tone: 'secondary', attrs: { 'data-action': 'go-to-shift-types' } },
  });
}

// S-07: ohne einen einzigen Schichttyp fuehrt "Schichtplan hinzufuegen" in
// dasselbe Anlege-Formular, dessen Muster-Modus dann nichts zum Waehlen hat
// (typeOptions() liefert nur "Freier Tag") - derselbe Hinweistext wie im
// Anlege-Formular (schedule.noShiftTypesHint, S-02/S-07), hier an die
// Beschreibung angehaengt statt eines zweiten, aehnlich klingenden Schluessels.
export function emptyPatternState() {
  const description = state.types.length
    ? t('schedule.emptyPatternsDescription')
    : `${t('schedule.emptyPatternsDescription')} ${t('schedule.noShiftTypesHint')}`;
  return emptyStateHTML({
    icon: 'calendar-clock',
    title: t('schedule.emptyPatternsTitle'),
    description,
    action: readOnly() ? null : { label: t('schedule.addPattern'), icon: 'plus', tone: 'secondary', attrs: { 'data-action': 'open-create', 'data-view': 'mine' } },
  });
}

export function formData(form) {
  return Object.fromEntries(new FormData(form));
}

export function formValue(form, name, fallback = '') {
  return form.elements?.namedItem(name)?.value || form.querySelector('[name="' + name + '"]')?.value || fallback;
}

// ---------------------------------------------------------------------------
// Bausteine des Schichtplans: die EINE Schichteinheit, Personen-
// scheibe, Tageskopf und die Zaehlung. Alle Reiter benutzen sie, keiner baut
// eine eigene Fassung. Markup + Regeln: schedule.css (`.schedule-shift`).
// ---------------------------------------------------------------------------

const SHIFT_VARIANTS = ['block', 'bar', 'pill', 'tile'];

// Wochentag nach Index (0 = Sonntag, wie Date#getDay). Die Woerterbuchschluessel stehen ausgeschrieben da:
// test:i18n findet nur vollstaendige Schluessel, keine zusammengesetzten.
export const weekdayShortByIndex = (index) => [
  t('calendar.dayShortSunday'), t('calendar.dayShortMonday'), t('calendar.dayShortTuesday'), t('calendar.dayShortWednesday'),
  t('calendar.dayShortThursday'), t('calendar.dayShortFriday'), t('calendar.dayShortSaturday'),
][((index % 7) + 7) % 7];
export const weekdayLongByIndex = (index) => [
  t('calendar.dayLongSunday'), t('calendar.dayLongMonday'), t('calendar.dayLongTuesday'), t('calendar.dayLongWednesday'),
  t('calendar.dayLongThursday'), t('calendar.dayLongFriday'), t('calendar.dayLongSaturday'),
][((index % 7) + 7) % 7];

export const MINUTES_PER_DAY = 24 * 60;

/** Minuten seit Mitternacht aus "HH:MM" (auch "HH:MM:SS"). */
export const clockMinutes = (value) => {
  const [hours, minutes] = String(value).split(':').map(Number);
  return hours * 60 + minutes;
};

export const hasClockTimes = (type) => Boolean(type?.start_time && type?.end_time);

/** Ein 24-Stunden-Dienst: Beginn = Ende (1440 Minuten, keine Nachtschicht). */
export const isFullDayShift = (type) => hasClockTimes(type) && type.start_time === type.end_time;

/**
 * Eine Nachtschicht: sie geht ueber Mitternacht HINAUS - das Ende liegt vor dem
 * Beginn UND nach 00:00. Eine Spaetschicht 14:00-00:00 endet an Mitternacht und
 * ist keine; ein 24-h-Dienst (Beginn = Ende) ebenso wenig.
 */
export const isNightShift = (type) => hasClockTimes(type) && type.end_time < type.start_time && type.end_time !== '00:00';

/** Das Kuerzel einer Schichtart, ersatzweise der erste Buchstabe ihres Namens. */
export function shiftCode(type) {
  const code = String(type?.short_code ?? '').trim();
  return code || String(type?.name ?? '').trim().slice(0, 1).toUpperCase() || '?';
}

/**
 * Die EINE Schichteinheit - der Ereignisblock des Kalenders (Vollton-Kante,
 * `--tint-surface`-Flaeche, Tinte aus der Nutzerfarbe). `variant`:
 *   'block' Kuerzel + dichte Zeit ("6-14", Raster/Kalenderzelle, hochkant)
 *   'bar'   Kuerzel + Name + Zeitspanne (Zeile, Hero)
 *   'pill'  Kuerzel + Name (Legende, Chip)
 *   'tile'  nur das Kuerzel (Wochenstreifen, Matrix)
 * `plan`: stammt aus dem Rhythmus, nicht fuer den Tag eingetragen - zurueck-
 * genommen (gestrichelte Kante, Waschung), nie per opacity. `free`: ein freier
 * Tag ohne Schichtart ("-"). Der Name der Schichtart wird maskiert.
 */
/**
 * Der sichtbare Name eines Eintrags aus seinen Feldern: der ERSTE Wert (in der Reihenfolge der Felder) eines Feldes, das an der
 * Schichtart haengt, "im Kalender zeigen" traegt und fuer diesen Eintrag ausgefuellt ist - bei einem Stundenplan das Fach statt der
 * Stundennummer. '' ohne einen. Der EINE Ort dieser Regel (shiftUnitHtml und alle Beschriftungen fragen ihn).
 */
export function overlayLabel(type, values = {}) {
  const fields = (type?.fields ?? []).filter((field) => field.show_in_overlay).sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  for (const field of fields) {
    const value = String(values?.[field.id] ?? '').trim();
    if (value) return value;
  }
  return '';
}

export function shiftUnitHtml(type, { variant = 'bar', plan = false, free = false, values = null } = {}) {
  const kind = SHIFT_VARIANTS.includes(variant) ? variant : 'bar';
  const planClass = plan ? ' schedule-shift--plan' : '';
  if (free || !type) {
    const label = t('schedule.freeDay');
    return '<span class="schedule-shift schedule-shift--' + kind + ' schedule-shift--free' + planClass + '" title="' + esc(label) + '">'
      + '<span class="schedule-shift__code">\u2013</span>'
      + (kind === 'tile' || kind === 'block' ? '<span class="sr-only">' + esc(label) + '</span>' : '<span class="schedule-shift__name">' + esc(label) + '</span>')
      + '</span>';
  }
  const timed = hasClockTimes(type);
  const span = timed ? shiftTimeText(type) : t('schedule.allDay');
  const code = '<span class="schedule-shift__code">' + esc(shiftCode(type)) + '</span>';
  const name = '<span class="schedule-shift__name">' + esc(type.name ?? '') + '</span>';
  // Das Kuerzel steht nur, wo es etwas sagt, was der Name nicht schon sagt ("24" vor
  // "24-Stunden-Schicht" doppelt ihn, shift-label.js) - Kachel und Block tragen es immer.
  // Ein Wert aus einem "im Kalender zeigen"-Feld (das Fach) ersetzt den Namen; das Kuerzel bleibt dann immer stehen.
  const label = overlayLabel(type, values);
  const lead = label || shortCodeAddsToName(shiftCode(type), type.name) ? code : '';
  const shown = label ? '<span class="schedule-shift__name schedule-shift__name--subject">' + esc(label) + '</span>' : name;
  let inner;
  if (kind === 'tile') inner = code + '<span class="sr-only">' + esc((type.name ?? '') + (label ? ', ' + label : '')) + '</span>';
  else if (kind === 'block') inner = code + (label ? '<span class="schedule-shift__label">' + esc(label) + '</span>' : '') + '<span class="schedule-shift__time">' + esc(shiftTimeShortText(type)) + '</span>';
  else if (kind === 'pill') inner = lead + shown;
  else inner = lead + '<span class="schedule-shift__text">' + shown + '<span class="schedule-shift__time">' + esc(span) + '</span></span>';
  return '<span class="schedule-shift schedule-shift--' + kind + planClass + (timed ? '' : ' schedule-shift--allday') + '"'
    + ' style="--shift-color:' + esc(safeHexColor(type.color, SHIFT_COLOR_FALLBACK)) + '" title="' + esc((type.name ?? '') + (label ? ' \u00b7 ' + label : '') + ' \u00b7 ' + span) + '">' + inner + '</span>';
}

/**
 * Die Scheibe einer Person: Foto oder Initialen auf ihrer Farbe - dieselbe wie
 * in den Personenfiltern (components/user-multi-select.js). `person` traegt
 * `display_name`, `avatar_color`, `avatar_data` (Haushaltsmitglieder) oder
 * `color`.
 */
export function personDiscHtml(person, { size = 24 } = {}) {
  if (!person) return '';
  return renderAvatarStack([{ ...person, display_name: person.display_name || person.username || '', color: person.avatar_color ?? person.color }], { size, maxVisible: 1 });
}

/**
 * Der Kopf eines Tages: kurzer Wochentag und Ziffer, heute als Akzentkreis auf
 * der Ziffer (der Tageskopf des Kalenders, utils/time-grid.js). `attrs` wie dort
 * (Rolle, data-action).
 */
export function dayHeadHtml(dateKey, { today = todayKey(), className = '', attrs = {} } = {}) {
  const date = parseLocalDateKey(dateKey);
  return timeGridDayHeadHtml({
    dayName: weekdayShortByIndex(date.getDay()),
    dayNum: dayNumberText(date.getDate()),
    isToday: dateKey === today,
    className,
    attrs,
  });
}

/**
 * Zaehlt Eintraege (`GET /schedule/entries`: `{ date_key, shift_type }`) in
 * einem Durchgang - Grundlage von Monatsbericht, Haushaltsvergleich und
 * Monats-Editor.
 *   minutes, hours  Summe der Dauer (24-h-Dienst = 1440 Minuten)
 *   shifts          Schichten MIT Uhrzeiten
 *   nights          Nachtschichten (ueber Mitternacht hinaus, isNightShift) - weder ein
 *                   24-h-Dienst noch eine Spaetschicht bis 00:00
 *   full24          24-h-Dienste (Beginn = Ende)
 *   weekends        Schichten mit Uhrzeiten an einem Samstag oder Sonntag (Starttag;
 *                   bewusst fest Sa/So, nicht der Wochenbeginn des Haushalts)
 *   otherDays       Tage mit einer Schichtart ohne Uhrzeiten (Urlaub, krank, ...)
 *   perType         je Schichtart `{ type, count, minutes, hours }`, haeufigste zuerst
 *   freeDays        Eintraege ohne Schichtart (freie Tage)
 */
export function tally(entries) {
  const result = { minutes: 0, hours: 0, shifts: 0, nights: 0, full24: 0, weekends: 0, otherDays: 0, freeDays: 0, perType: [] };
  const byType = new Map();
  for (const entry of entries ?? []) {
    const type = entry?.shift_type;
    if (!type) { result.freeDays += 1; continue; }
    const id = Number(type.id);
    const item = byType.get(id) ?? { type, count: 0, minutes: 0, hours: 0 };
    item.count += 1;
    byType.set(id, item);
    if (!hasClockTimes(type)) { result.otherDays += 1; continue; }
    const minutes = shiftMinutes(type);
    item.minutes += minutes;
    result.minutes += minutes;
    result.shifts += 1;
    if (isFullDayShift(type)) result.full24 += 1;
    else if (isNightShift(type)) result.nights += 1;
    const weekday = parseLocalDateKey(entry.date_key).getDay();
    if (weekday === 0 || weekday === 6) result.weekends += 1;
  }
  result.hours = result.minutes / 60;
  result.perType = [...byType.values()]
    .map((item) => ({ ...item, hours: item.minutes / 60 }))
    .sort((a, b) => b.count - a.count || String(a.type.name ?? '').localeCompare(String(b.type.name ?? '')));
  return result;
}

// Ein Absenden zur Zeit je Formular: der Modal-Knopf sperrt nur einen Frame, und Enter ruft ihn ueber `click()` an der
// Sperre vorbei - zwei Rotationen, Schichtarten oder Zusatzschichten waren die Folge. Gesperrt wird fuer die Dauer des Aufrufs
// (Eingabe und Doppelklick), der Absenden-Knopf steht in dieser Zeit still.
const submitting = new WeakSet();

/** Ruft `save(event)` hoechstens einmal gleichzeitig je Formular; `event.currentTarget` ist das Formular. */
export async function submitOnce(event, save) {
  const form = event.currentTarget;
  if (form && typeof form === 'object') {
    if (submitting.has(form)) { event.preventDefault?.(); return undefined; }
    submitting.add(form);
  }
  const buttons = [...(form?.querySelectorAll?.('[type="submit"]') ?? []), ...(form?.id ? document.querySelectorAll('[type="submit"][form="' + form.id + '"]') : [])];
  buttons.forEach((button) => { button.disabled = true; });
  try {
    return await save(event);
  } finally {
    if (form && typeof form === 'object') submitting.delete(form);
    buttons.forEach((button) => { button.disabled = false; });
  }
}

/**
 * Die Feldwerte, die zur Schichtart noch gehoeren: ein abgehaengtes Feld laesst seine Werte stehen, und der Server lehnt jeden
 * Schreibvorgang mit "field N is not attached" ab, der sie zurueckschickt (Undo, Rotation speichern).
 */
export function attachedFieldValues(typeId, values = {}, types = state.types) {
  const type = types.find((item) => Number(item.id) === Number(typeId));
  const allowed = new Set((type?.fields ?? []).map((field) => String(field.id)));
  return Object.fromEntries(Object.entries(values ?? {}).filter(([fieldId]) => allowed.has(String(fieldId))));
}

/**
 * EINE Regel fuer "hat frei" (Haushalt: Zeile "Frei" im Raster, freie Leiste; Statistik: gemeinsam freie Tage): eine Person hat am
 * Tag D frei, wenn D keinen Eintrag mit Schichtart hat (gar keinen oder nur "freier Tag") UND keine Nacht- oder 24-h-Schicht von
 * D-1 in D hineinreicht. Ganztaegiges ohne Uhrzeit (Urlaub, krank) ist NICHT frei: es steht mit eigenem Kuerzel im Plan. Das ist
 * der Begriff von `tally().freeDays` plus die Fortsetzung.
 * `dayEntries` und `previousEntries` sind die Eintraege DIESER Person an D und an D-1.
 */
export function isOffDay(dayEntries = [], previousEntries = []) {
  if (dayEntries.some((entry) => entry.shift_type)) return false;
  return continuesInto(previousEntries).length === 0;
}

/** Was von GESTERN in diesen Tag hineinreicht: Nachtschicht (ueber Mitternacht HINAUS) und 24-h-Dienst. Die Regel von Mein Plan, Tagesblatt und Haushalt. */
export const continuesInto = (previousEntries = []) => previousEntries.filter((entry) => entry.shift_type && (isNightShift(entry.shift_type) || isFullDayShift(entry.shift_type)));

/** "bis 08:00": das Ende einer fortgesetzten Schicht, in der Zeiteinstellung des Nutzers. */
export const untilText = (entry) => t('schedule.mine.until', { time: clockText(entry.shift_type.end_time, { suffix: false }) });

// ---------------------------------------------------------------------------
// "Heute auf einen Blick": der Zustand eines Eintrags gegen die Uhr, der Titel und die Spanne eines Tages. EIN Ort fuer Haushalt
// "Heute", die Wochenliste von Mein Plan und die Startseiten-Kachel.
// ---------------------------------------------------------------------------

const hhmm = (minutes) => `${String(Math.floor(minutes / 60) % 24).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** Fruehester Beginn und spaetestes Ende (Beginn + Dauer, ueber 1440 hinaus am Folgetag) der Eintraege mit Uhrzeit, in Minuten; null ohne. */
function entriesSpan(list) {
  const timed = list.filter((entry) => hasClockTimes(entry.shift_type));
  if (!timed.length) return null;
  return {
    start: Math.min(...timed.map((entry) => clockMinutes(entry.shift_type.start_time))),
    end: Math.max(...timed.map((entry) => clockMinutes(entry.shift_type.start_time) + shiftMinutes(entry.shift_type))),
  };
}

/** "8-13:20" - die dichte Spanne eines Tages mit mehreren Eintraegen; ab 24 h mit dem echten Ende, am Folgetag mit "+1" (06-14 plus Nacht 22-08). */
export function compactSpanText(list) {
  const span = entriesSpan(list);
  if (!span) return '';
  const text = shiftTimeShortText({ start_time: hhmm(span.start), end_time: hhmm(span.end) });
  return span.end > MINUTES_PER_DAY && span.end % MINUTES_PER_DAY > span.start ? text + NEXT_DAY_MARK : text;
}

/** "08:00 - 13:20" in der Zeitform des Nutzers (Zusammenfassung einer Person); '' ohne Uhrzeit. */
export function longSpanText(list) {
  const span = entriesSpan(list);
  return span ? shiftTimeText({ start_time: hhmm(span.start), end_time: hhmm(span.end) }) : '';
}

/**
 * Der Zustand eines Eintrags gegen die Uhr, in Minuten seit Mitternacht des angesehenen Tages: `past`, `now`, `next` oder `allday`
 * (ohne Uhrzeit). `cont`: der Eintrag kam von GESTERN (Nachtschicht, 24-h-Dienst, `continuesInto`) und laeuft heute bis zu seinem
 * Ende - bis dahin ist er "jetzt". Eine Nachtschicht von heute laeuft bis Mitternacht, danach gehoert sie dem Folgetag.
 */
export function entryClockState(entry, { nowMinutes, cont = false }) {
  const type = entry.shift_type;
  if (!hasClockTimes(type)) return 'allday';
  if (cont) return nowMinutes < clockMinutes(type.end_time) ? 'now' : 'past';
  const start = clockMinutes(type.start_time);
  const end = Math.min(start + shiftMinutes(type), MINUTES_PER_DAY);
  if (nowMinutes >= end) return 'past';
  return nowMinutes >= start ? 'now' : 'next';
}

/**
 * Die Zeilen EINER Person an EINEM Tag: was von gestern hereinreicht (`cont`) zuerst, dann die Eintraege nach Beginn (ohne Uhrzeit vor
 * den anderen); ein Frei-Marker (ohne Schichtart) ist keine Zeile. `nowMinutes === null` (ein anderer Tag als heute): Zustand `plain`.
 */
export function dayRows(entries = [], previous = [], { nowMinutes = null } = {}) {
  const startOf = (row) => (row.cont ? -2 : hasClockTimes(row.entry.shift_type) ? clockMinutes(row.entry.shift_type.start_time) : -1);
  return [
    ...continuesInto(previous).map((entry) => ({ entry, cont: true })),
    ...entries.filter((entry) => entry.shift_type).map((entry) => ({ entry, cont: false })),
  ]
    .sort((a, b) => startOf(a) - startOf(b))
    .map((row) => ({ ...row, state: nowMinutes === null ? 'plain' : entryClockState(row.entry, { nowMinutes, cont: row.cont }) }));
}

/** Was bei der Person JETZT los ist: `now` (mit `current` und dem naechsten), `allday`, `next`, `done` (alles vorbei) oder `free`. */
export function personNow(rows) {
  const next = rows.find((row) => row.state === 'next') ?? null;
  const current = rows.find((row) => row.state === 'now');
  if (current) return { kind: 'now', current, next };
  const allday = rows.find((row) => row.state === 'allday');
  if (allday) return { kind: 'allday', current: allday, next };
  if (next) return { kind: 'next', current: null, next };
  return { kind: rows.length ? 'done' : 'free', current: null, next: null };
}

/** Die Werte der Felder eines Eintrags in Feldreihenfolge (leere fallen weg). */
function fieldValueList(entry) {
  return (entry.shift_type?.fields ?? []).slice().sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    .map((field) => String(entry.field_values?.[field.id] ?? '').trim()).filter(Boolean);
}

/**
 * Der Titel eines Eintrags in Listen: an einem Tag mit mehreren Eintraegen der erste Wert eines Anzeigefelds (das Fach, `overlayLabel`),
 * sonst der Name der Schichtart. `several`: der Tag der Person traegt mehrere Zeilen.
 */
export function rowTitle(entry, several) {
  return (several && overlayLabel(entry.shift_type, entry.field_values)) || (entry.shift_type?.name ?? '');
}

/** Die uebrigen Feldwerte ("R12", "3B") - bei einem Fach als Titel ohne das Fach selbst - als Text fuer die Meta-Zeile. */
export function rowMeta(entry, several) {
  const used = several ? overlayLabel(entry.shift_type, entry.field_values) : '';
  return fieldValueList(entry).filter((value) => value !== used).join(' \u00b7 ');
}

/**
 * Die Worte der "Jetzt"-Zeile einer Person (Haushalt "Heute", Startseiten-Kachel): `kind`, `lead` ("Jetzt", "ab 10:00", "Fuer heute fertig",
 * "frei"), `title`, `meta`, `trail` ("bis 10:40") und `then` ("danach Englisch"). `rows` sind die Zeilen der Person (dayRows).
 */
export function personNowText(rows) {
  const now = personNow(rows);
  const several = rows.length > 1;
  const clock = (value) => clockText(value, { suffix: false });
  const words = (row) => ({ title: rowTitle(row.entry, several), meta: rowMeta(row.entry, several) });
  const none = { title: '', meta: '', trail: '', then: '' };
  if (now.kind === 'now' || now.kind === 'allday') {
    const type = now.current.entry.shift_type;
    return {
      kind: now.kind, lead: now.kind === 'now' ? t('schedule.today.now') : '', ...words(now.current), then: now.next ? t('schedule.today.then', { title: rowTitle(now.next.entry, several) }) : '',
      trail: hasClockTimes(type) ? t('schedule.mine.until', { time: clock(type.end_time) }) : t('schedule.allDay'),
    };
  }
  if (now.kind === 'next') return { ...none, kind: 'next', lead: t('schedule.today.from', { time: clock(now.next.entry.shift_type.start_time) }), ...words(now.next) };
  if (now.kind === 'done') return { ...none, kind: 'done', lead: t('schedule.today.done') };
  return { ...none, kind: 'free', lead: t('schedule.today.freeShort') };
}
