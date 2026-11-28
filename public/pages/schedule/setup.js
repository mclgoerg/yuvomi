import { t } from '/i18n.js';
import { esc } from '/utils/html.js';
import { api } from '/api.js';
import { shiftTypeLabel } from '/utils/shift-label.js';
import { dateText, weekdayShort } from '/utils/date-format.js';
import { addLocalDays } from '/utils/date.js';
import { safeHexColor } from '/utils/color.js';
import { confirmModal } from '/components/modal.js';
import { emptyStateHTML } from '/utils/empty-state.js';
import { rowActionHtml } from '/utils/row-action.js';
import { reloadAfterSave } from '/utils/reload-after-save.js';
import { canEditType, activeView, canWrite, clockLabel, deleteUnlessGone, editDeleteMenu, formatHours, isFullDayShift, monthKey, openDialog, option, personDiscHtml, readOnly, renderSchedulePage, requestReload, shiftMinutes, shiftUnitHtml, state, userName } from '/pages/schedule/shared.js';
import { patternDaysByPosition } from '/pages/schedule/rotation.js';

// ZWEISPALTIG: Teil der vollbreiten Schedule-Seite (pages/schedule.js) - ihre
// Zeilenlisten tragen deren Kopf und Bedienzeilen, kein eigenes Lesemass.

// Schichtfarben sind NUTZERFARBEN (freier Waehler im Formular); die Presets
// sind nur Startwerte. Eine Grenze gilt trotzdem: keine davon darf die STIMME
// imitieren. „Spaet" trug #7C3AED - eine Ziffer neben der Marke #6C3AED - und
// der Waehler-Default war die Marke selbst: eine Schicht im Quasi-Markenviolett
// liest sich im Kalender als Systemzustand statt als Inhalt (Eine-Stimme-Regel;
// Critique 2026-08-27 + Detektor design-system-color). Jetzt Magenta fuer die
// Abendschicht, und neue Typen starten auf dem Fruehschicht-Cyan.
// SEIT R14 (Re-Critique 2026-09-28, P9) stammt JEDER Preset-Ton aus der EINEN
// Startpalette `USER_COLORS` (utils/color.js), die in Light UND Dark >= 3:1 auf
// der Kartenflaeche haelt - die alten 700-900er Toene waren nur gegen Weiss
// gewaehlt und fielen im Dark unter 2:1 (Nacht, Pruefung, Urlaub und Labor
// sahen gleich aus). Nur Startwerte: angelegte Schichtarten behalten ihre Farbe.
// test-schedule.js prueft jedes Farbliteral dieser Datei gegen die Palette.
// `vacation`/`sick` tragen bewusst KEINE Uhrzeiten (start_time/end_time bleiben
// beide NULL - der CHECK der Tabelle verlangt genau das paarweise): sie sind
// keine Arbeitsschicht, sondern ein Tages-ETIKETT ohne Dauer. Das Datenmodell
// erlaubt das schon seit Migration 165 (ein Schichttyp ohne Zeiten rendert als
// "ganztaegig", clockLabel() oben), nur bot bisher nichts diesen Weg an - eine
// Ausnahme liess sich nur ueber "Freier Tag" (kein Typ) oder eine echte Schicht
// abbilden, nichts dazwischen. Eigene Farben ausserhalb der fuenf Arbeits-Presets:
// Blaugrau fuer Urlaub (Abwesenheit, keine Dringlichkeit), Rot fuer krank
// (der einzige Rot-Ton unter den Presets).
// Absenz ist kontextunabhaengig - ob Arbeit, Schule oder Uni, es braucht immer
// einen Weg, einen Tag als "nicht da" zu kennzeichnen. Deshalb an jede
// Vorlage angehaengt statt dreifach dupliziert.
const SHARED_PRESETS = Object.freeze([
  { key: 'vacation', shortCode: 'V', startTime: null, endTime: null, color: '#78808C', icon: 'tree-palm' },
  { key: 'sick', shortCode: 'S', startTime: null, endTime: null, color: '#EF4444', icon: 'thermometer' },
]);

