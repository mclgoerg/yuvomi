import { t } from '/i18n.js';
import { esc } from '/utils/html.js';
import { shiftTypeLabel } from '/utils/shift-label.js';
import { advancedSection, confirmModal } from '/components/modal.js';
import { emptyStateHTML } from '/utils/empty-state.js';
import { rowActionHtml } from '/utils/row-action.js';
import { canEditType, clockLabel, editDeleteMenu, option, readOnly, state, userName, deleteUnlessGone, renderSchedulePage, requestReload, openDialog } from '/pages/schedule/shared.js';
import { api } from '/api.js';
import { reloadAfterSave } from '/utils/reload-after-save.js';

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

export function shiftTypeListHtml(types = state.types) {
  const groups = shiftTypeGroups(types);
  // Eine Gruppe allein braucht keinen Titel - die Liste heisst schon "Schichtarten".
  if (groups.length === 1) return '<div class="row-carrier">' + groups[0].types.map(shiftTypeRow).join('') + '</div>';
  return groups.map((group) => '<div class="schedule-type-group" data-type-group="' + group.key + '">'
    + '<h3 class="schedule-type-group__title">' + esc(group.label) + '</h3>'
    + '<div class="row-carrier">' + group.types.map(shiftTypeRow).join('') + '</div></div>').join('');
}

export function shiftTypeRow(type) {
  const editable = canEditType(type);
  const icon = type.icon ? `<i data-lucide="${esc(type.icon)}" class="schedule-type-icon" aria-hidden="true"></i>` : '';
  const name = shiftTypeLabel(type);
  const owner = editable || readOnly() ? '' : (type?.created_by == null
    ? t('schedule.typeOrphaned')
    : t('schedule.typeOwnedBy', { user: userName(type.created_by) }));
  const meta = [clockLabel(type), owner].filter(Boolean).join(' · ');
  const actions = editable
    ? editDeleteMenu({ key: `type-${type.id}`, name, edit: { action: 'edit-shift-type', id: type.id }, remove: { action: 'delete-shift', id: type.id } })
    : '';
  return `<div class="list-row schedule-type-row" data-shift-type="${type.id}"><span class="schedule-swatch" style="--schedule-color:${esc(type.color)}"></span>${icon}<div class="list-row__main"><span class="list-row__name">${esc(name)}</span><span class="list-row__meta">${esc(meta)}</span></div>${actions}</div>`;
}

export function shiftTypeFieldRow(field) {
  return '<div class="schedule-type-field-row" data-type-field-row data-custom-field-id="' + field.id + '">'
    + '<button type="button" class="schedule-type-field-row__handle" aria-hidden="true" tabindex="-1"><i data-lucide="grip-vertical" aria-hidden="true"></i></button>'
    + '<span class="schedule-type-field-row__name">' + esc(field.name) + '</span>'
    + '<label class="toggle schedule-type-field-row__overlay"><input type="checkbox" role="switch" data-show-in-overlay' + (field.show_in_overlay ? ' checked' : '') + '><span class="toggle__track" aria-hidden="true"></span>' + esc(t('schedule.showInOverlay')) + '</label>'
    + '<button type="button" class="btn btn--secondary btn--icon" data-action="move-type-field" data-direction="up" aria-label="' + esc(t('schedule.moveUp')) + '"><i data-lucide="chevron-up" aria-hidden="true"></i></button>'
    + '<button type="button" class="btn btn--secondary btn--icon" data-action="move-type-field" data-direction="down" aria-label="' + esc(t('schedule.moveDown')) + '"><i data-lucide="chevron-down" aria-hidden="true"></i></button>'
    + rowActionHtml({ icon: 'x', action: 'remove-type-field', label: t('common.removeNamed', { name: field.name }) })
    + '</div>';
}

// Der Abschnitt "Eigene Felder" im Bearbeiten-Dialog einer Schichtart: rein
// lokale Aenderungen (hinzufuegen/entfernen/umsortieren/Overlay-Haken), die
// das EINE "Speichern" des Dialogs mitschreibt (saveShiftTypeEdit()). Bis R17
// trug der Abschnitt einen zweiten Speichern-Knopf neben dem der Angaben.
/** Pure: die Felder des Haushalts, die an dieser Schichtart (noch) nicht haengen. */
export function availableTypeFields(customFields, attachedIds) {
  const taken = new Set([...attachedIds].map(Number));
  return customFields.filter((field) => !taken.has(Number(field.id)));
}