// Drei Vorlagen statt einer einzigen festen Liste - derselbe Quickstart-Weg
// (vormals nur Arbeitsschichten) deckt jetzt auch Schule und Universitaet ab.
// Die Zeiten sind Startwerte zum Anpassen, keine Behauptung universeller
// Richtigkeit - dieselbe Haltung wie die bestehenden Arbeits-Presets schon
// immer hatten ("Fruehschicht" 06-14 Uhr passt auch nicht jedem Betrieb).
export const PRESET_TEMPLATES = Object.freeze({
  work: Object.freeze([
    { key: 'early', shortCode: 'E', startTime: '06:00', endTime: '14:00', color: '#0891B2', icon: 'sunrise' },
    { key: 'late', shortCode: 'L', startTime: '14:00', endTime: '22:00', color: '#D946EF', icon: 'sunset' },
    { key: 'night', shortCode: 'N', startTime: '22:00', endTime: '06:00', color: '#3B82F6', icon: 'moon' },
    { key: 'day', shortCode: 'D', startTime: '08:00', endTime: '16:00', color: '#16A34A', icon: 'sun' },
    { key: 'fullDay', shortCode: '24', startTime: '10:00', endTime: '10:00', color: '#D97706', icon: 'clock' },
    ...SHARED_PRESETS,
  ]),
  school: Object.freeze([
    { key: 'period1', shortCode: 'P1', startTime: '08:00', endTime: '08:45', color: '#3B82F6', icon: 'book-open' },
    { key: 'period2', shortCode: 'P2', startTime: '08:55', endTime: '09:40', color: '#059669', icon: 'book-open' },
    { key: 'period3', shortCode: 'P3', startTime: '09:55', endTime: '10:40', color: '#EA580C', icon: 'book-open' },
    { key: 'period4', shortCode: 'P4', startTime: '10:50', endTime: '11:35', color: '#EC4899', icon: 'book-open' },
    { key: 'exam', shortCode: 'EX', startTime: '09:00', endTime: '11:00', color: '#D97706', icon: 'file-text' },
    ...SHARED_PRESETS,
  ]),
  university: Object.freeze([
    { key: 'lecture', shortCode: 'VL', startTime: '09:00', endTime: '10:30', color: '#3B82F6', icon: 'presentation' },
    { key: 'seminar', shortCode: 'SE', startTime: '10:45', endTime: '12:15', color: '#059669', icon: 'users' },
    { key: 'lab', shortCode: 'LAB', startTime: '13:00', endTime: '15:00', color: '#16A34A', icon: 'flask-conical' },
    { key: 'exam', shortCode: 'EX', startTime: '09:00', endTime: '11:00', color: '#D97706', icon: 'file-text' },
    ...SHARED_PRESETS,
  ]),
});

// Fuer den EINZEL-Vorlagen-Waehler im "Schichtart erstellen"-Formular
// (shiftPresetOptions()/applyShiftPreset() weiter unten) - der darf aus JEDER
// Vorlage waehlen, nicht nur aus Arbeit, unabhaengig davon, welche Vorlage
// zuletzt per Quickstart lief. Ein Map-Umweg entdoppelt exam/vacation/sick,
// die in mehreren Vorlagen mit identischen Werten auftauchen.
export const ALL_PRESETS = Object.freeze([...new Map(
  [...PRESET_TEMPLATES.work, ...PRESET_TEMPLATES.school, ...PRESET_TEMPLATES.university].map((preset) => [preset.key, preset]),
).values()]);

// DER KURZCODE SPRICHT DIE SPRACHE DES HAUSHALTS (R20, Re-Critique 2026-10-17
// a3 P2-3). `shortCode` oben ist der englische Stand ("E", "L", "S"), und er
// stand so in jeder Sprache: "S · Krank" neben "L · Spätschicht". Der Code
// kommt jetzt aus `schedule.presetCodes.<key>` (in jeder Vorlage eindeutig,
// test:schedule prueft das je Locale); Stunden heissen ueberall 1-4 und die
// 24-Stunden-Schicht "24" - Ziffern brauchen keine Uebersetzung. Gespeichert
// wird der Code beim Anlegen; bestehende Schichtarten behalten ihren.
export const NUMERIC_PRESET_CODES = Object.freeze({ period1: '1', period2: '2', period3: '3', period4: '4', fullDay: '24' });

export function presetShortCode(preset) {
  if (NUMERIC_PRESET_CODES[preset.key]) return NUMERIC_PRESET_CODES[preset.key];
  const key = `schedule.presetCodes.${preset.key}`;
  const code = t(key);
  return code && code !== key ? code : preset.shortCode;
}

/**
 * Hat der Haushalt diese Vorlage schon? Ja bei ihrem Code von heute, dem
 * englischen von frueher (vor R20 angelegt), ihrem Namen in der eigenen
 * Sprache - ODER Symbol und Farbe der Vorlage. Code und Name allein reichen
 * nicht, weil die Vorlage beide in der Sprache dessen anlegt, der getippt hat:
 * eine deutsche "Frühschicht" mit Code F traf weder das englische E noch
 * "Early shift", und "Arbeit" legte sie ein zweites Mal an (Codex-Review
 * PR #2053, dasselbe Muster wie die Abfallvorlagen in pages/waste.js). Symbol
 * und Farbe schreibt die Vorlage in jeder Sprache gleich, und kein Paar steht
 * in zwei Vorlagen (test:schedule).
 */
export function presetAlreadyThere(preset, types = state.types) {
  const codes = new Set(types.map((type) => type.short_code));
  const names = new Set(types.map((type) => String(type.name ?? '').trim().toLowerCase()));
  const looks = new Set(types.map((type) => `${type.icon ?? ''}|${String(type.color ?? '').toUpperCase()}`));
  return codes.has(presetShortCode(preset)) || codes.has(preset.shortCode)
    || names.has(shiftPresetLabel(preset.key).trim().toLowerCase())
    || looks.has(`${preset.icon}|${preset.color.toUpperCase()}`);
}

// Welche Vorlagen ueberhaupt als Knopf angeboten werden, ist selbst haushalt-
// weit konfigurierbar (server/routes/preferences.js#schedule_hidden_templates,
// Settings > Module > Optionen) - ein Haushalt, der nur Arbeit braucht, muss
// nicht dauerhaft Schule/Uni-Knoepfe sehen. `PRESET_TEMPLATES` selbst bleibt
// unveraendert (die Vorlagen existieren weiter, nur ihr Einstiegsknopf kann
// fehlen); bereits angelegte Schichtarten sind davon ohnehin unberuehrt.
const QUICKSTART_TEMPLATES = [['work', 'schedule.templateWork'], ['school', 'schedule.templateSchool'], ['university', 'schedule.templateUniversity']];

function visibleQuickstartTemplates() {
  const hidden = new Set(state.hiddenTemplates ?? []);
  return QUICKSTART_TEMPLATES.filter(([key]) => !hidden.has(key));
}

export function shiftPresetLabel(key) {
  const labels = {
    early: t('schedule.presets.early'),
    late: t('schedule.presets.late'),
    night: t('schedule.presets.night'),
    day: t('schedule.presets.day'),
    fullDay: t('schedule.presets.fullDay'),
    vacation: t('schedule.presets.vacation'),
    sick: t('schedule.presets.sick'),
    period1: t('schedule.presets.period1'),
    period2: t('schedule.presets.period2'),
    period3: t('schedule.presets.period3'),
    period4: t('schedule.presets.period4'),
    exam: t('schedule.presets.exam'),
    lecture: t('schedule.presets.lecture'),
    seminar: t('schedule.presets.seminar'),
    lab: t('schedule.presets.lab'),
  };
  return labels[key] ?? '';
}

// S-22 (UX-Audit): 15 Presets in einer einzigen flachen Liste liessen sich
// nur am Namen erkennen, aus welcher Vorlage sie stammen ("Periode 2" neben
// "Vorlesung" neben "Fruehschicht"). Optgroups je Vorlage - dieselben drei,
// die auch die Schnellstart-Knoepfe zeigen, plus eine gemeinsame Gruppe fuer
// die vorlagenuebergreifenden Presets (Urlaub/Krank/Klausur, ueberall
// identisch). Respektiert dieselbe Haushalts-Einstellung wie die Knoepfe
// (visibleQuickstartTemplates()) - ein Haushalt, der nur "Arbeit" braucht,
// sieht hier ebenso wenig Schule/Uni-Eintraege.
function shiftPresetOptgroups() {
  const shared = new Set(SHARED_PRESETS.map((preset) => preset.key));
  shared.add('exam'); // identisch in Schule/Uni, eine gemeinsame Gruppe statt zwei Dopplungen.
  const visible = new Set(visibleQuickstartTemplates().map(([key]) => key));
  const groups = [];
  for (const [templateKey, labelKey] of QUICKSTART_TEMPLATES) {
    if (!visible.has(templateKey)) continue;
    const presets = PRESET_TEMPLATES[templateKey].filter((preset) => !shared.has(preset.key));
    if (presets.length) groups.push({ label: t(labelKey), presets });
  }
  const sharedPresets = ALL_PRESETS.filter((preset) => shared.has(preset.key));
  if (sharedPresets.length) groups.push({ label: t('schedule.presetShared'), presets: sharedPresets });
  return groups;
}