export function shiftTypeFieldsEditor(type) {
  const available = availableTypeFields(state.customFields, type.fields.map((field) => field.id));
  const rows = type.fields.map(shiftTypeFieldRow).join('');
  // DIE AUSWAHL STEHT IMMER IM MARKUP (#1775), ohne waehlbares Feld nur
  // `hidden`. Vorher fehlte sie ganz, wenn alle Felder angehaengt waren - ein
  // versehentlich entferntes Feld liess sich im selben Dialog nicht wieder
  // anhaengen, weil es nichts gab, wohin es haette zurueckkehren koennen.
  // syncTypeFieldPicker() fuehrt sie nach jedem Anhaengen und Entfernen nach.
  const picker = '<div class="schedule-type-field-add" data-field-add' + (available.length ? '' : ' hidden') + '>'
      // Kein sichtbares Label: die Abschnittsueberschrift steht direkt darueber.
      // Ohne Namen sagt ein Screenreader nur "Kombinationsfeld" und den Namen
      // des ersten Feldes als Wert (#1782).
      + '<select class="form-input" data-field-picker="' + type.id + '" aria-label="' + esc(t('schedule.fieldPickerLabel')) + '">' + available.map((field) => option(field.id, field.name)).join('') + '</select>'
      + '<button type="button" class="btn btn--secondary" data-action="add-type-field" data-id="' + type.id + '">' + esc(t('common.add')) + '</button>'
      + '</div>';
  const body = '<div class="schedule-type-fields-rows" data-type-fields-rows="' + type.id + '">'
    + (rows || '<p class="u-meta">' + esc(t('schedule.noFieldsAttached')) + '</p>') + '</div>'
    + picker;
  return advancedSection(body, { label: t('schedule.attachedFields'), open: type.fields.length > 0 });
}

/* WAS "ENTFERNEN" MITNAHM, BRINGT "HINZUFUEGEN" ZURUECK (#1775, Review). Die
 * Zeile traegt den Haken "Im Overlay zeigen"; wer ein Feld versehentlich
 * entfernte und wieder anhaengte, bekam es ohne den Haken zurueck, und
 * Speichern schrieb das fest - das Feld verschwand still aus Plan, Kalender
 * und ICS. Gemerkt wird je Formular, also je geoeffnetem Dialog. */
export const removedOverlayState = new WeakMap();

/**
 * Zieht die Feld-Auswahl im Schichtart-Dialog auf den Stand der Zeilen nach:
 * waehlbar ist jedes Feld des Haushalts, das gerade KEINE Zeile hat, in der
 * Reihenfolge der Feldliste. Eine Quelle fuer beide Richtungen - ein
 * angehaengtes Feld verlaesst die Auswahl, ein entferntes kehrt zurueck
 * (#1775: vorher loeschte "Entfernen" nur die Zeile). Ohne waehlbares Feld
 * ist die Auswahl `hidden`.
 */