export function shiftPresetOptions() {
  const groupsHtml = shiftPresetOptgroups().map((group) => '<optgroup label="' + esc(group.label) + '">'
    + group.presets.map((preset) => option(preset.key, shiftPresetLabel(preset.key))).join('')
    + '</optgroup>').join('');
  return option('', t('schedule.presetCustom'), true) + groupsHtml;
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

// DIE TAGESKARTE (Einrichten, Entwurf "Day map"): jede Schichtart als Zeile mit
// einem Lineal ueber 0-24 Uhr - Beginn, Ende und Dauer lesen sich als Balken, ein
// Nachtdienst laeuft ueber Mitternacht, ein 24-h-Dienst fuellt das ganze Lineal.
const DAY_MINUTES = 24 * 60;
const AXIS_HOURS = [0, 3, 6, 9, 12, 15, 18, 21, 24];

const toMinutes = (value) => {
  const [hours, minutes] = String(value).split(':').map(Number);
  return hours * 60 + minutes;
};

/**
 * Pure: die Balken einer Schichtart auf dem 0-24-Uhr-Lineal, in Prozent. Eine
 * Schicht ueber Mitternacht (22-06) liefert ZWEI Stuecke, ein 24-h-Dienst
 * (Beginn = Ende) EINS ueber die volle Breite, eine Schichtart ohne Uhrzeiten
 * keines (sie hat kein Lineal, nur den Ganztags-Balken).
 */
export function rulerSegments(type) {
  if (!type?.start_time || !type?.end_time) return [];
  const duration = shiftMinutes(type);
  const start = toMinutes(type.start_time);
  const parts = duration >= DAY_MINUTES ? [[0, DAY_MINUTES]]
    : start + duration > DAY_MINUTES ? [[start, DAY_MINUTES], [0, start + duration - DAY_MINUTES]]
      : [[start, start + duration]];
  return parts.map(([from, to]) => ({ left: (from / DAY_MINUTES) * 100, width: ((to - from) / DAY_MINUTES) * 100 }));
}

const percent = (value) => `${Math.round(value * 1000) / 1000}%`;

function rulerHtml(type) {
  const color = 'style="--shift-color:' + esc(safeHexColor(type.color)) + '"';
  const segments = rulerSegments(type);
  if (!segments.length) return '<span class="setup-ruler setup-ruler--allday" aria-hidden="true" ' + color + '></span>';
  return '<span class="setup-ruler" aria-hidden="true" ' + color + '><span class="setup-ruler__track">'
    + segments.map((segment) => '<span class="setup-ruler__seg" style="left:' + percent(segment.left) + ';width:' + percent(segment.width) + '"></span>').join('')
    + '</span></span>';
}

function axisHtml() {
  return '<div class="setup-map__axis" aria-hidden="true"><span></span><span></span><span class="setup-map__ticks">'
    + AXIS_HOURS.map((hour) => '<span style="left:' + percent((hour / 24) * 100) + '">' + String(hour).padStart(2, '0') + '</span>').join('')
    + '</span><span></span></div>';
}

// "N× diesen Monat": die Nutzung des laufenden Monats im ganzen Haushalt
// (loadUsage()); ohne geladene Zahlen oder bei 0 steht nichts da.
let usage = null;
let usageRequestId = 0;

export const typeUsage = (type) => usage?.get(Number(type.id)) ?? 0;

/** Pure: Eintraege (`GET /schedule/entries`) je Schichtart zaehlen. */
export function countUsage(entries) {
  const counts = new Map();
  for (const entry of entries ?? []) {
    const id = entry?.shift_type?.id;
    if (id == null) continue;
    counts.set(Number(id), (counts.get(Number(id)) ?? 0) + 1);
  }
  return counts;
}

function monthBounds(month) {
  const [year, value] = month.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, value, 0)).getUTCDate();
  return { from: month + '-01', to: month + '-' + String(lastDay).padStart(2, '0') };
}

async function loadUsage() {
  const requestId = ++usageRequestId;
  if (!state.types.length) { usage = null; return; }
  const { from, to } = monthBounds(monthKey());
  try {
    const result = await api.get(`/schedule/entries?from=${from}&to=${to}`);
    if (requestId === usageRequestId) usage = countUsage(result.data?.entries);
  } catch {
    // Die Zahlen sind eine Zugabe: ohne sie bleibt die Liste, wie sie ist.
    if (requestId === usageRequestId) usage = null;
  }
}

export function shiftTypeListHtml(types = state.types) {
  const groups = shiftTypeGroups(types);
  // Titel stehen auf der Buehne (die Gruppen "Mit Uhrzeit" / "Ganztaegig"); eine
  // Gruppe allein braucht keinen.
  const lone = groups.length === 1;
  return '<div class="setup-map">' + axisHtml() + groups.map((group) => '<div class="schedule-type-group" data-type-group="' + group.key + '">'
    + (lone ? '' : '<h3 class="schedule-type-group__title">' + esc(group.label) + '</h3>')
    + '<div class="row-carrier">' + group.types.map(shiftTypeRow).join('') + '</div></div>').join('') + '</div>';
}

/** Pure: die Metazeile einer Schichtart - Uhrzeit, Dauer, Nutzung, Besitzer. */
export function shiftTypeMeta(type, { used = 0, owner = '' } = {}) {
  const minutes = shiftMinutes(type);
  return [
    clockLabel(type),
    // Ein 24-h-Dienst nennt seine Dauer schon in der Zeitspanne ("... +1 · 24 h").
    minutes && !isFullDayShift(type) ? formatHours(minutes) : '',
    used ? t('schedule.setup.usedThisMonth', { uses: used }) : '',
    owner,
  ].filter(Boolean).join(' · ');
}

export function shiftTypeRow(type) {
  const editable = canEditType(type);
  const name = shiftTypeLabel(type);
  const owner = editable || readOnly() ? '' : (type?.created_by == null
    ? t('schedule.typeOrphaned')
    : t('schedule.typeOwnedBy', { user: userName(type.created_by) }));
  const meta = shiftTypeMeta(type, { used: typeUsage(type), owner });
  const actions = editable
    ? editDeleteMenu({ key: `type-${type.id}`, name, edit: { action: 'edit-shift-type', id: type.id }, remove: { action: 'delete-shift', id: type.id } })
    : '';
  return `<div class="list-row schedule-type-row setup-map-row" data-shift-type="${type.id}"><span class="setup-map-row__lead">${shiftUnitHtml(type, { variant: 'tile' })}</span><div class="list-row__main"><span class="list-row__name">${esc(name)}</span><span class="list-row__meta">${esc(meta)}</span></div><span class="setup-map-row__ruler">${rulerHtml(type)}</span>${actions}</div>`;
}

// ---------------------------------------------------------------------------
// Rotationen: eine Zeile je Plan mit dem Wochenstreifen seiner Zyklustage
// ---------------------------------------------------------------------------

/**
 * Der Zyklus als Streifen: je Tag eine Spalte mit seinen Kacheln, mehrere
 * Eintraege eines Tages UEBEREINANDER. Ein Zyklus in ganzen Wochen traegt die
 * Wochentage als Kopf (ab dem Wochentag des Ankers), jeder andere die Nummer.
 */
export function rotationStripHtml(pattern) {
  const byPosition = patternDaysByPosition(pattern);
  const weekly = Number(pattern.cycle_length) % 7 === 0;
  const tile = (entry) => {
    const type = entry.shiftTypeId == null ? null : state.types.find((item) => Number(item.id) === Number(entry.shiftTypeId));
    return shiftUnitHtml(type, { variant: 'tile', free: !type });
  };
  const cells = Array.from({ length: Number(pattern.cycle_length) }, (_, position) => {
    const entries = byPosition.get(position) ?? [];
    // Der Wochentag dieses Zyklustags (Anker + Position), in voller Kurzform der Sprache - nie gekuerzt.
    const label = weekly ? weekdayShort(addLocalDays(pattern.anchor_date, position)) : String(position + 1);
    return '<span class="setup-cycle__day"><small>' + esc(label) + '</small>'
      + (entries.length ? entries.map(tile).join('') : shiftUnitHtml(null, { variant: 'tile', free: true })) + '</span>';
  }).join('');
  // Ganze Wochen stehen zu sieben je Reihe (mehr als eine Woche bricht in die naechste), jeder andere Zyklus bis zu 14 Spalten breit.
  const columns = weekly ? 7 : Math.min(Number(pattern.cycle_length), 14);
  return '<span class="setup-cycle" style="--len:' + columns + '">' + cells + '</span>';
}

/** Pure: Person, Rhythmus, Gueltigkeit, "inaktiv" - die Metazeile einer Rotation. */
export function rotationMeta(pattern, who = userName(pattern.user_id)) {
  return [
    who,
    t('common.everyNDays', { count: pattern.cycle_length }),
    pattern.valid_from ? t('schedule.setup.rotationFrom', { date: dateText(pattern.valid_from) }) : '',
    pattern.valid_until ? t('schedule.setup.rotationUntil', { date: dateText(pattern.valid_until) }) : '',
    pattern.is_active ? '' : t('schedule.setup.rotationInactive'),
  ].filter(Boolean).join(' · ');
}

export function rotationRow(pattern) {
  const writable = canWrite(pattern.user_id);
  const person = state.users.find((user) => Number(user.id) === Number(pattern.user_id));
  const actions = writable
    ? editDeleteMenu({ key: `rotation-${pattern.id}`, name: pattern.name, edit: { action: 'setup-edit-pattern', id: pattern.id }, remove: { action: 'setup-delete-pattern', id: pattern.id } })
    : '<span class="row-actions schedule-row-actions">' + rowActionHtml({ icon: 'eye', action: 'setup-edit-pattern', label: t('common.showDetails') + ': ' + pattern.name, attrs: { 'data-id': pattern.id } }) + '</span>';
  return `<div class="list-row schedule-pattern-row setup-rotation-row" data-pattern-row="${pattern.id}"><span class="setup-rotation-row__lead">${personDiscHtml(person)}</span><div class="list-row__main"><span class="list-row__name">${esc(pattern.name)}</span><span class="list-row__meta">${esc(rotationMeta(pattern))}</span></div>${rotationStripHtml(pattern)}${actions}</div>`;
}

/** Pure: nach Person, dann Name - die Reihenfolge der Rotationen. */
export function rotationsSorted(patterns = state.patterns) {
  const byText = (a, b) => String(a).localeCompare(String(b));
  return [...patterns].sort((a, b) => byText(userName(a.user_id), userName(b.user_id)) || byText(a.name, b.name));
}

// Wie "Eigene Felder": EIN voller Leerzustand je Seite, dieser Nebenabschnitt traegt die kompakte Form.
export function emptyRotationsState() {
  return emptyStateHTML({
    compact: true,
    description: t('schedule.setup.rotationsEmpty'),
    actions: readOnly() ? [] : [{ label: t('schedule.setup.addRotation'), icon: 'plus', tone: 'secondary', attrs: { 'data-action': 'setup-create-rotation' } }],
  });
}

export function rotationsSection() {
  if (!state.types.length) return '';
  const action = state.patterns.length && !readOnly()
    ? '<button type="button" class="btn btn--secondary btn--sm" data-action="setup-create-rotation"><i data-lucide="plus" aria-hidden="true"></i>' + esc(t('schedule.setup.addRotation')) + '</button>'
    : '';
  return '<section class="schedule-library schedule-library--rotations"><div class="schedule-library__head"><h2 class="u-section-title">' + esc(t('schedule.setup.rotations')) + '</h2>' + action + '</div>'
    + (state.patterns.length ? '<div class="row-carrier">' + rotationsSorted().map(rotationRow).join('') + '</div>' : emptyRotationsState())
    + '</section>';
}