export function syncTypeFieldPicker(scope) {
  const picker = scope?.querySelector('[data-field-picker]');
  if (!picker) return;
  const attached = [...scope.querySelectorAll('[data-type-field-row]')].map((row) => row.dataset.customFieldId);
  const available = availableTypeFields(state.customFields, attached);
  const keep = String(picker.value ?? '');
  picker.replaceChildren();
  picker.insertAdjacentHTML('beforeend', available.map((field) => option(field.id, field.name, String(field.id) === keep)).join(''));
  picker.closest('[data-field-add]')?.toggleAttribute('hidden', available.length === 0);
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
  return '<div class="list-row schedule-custom-field-row"><div class="list-row__main"><span class="list-row__name">' + esc(field.name) + '</span></div>' + actions + '</div>';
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
    + (state.customFields.length && !readOnly() ? '<button type="button" class="btn btn--secondary" data-action="open-create-custom-field"><i data-lucide="plus" aria-hidden="true"></i>' + esc(t('schedule.createCustomField')) + '</button>' : '') + '</div>'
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
 * Der Schichtarten-Reiter (Inhalt von `.schedule-content`): Liste bzw. Leerzustand,
 * Schnellstart, eigene Felder. Unveraendert aus renderPage() herausgeloest.
 */
export function shiftTypesPanel() {
  const locked = readOnly();
    // Der Quickstart bleibt erreichbar, auch nachdem der erste Typ existiert -
    // ein Haushalt kann durchaus "Arbeit" fuer ein Mitglied und spaeter
    // "Schule" fuer ein anderes brauchen, nicht nur beim allerersten Typ.
    // DER TITEL WIEDERHOLTE DEN REITER (Critique R21, a3): unter "Schichtarten"
    // stand "Schichtarten". Er bleibt die Ueberschrift des Abschnitts im Baum
    // (neben "Eigene Felder"), sichtbar sagt es der aktive Reiter.
  return '<section class="schedule-library schedule-library--shifts"><div class="schedule-library__head"><h2 class="u-section-title sr-only">' + esc(t('schedule.shiftTypes')) + '</h2>'
      // App-weite UX-Durchsicht 2026-09-12 (Batch 4): `.segmented` bildet eine
      // Auswahl aus sich GEGENSEITIG AUSSCHLIESSENDEN Zustaenden ab (Statistik-
      // Zeitraum, Woche/Tag im Uebersicht-Tab, Muster/Ersetzen/Extra im
      // Anlege-Formular) - hier stand es fuer drei EINMALIGE AKTIONEN
      // (Vorlage anlegen), die sich weder gegenseitig ausschliessen noch
      // einen "aktiven" Zustand kennen (keins traegt je `is-active`/
      // `aria-pressed`, es gab nie einen zu markierenden Ist-Zustand). Plain
      // Buttons wie in emptyShiftTypesState() (derselbe Sparkles-Weg im
      // Leerzustand) statt des Umschalter-Aussehens; die Haushalts-Vorlagen-
      // Filterung (visibleQuickstartTemplates()) bleibt unveraendert.
      //
      // R20 (Re-Critique 2026-10-17 a3 P3): DER SCHNELLSTART STEHT UNTER DER
      // LISTE, NICHT IM KOPF. Neben dem Titel waren die drei Knoepfe das
      // Lauteste der Seite, auch wenn der Haushalt laengst seine Schichtarten
      // hat. Im Leerzustand bleiben sie die Hauptaktion; danach stehen sie als
      // leise Zeile "Schnellstart: Arbeit · Schule · Universitaet" am Ende -
      // erreichbar fuer die zweite Vorlage, ohne den Blick zu ziehen.
      + '</div>'
      + (state.types.length ? shiftTypeListHtml() : emptyShiftTypesState())
      // R24 (Critique G1-Schichtplan-P3-2): der Schnellstart SAGT, was er tut -
      // „Typische Schichtarten anlegen:" vor den Vorlagen -, und die Vorlagen
      // sind kleine Sekundaerknoepfe wie die Vorlagen der Entsorgung, nicht
      // Funkel-Geisterlinks, die mobil mit 56px Luecke umbrachen.
      + (locked ? '' : (state.types.length && visibleQuickstartTemplates().length ? '<div class="schedule-quickstart-actions schedule-quickstart-actions--more" role="group" aria-labelledby="schedule-quickstart-label">'
        + '<span class="schedule-quickstart-actions__label u-meta" id="schedule-quickstart-label">' + esc(t('schedule.quickStartShiftTypes')) + '</span>'
        + visibleQuickstartTemplates().map(([template, key]) => '<button type="button" class="btn btn--secondary btn--sm" data-action="quick-start-shifts" data-template="' + template + '"><i data-lucide="sparkles" aria-hidden="true"></i>' + esc(t(key)) + '</button>').join('')
        + '</div>' : '')) + '</section>'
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

const readSafeActions = [];

/** Der Reiter-Deskriptor: die Huelle (pages/schedule.js) schlaegt ihn nur nach. */
export const view = {
  id: 'setup',
  render: shiftTypesPanel,
  fabIntent: () => 'setup',
  actions,
  readSafeActions,
  testApi: { shiftTypeGroups, shiftTypeListHtml, PRESET_TEMPLATES, presetShortCode, presetAlreadyThere, NUMERIC_PRESET_CODES, availableTypeFields, shiftTypeFieldsEditor, syncTypeFieldPicker, shiftTypeRow, emptyShiftTypesState, emptyCustomFieldsState, customFieldsSection },
};