/** Die Schichtarten, an denen ein Feld haengt. */
export function typesCarryingField(field, types = state.types) {
  return types.filter((type) => (type.fields ?? []).some((item) => Number(item.id) === Number(field.id)));
}

// Ein Feld gehoert dem Haushalt, nicht einer Person - definiert einmal, an
// beliebig viele Schichttypen anheftbar (Phase 2), damit "Raum" nicht pro
// Schichttyp neu getippt werden muss. Anlegen darf jeder, aendern/loeschen
// nur wer es angelegt hat oder ein Admin - derselbe Massstab wie bei
// Schichttypen (canEditType() liest ohnehin nur created_by/canManageOthers,
// unabhaengig von der Tabelle).
function customFieldRow(field) {
  const editable = canEditType(field);
  const actions = editable
    ? editDeleteMenu({ key: `field-${field.id}`, name: field.name, edit: { action: 'edit-custom-field', id: field.id }, remove: { action: 'delete-custom-field', id: field.id } })
    : '';
  // Wo das Feld haengt, sagen die Kacheln und die Namen darunter; ohne Zuordnung steht es da.
  const carrying = typesCarryingField(field);
  const meta = carrying.length ? carrying.map((type) => shiftTypeLabel(type)).join(' · ') : t('schedule.setup.fieldUnattached');
  const tiles = carrying.length ? '<span class="setup-field-row__types">' + carrying.map((type) => shiftUnitHtml(type, { variant: 'tile' })).join('') + '</span>' : '';
  return '<div class="list-row schedule-custom-field-row setup-field-row"><div class="list-row__main"><span class="list-row__name">' + esc(field.name) + '</span><span class="list-row__meta">' + esc(meta) + '</span></div>' + tiles + actions + '</div>';
}

// EIN VOLLER LEERZUSTAND JE SEITE (R18, 2026-10-07). "Eigene Felder" ist ein
// Nebenabschnitt unter den Schichtarten: sein Kopf nennt den Kontext, also
// traegt er die kompakte Form (ein Satz, der Anlege-Weg darunter) - nicht ein
// zweites Zeichen mit zweiter Ueberschrift unter der Liste.
export function emptyCustomFieldsState() {
  return emptyStateHTML({
    compact: true,
    description: t('schedule.emptyCustomFieldsDescription'),
    actions: readOnly() ? [] : [{ label: t('schedule.createCustomField'), icon: 'plus', tone: 'secondary', attrs: { 'data-action': 'open-create-custom-field' } }],
  });
}

// Eigene Felder haengen an Schichtarten - ohne eine gibt es nichts, woran ein
// Feld stuende, und der Abschnitt war nur ein zweiter Leerzustand mit eigenem
// Anlege-Knopf unter dem ersten (A2 P2).
export function customFieldsSection() {
  if (!state.types.length) return '';
  return '<section class="schedule-library schedule-library--custom-fields"><div class="schedule-library__head"><h2 class="u-section-title">' + esc(t('schedule.customFields')) + '</h2>'
    + (state.customFields.length && !readOnly() ? '<button type="button" class="btn btn--secondary btn--sm" data-action="open-create-custom-field"><i data-lucide="plus" aria-hidden="true"></i>' + esc(t('schedule.createCustomField')) + '</button>' : '') + '</div>'
    + (state.customFields.length ? '<div class="row-carrier">' + state.customFields.map(customFieldRow).join('') + '</div>' : emptyCustomFieldsState())
    + '</section>';
}

// Eine leere Typenliste zwingt sonst dazu, jeden Preset einzeln ueber das
// Anlegen-Formular durchzuklicken, obwohl der Waehler dort (shiftPresetOptions)
// sie schon alle kennt - der Reibungspunkt war die Wiederholung, nicht das
// Fehlen der Presets selbst. Drei Vorlagen statt einer, weil dieselbe
// Bequemlichkeit fuer Schule/Uni genauso gilt wie fuer Arbeit. „Manuell
// anlegen" bleibt letzte Wahl (Grammatik-Praezedenz), fuer wer lieber sofort
// einen eigenen Typ benennt.
export function emptyShiftTypesState() {
  return emptyStateHTML({
    icon: 'calendar-clock',
    title: t('schedule.emptyShiftTypesTitle'),
    description: t('schedule.emptyShiftTypesDescription'),
    // DER FAB IST DER EINE ANLEGE-WEG (Critique 2026-10-16, D5): „+ Schichtart"
    // steht auf diesem Reiter immer da. Hier stand er ein zweites Mal als
    // vierte gleichrangige Pille neben den drei Vorlagen; die Vorlagen bleiben
    // als kleine Sekundaerknoepfe - ein Angebot neben dem Weg, kein zweiter.
    actions: readOnly() ? [] : visibleQuickstartTemplates().map(([key, labelKey]) => ({
      label: t(labelKey), icon: 'sparkles', tone: 'secondary', className: 'btn--sm',
      attrs: { 'data-action': 'quick-start-shifts', 'data-template': key },
    })),
  });
}

/**
 * Der Einrichten-Reiter (Inhalt von `.schedule-content`): drei Abschnitte mit
 * ihren Titeln auf der Buehne - Schichtarten (Tageskarte, Schnellstart),
 * Rotationen, eigene Felder. Jede Liste liegt in EINEM `.row-carrier`; Kopf und
 * Traeger stehen zusammen im Abschnitt (ein Traeger mit `overflow: hidden`
 * allein im Raster des Ports kann auf Hoehe 0 schrumpfen).
 */
export function shiftTypesPanel() {
  const locked = readOnly();
  const list = state.types.length ? shiftTypeListHtml() : emptyShiftTypesState();
  // R24 (Critique G1-Schichtplan-P3-2): der Schnellstart SAGT, was er tut -
  // „Typische Schichtarten anlegen:" vor den Vorlagen -, und die Vorlagen sind
  // kleine Sekundaerknoepfe wie die Vorlagen der Entsorgung. Er steht unter der
  // Liste, leise: erreichbar fuer die zweite Vorlage, ohne den Blick zu ziehen;
  // im Leerzustand sind die Vorlagen die Hauptaktion.
  const quickstart = !locked && state.types.length && visibleQuickstartTemplates().length ? '<div class="schedule-quickstart-actions schedule-quickstart-actions--more" role="group" aria-labelledby="schedule-quickstart-label">'
    + '<span class="schedule-quickstart-actions__label u-meta" id="schedule-quickstart-label">' + esc(t('schedule.quickStartShiftTypes')) + '</span>'
    + visibleQuickstartTemplates().map(([template, key]) => '<button type="button" class="btn btn--secondary btn--sm" data-action="quick-start-shifts" data-template="' + template + '"><i data-lucide="sparkles" aria-hidden="true"></i>' + esc(t(key)) + '</button>').join('')
    + '</div>' : '';
  return '<section class="schedule-library schedule-library--shifts"><div class="schedule-library__head"><h2 class="u-section-title">' + esc(t('schedule.shiftTypes')) + '</h2></div>'
    + list + quickstart + '</section>'
    + rotationsSection()
    + customFieldsSection();
}

/** data-action-Handler dieses Reiters (Klick-Delegat in pages/schedule.js). Ein Handler, der `{ reload: true, asked }` liefert, laesst die Huelle neu laden, zeichnen und melden. */
const actions = {
  // `button.disabled` statt eines `state.types.length`-Torwaechters: der
  // alte Wachposten blockierte JEDE weitere Vorlage, sobald irgendein Typ
  // existierte - richtig, solange es nur eine Vorlage gab, falsch, sobald
  // ein Haushalt z.B. "Arbeit" fuer ein Mitglied und spaeter "Schule" fuer
  // ein anderes braucht. Ein bereits vorhandener Kurzcode wird stattdessen
  // je Preset uebersprungen, nicht der ganze Lauf verweigert - ein zweiter
  // Klick auf dieselbe Vorlage legt so nichts doppelt an. `finally` statt
  // nur dem Erfolgspfad: schlaegt ein Preset mitten in der Schleife fehl
  // (Netzwerk, doppelter Kurzcode einer eigenen Anlage), sollen die bereits
  // angelegten trotzdem sichtbar werden.
  'quick-start-shifts': async (button) => {
    button.disabled = true;
    const template = PRESET_TEMPLATES[button.dataset.template] ?? [];
    const existing = [...state.types];
    let createdCount = 0;
    try {
      for (const preset of template) {
        // Schon da: presetAlreadyThere() - Code, Name oder Symbol und Farbe.
        if (presetAlreadyThere(preset, existing)) continue;
        const code = presetShortCode(preset);
        await api.post('/schedule/shift-types', {
          name: shiftPresetLabel(preset.key),
          short_code: code,
          start_time: preset.startTime,
          end_time: preset.endTime,
          color: preset.color,
          icon: preset.icon,
        });
        createdCount += 1;
      }
    } finally {
      await reloadAfterSave(() => requestReload());
      renderSchedulePage();
    }
    // Zaehlend statt "Gespeichert." fuer beide Faelle (S-11): ein erneuter
    // Klick auf dieselbe Vorlage legt nichts mehr an (siehe Kommentar oben,
    // presetAlreadyThere() ueberspringt jede schon vorhandene Vorlage) - das war
    // vorher nicht vom Erfolgsfall zu unterscheiden.
    window.yuvomi?.showToast(
      createdCount > 0 ? t('schedule.quickStartCreated', { count: createdCount }) : t('schedule.quickStartNothingNew'),
      'success'
    );
    return;
  },
  'edit-shift-type': async (button) => {
    const type = state.types.find((item) => Number(item.id) === Number(button.dataset.id));
    if (type && canEditType(type)) openDialog('shift-type-edit', type);
    return;
  },
  // Bisher die einzige Loeschung im Modul ohne Rueckfrage (S-01) - Muster,
  // Override-Bereich, Extra-Bereich und Eigenes Feld fragen alle schon nach,
  // ein Schichttyp verschwand mit einem Klick, ohne Undo. Derselbe
  // confirmModal-Aufbau wie 'delete-pattern' direkt unten.
  'delete-shift': async (button) => {
    const type = state.types.find((item) => Number(item.id) === Number(button.dataset.id));
    const confirmed = await confirmModal(
      t('schedule.deleteShiftTypeTitle'),
      { danger: true, confirmLabel: t('schedule.delete'), detail: t('schedule.deleteShiftTypeDetail', { name: type?.name ?? '' }) },
    );
    if (!confirmed) return;
    await deleteUnlessGone(`/schedule/shift-types/${button.dataset.id}`, 'schedule_shift_type_not_found');
    return { reload: true, asked: true };
  },
  // Rotationen: "Bearbeiten" oeffnet den Plan-Dialog der Huelle, "+ Rotation" das
  // Anlege-Formular im Muster-Modus, "Loeschen" fragt wie in Mein Plan zurueck.
  'setup-create-rotation': async () => {
    openDialog('create', 'mine', { mode: 'pattern' });
    return;
  },
  'setup-edit-pattern': async (button) => {
    const pattern = state.patterns.find((item) => Number(item.id) === Number(button.dataset.id));
    if (pattern) openDialog('pattern-edit', pattern);
    return;
  },
  'setup-delete-pattern': async (button) => {
    const pattern = state.patterns.find((item) => Number(item.id) === Number(button.dataset.id));
    const confirmed = await confirmModal(
      t('schedule.deletePatternTitle', { name: pattern?.name ?? '' }),
      { danger: true, confirmLabel: t('schedule.delete'), detail: t('schedule.deletePatternDetail', { count: pattern?.cycle_length ?? 0 }) },
    );
    if (!confirmed) return;
    await deleteUnlessGone(`/schedule/patterns/${button.dataset.id}`, 'schedule_pattern_not_found');
    return { reload: true, asked: true };
  },
  'open-create-custom-field': async () => {
    openDialog('custom-field');
    return;
  },
  'edit-custom-field': async (button) => {
    const field = state.customFields.find((item) => Number(item.id) === Number(button.dataset.id));
    if (field) openDialog('custom-field', field);
    return;
  },
  // Kaskadiert serverseitig ueber Zuordnung UND Werte (ON DELETE CASCADE,
  // Migration 189) - anders als ein Schichttyp (409, solange er noch
  // referenziert ist) ist das Loeschen eines Feldes eine bewusst
  // bestaetigte Aktion, deshalb die Rueckfrage hier statt eines
  // Server-Schutzes.
  'delete-custom-field': async (button) => {
    const field = state.customFields.find((item) => Number(item.id) === Number(button.dataset.id));
    const affected = state.types.filter((type) => (type.fields ?? []).some((f) => Number(f.id) === Number(button.dataset.id))).length;
    const confirmed = await confirmModal(
      t('schedule.deleteCustomFieldTitle', { name: field?.name ?? '' }),
      { danger: true, confirmLabel: t('schedule.delete'), detail: t('schedule.deleteCustomFieldDetail', { count: affected }) },
    );
    if (!confirmed) return;
    await deleteUnlessGone(`/schedule/custom-fields/${button.dataset.id}`, 'schedule_custom_field_not_found');
    return { reload: true, asked: true };
  },
};

const readSafeActions = ['setup-edit-pattern'];

/** Beim Oeffnen des Reiters: zeichnen, dann die Nutzung des Monats nachladen. */
async function activate({ paint }) {
  paint();
  await loadUsage();
  // Wer den Reiter inzwischen verlassen hat, braucht kein Neuzeichnen.
  if (activeView === 'setup') renderSchedulePage();
}

/** Der Reiter-Deskriptor: die Huelle (pages/schedule.js) schlaegt ihn nur nach. */
export const view = {
  id: 'setup',
  render: shiftTypesPanel,
  activate,
  // Nach einem Schreibvorgang (Schichtart angelegt/geloescht) stimmen die Zahlen neu.
  reload: loadUsage,
  fabIntent: () => 'setup',
  actions,
  readSafeActions,
  testApi: { shiftTypeGroups, shiftTypeListHtml, PRESET_TEMPLATES, presetShortCode, presetAlreadyThere, NUMERIC_PRESET_CODES, shiftTypeRow, shiftTypeMeta, emptyShiftTypesState, emptyCustomFieldsState, customFieldsSection, rulerSegments, countUsage, typeUsage, rotationStripHtml, rotationMeta, rotationRow, rotationsSection, emptyRotationsState, typesCarryingField, setUsageForTest: (counts) => { usage = counts; } },
};
