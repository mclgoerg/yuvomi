import { api } from '/api.js';
import { t, setWeekStart } from '/i18n.js';
import { dateText } from '/utils/date-format.js';
import { esc } from '/utils/html.js';
import { swapPeriod, wirePeriodArrowKeys } from '/utils/period-stepper.js';
import { swapContent } from '/utils/content-swap.js';
import { shiftTypeLabel } from '/utils/shift-label.js';
import { todayKey, addLocalDays } from '/utils/date.js';
import { openModal, closeModal, captureModalContext, confirmModal, confirmOverModal, advancedSection, refocusAfterRender, reportFieldError, reportFieldErrors, constraintErrors, dialogInitialFocus } from '/components/modal.js';
import { makeSortable } from '/utils/sortable.js';
import { createPageFab, setPageFabAction } from '/utils/fab.js';
import { mountLoadError } from '/utils/empty-state.js';
import { installPopoverMenus } from '/utils/popover-menu.js';
import { wireScrollFade } from '/utils/ux.js';
import { wireTablist } from '/utils/tablist.js';
import { attachSegmentIndicator } from '/utils/segment-indicator.js';
import { formSwitchRowHtml } from '/settings/components.js';
import { setColorPickerValue, wireColorPicker } from '/utils/color-picker.js';
import { reminderOffsetOptions } from '/utils/schedule-reminder-offset.js';
import { scheduleViewFromPath, scheduleRouteForView } from '/utils/schedule-tabs.js';
import { reloadAfterSave } from '/utils/reload-after-save.js';
import { isAlreadyDeleted, isGone } from '/utils/friendly-error.js';
import { registerScheduleHost, activeView, bumpOverviewRequestId, bumpStatisticsRequestId, canEditType, canWrite, colorField, currentUserId, emptyPatternState, formData, formField, formValue, monthKey, overview, overviewRequestId, planningNeedsShiftTypes, readOnly, root, scheduleErrorMessage, selectedOwner, setActiveView, setCanManageOthers, setCurrentUserId, setOverview, setRoot, setState, setStatistics, state, statistics, statisticsRequestId, typeOptions, userName, userOptions } from '/pages/schedule/shared.js';
import { alignOverviewToNow, buildOverviewLanes, findScheduleEntry, hasSavedOverviewSelection, initialOverviewSelection, isOvernightEntry, loadSavedOverviewSelection, normalizeOverviewSelection, openOverviewPeople, openScheduleEntryDetailModal, overlayMeta, overviewEntryBlock, overviewFetchRange, overviewLaneHeader, refreshOverview, renderOverview, renderOverviewNav, scheduleEntryMatchKey, wireOverviewScroll } from '/pages/schedule/household.js';
import { applyStatistics, overtimeInfo, refreshStatistics, renderStatistics, setStatisticsRange, submitStatisticsForm } from '/pages/schedule/statistics.js';
import { shiftTypesPanel, ALL_PRESETS, NUMERIC_PRESET_CODES, PRESET_TEMPLATES, availableTypeFields, customFieldsSection, emptyCustomFieldsState, emptyShiftTypesState, presetAlreadyThere, presetShortCode, removedOverlayState, shiftPresetLabel, shiftPresetOptions, shiftTypeFieldRow, shiftTypeFieldsEditor, shiftTypeGroups, shiftTypeListHtml, shiftTypeRow, syncTypeFieldPicker } from '/pages/schedule/setup.js';
import { cycleDayHeaderLabel, cycleDayNextDate, dayGroupHtml, dayRowFieldsHtml, dayRowHtml, emptyExtraShiftsState, emptyOverrideState, extraGroups, findOverlappingActivePattern, overrideGroups, patternDaysEditorHtml, patternDaysExceedingCycleLength, patternRow, patternsInMemberOrder, planningPanel, resolveWinningPatternId, sameFieldValues, windowsOverlap } from '/pages/schedule/mine.js';

// Die Reiter rufen Neuzeichnen/Aktivieren ueber pages/schedule/shared.js, ohne diese Huelle zu importieren.
registerScheduleHost({ renderPage, activateView });

// ZWEISPALTIG: Schedule is a full-width responsive library and statistics view;
// constraining its row lists to the narrow reading measure would recreate the
// unused desktop column this module intentionally avoids.

let scheduleFab = null;

let scheduleTablist = null;

// Der letzte Ladeversuch scheiterte: update() rendert dann ganz neu (render()).
let loadFailed = false;

// Der Vorgabewert oben gilt nur, bevor jemals entschieden wurde - render()
// setzt ihn beim ALLERERSTEN Laden dieses Moduls (in dieser Sitzung) auf den
// Startreiter "Vergleich" (R17, siehe dort), aber niemals danach: `activeView` ist ausdruecklich
// Zustand, der einen Tab-Wechsel und einen Seitenbesuch ueberlebt (Kommentar an
// render() weiter unten), ein spaeterer Besuch soll die eigene Tab-Wahl der
// Person nicht wieder ueberschreiben.
let initialViewDecided = false;

/**
 * Ein Schreibvorgang ist gescheitert: der Satz, und wenn sein Ziel inzwischen
 * verschwunden ist (ein anderes Haushaltsmitglied hat es geloescht), kommt
 * die Seite frisch - sonst stuende es weiter da und scheiterte beim naechsten
 * Versuch genauso.
 */
async function reportScheduleError(error) {
  window.yuvomi?.showToast(scheduleErrorMessage(error), 'danger');
  if (!isGone(error)) return;
  try { await reloadAfterWrite(); renderPage(); } catch { /* der Toast oben nennt den Fehler */ }
}

/**
 * Loeschen, das schon erledigt ist (jemand anderes war schneller), ist kein
 * Fehler: `reason` nennt, was hier geloescht werden sollte.
 */
async function deleteUnlessGone(path, reason) {
  try {
    await api.delete(path);
  } catch (error) {
    if (!isAlreadyDeleted(error, reason)) throw error;
  }
}

/* VON UND BIS EINES ZEITRAUMS (#1777).
 *
 * Drei Dialoge fragen einen Zeitraum ab: "Eintrag hinzufuegen" (range_from /
 * range_to, fuer Abweichung UND Zusatzschicht dasselbe Feldpaar) und die
 * beiden Bearbeiten-Dialoge (from / to). In keinem folgte "Bis", wenn "Von"
 * daran vorbeizog: Von 08.10., Bis blieb 07.10., der Server sagte 400 und der
 * Toast zeigte seinen englischen Satz.
 *
 * Zwei Haelften, beide noetig: (1) "Bis" zieht mit, sobald "Von" es ueberholt -
 * das ist der haeufige Weg, und er hinterlaesst einen Einzeltag, den Normalfall
 * dieser Dialoge. (2) Wer "Bis" danach selbst vor "Von" setzt, bekommt die
 * Absage AM FELD, bevor etwas gesendet wird. Datumsschluessel (YYYY-MM-DD)
 * vergleichen sich als Text richtig. */
const RANGE_FIELD_PAIRS = [['range_from', 'range_to'], ['from', 'to']];

function rangeFields(form) {
  for (const [fromName, toName] of RANGE_FIELD_PAIRS) {
    const from = form?.querySelector('[name="' + fromName + '"]');
    const to = form?.querySelector('[name="' + toName + '"]');
    if (from && to) return { from, to, fromName, toName };
  }
  return null;
}

const rangeReversed = (from, to) => Boolean(from && to && from > to);

/**
 * "Bis" folgt "Von". Der Datepicker meldet `change` an sich selbst.
 *
 * DIE MELDUNG AN "BIS" GEHT MIT. reportFieldError() raeumt sie erst ab, wenn
 * "Bis" SELBST `input` oder `change` meldet. Wer den verkehrten Zeitraum
 * ueber "Von" richtigstellt, fasst "Bis" nie an, und der Setter `to.value =`
 * meldet nichts: Meldung und `aria-invalid="true"` blieben auf einem
 * gueltigen Feld stehen. Deshalb meldet "Bis" hier `change`, sobald sich sein
 * Wert durch das Mitziehen geaendert hat oder seine Meldung nicht mehr stimmt -
 * dasselbe Ereignis, das der Datepicker nach einer Eingabe schickt.
 */
function wireRangeFollow(form) {
  const fields = rangeFields(form);
  if (!fields) return;
  fields.from.addEventListener('change', () => {
    const followed = rangeReversed(fields.from.value, fields.to.value);
    if (followed) fields.to.value = fields.from.value;
    const staleError = fields.to.getAttribute?.('aria-invalid') === 'true';
    if (followed || staleError) fields.to.dispatchEvent?.(new Event('change', { bubbles: true }));
  });
}

/**
 * Die Pruefung des Dialogs vor dem Senden: true, wenn der Zeitraum verkehrt
 * herum steht - dann traegt "Bis" die Meldung und nichts geht raus. Gelesen
 * wird, was das Formular SENDEN wuerde (`data`): im Modus "Muster" ist das
 * Feldpaar `disabled` und fehlt dort.
 */
function reportReversedRange(form, data) {
  const fields = rangeFields(form);
  if (!fields || !rangeReversed(data?.[fields.fromName], data?.[fields.toName])) return false;
  reportFieldError(fields.to, t('schedule.rangeOrderError'));
  return true;
}

async function load() {
  const day = todayKey();
  const [users, types, customFields, patternResult, overrides, extras, entries, preferences, householdPrefs, householdMembers] = await Promise.all([
    api.get('/auth/users'),
    api.get('/schedule/shift-types'),
    api.get('/schedule/custom-fields'),
    api.get('/schedule/patterns'),
    api.get('/schedule/overrides'),
    api.get('/schedule/extras'),
    api.get(`/schedule/entries?from=${day}&to=${day}`),
    api.get('/schedule/preferences'),
    // Haushaltweit, admin-only (server/routes/preferences.js) - welche
    // Quickstart-Vorlagen ueberhaupt angeboten werden, nicht zu verwechseln
    // mit den per-Nutzer-Werten oben aus /schedule/preferences.
    api.get('/preferences').catch(() => ({ data: {} })),
    // Vorgefiltert (householdMemberSql()) fuer den Uebersicht-Tab - Haushaltshilfen
    // und Split-Expense-Gaeste sollen dort nie eine eigene Spur bekommen.
    api.get('/schedule/household-members').catch(() => ({ data: [] })),
  ]);
  const patterns = patternResult.data ?? [];
  const days = await Promise.all(patterns.map((pattern) => api.get(`/schedule/patterns/${pattern.id}/days`)));
  setState({
    users: users.data ?? [],
    types: types.data ?? [],
    customFields: customFields.data ?? [],
    patterns: patterns.map((pattern, index) => ({ ...pattern, days: days[index].data ?? [] })),
    overrides: overrides.data ?? [],
    extras: extras.data ?? [],
    entries: entries.data?.entries ?? [],
    warnings: entries.data?.warnings ?? [],
    reminderOffsetMinutes: preferences.data?.reminderOffsetMinutes ?? null,
    weeklyHours: preferences.data?.weeklyHours ?? null,
    overtimeEnabled: preferences.data?.overtimeEnabled !== false,
    hiddenTemplates: Array.isArray(householdPrefs.data?.schedule_hidden_templates) ? householdPrefs.data.schedule_hidden_templates : [],
    weekStartPref: householdPrefs.data?.week_start ?? null,
  });
  // Der frische Wert auch fuer den Datepicker, der ihn aus i18n.js liest (#2533).
  if (state.weekStartPref) setWeekStart(state.weekStartPref);
  setOverview({
    ...overview,
    people: householdMembers.data ?? [],
    selectedIds: initialOverviewSelection({
      saved: loadSavedOverviewSelection(),
      hasSaved: hasSavedOverviewSelection(),
      eligibleIds: (householdMembers.data ?? []).map((person) => person.id),
      ownId: currentUserId,
    }),
  });
}

// Ein eigener Vorlauf je Extra, unabhaengig vom haushaltweiten Feld unten -
// eine Bereitschaft will vielleicht einen laengeren Vorlauf als die eigene
// regulaere Schicht (server/services/schedule-reminders.js#syncExtraRemindersForUser).
// Gleiches Umschalter-plus-Auswahl-Muster wie der eigene Vorlauf im Modulblatt
// (settings/pages/personal-schedule.js),
// damit sich beide Stellen gleich bedienen, auch wenn diese hier in einem
// Formular statt einer Karte lebt.
function reminderOffsetField(selectedMinutes) {
  const active = selectedMinutes != null;
  return formSwitchRowHtml({ label: t('schedule.extraReminderOffset'), checked: active, attrs: { name: 'reminder_enabled' } })
    + '<select class="form-input" name="reminder_offset_minutes" aria-label="' + esc(t('schedule.extraReminderOffset')) + '"' + (active ? '' : ' disabled') + '>' + reminderOffsetOptions(selectedMinutes) + '</select>';
}

/* Richtung des naechsten Reiterwechsels (R16, Bewegung). Der Klick in der
 * Leiste navigiert ueber den Router (navigateToView -> navigate ->
 * update -> activateView); die Richtung reist deshalb nicht als Argument,
 * sondern wartet hier auf GENAU den naechsten activateView() und faellt dann.
 * null = kein Reiterwechsel (Deep-Link, Retry, FAB): tauschen ohne Blende. */
let pendingTabDirection = null;

// Die naechste fertige Uebersicht stellt die Seite auf die laufende Stunde
// (alignOverviewToNow()) - beim Oeffnen des Reiters und bei "Heute".
let overviewAlignPending = false;

// Welcher Reiter zuletzt gezeichnet wurde (renderPage: neuer Reiter beginnt oben).
let renderedView = null;

/**
 * `step` setzt nur das Blaettern in der Uebersicht: dann bleibt der gezeigte
 * Zeitraum stehen, bis die Antwort da ist, und der neue kommt gerichtet herein
 * (swapPeriod) - vorher leerte jeder Schritt die Flaeche in eine Ladekarte.
 */
async function activateView(view, { step = null } = {}) {
  const direction = pendingTabDirection;
  pendingTabDirection = null;
  setActiveView(view);
  const bodyEl = () => root?.querySelector('.schedule-body') ?? null;
  // Erster Aufbau dieser Aktivierung: beim Reiterwechsel als Blende in
  // Schrittrichtung der Leiste, sonst ein schlichtes Neuzeichnen.
  const paint = () => {
    if (direction === null) renderPage();
    else swapContent(bodyEl(), renderPage, { direction });
  };
  if (view === 'overview') {
    if (step === null) overviewAlignPending = true;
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
      if (hold) swapPeriod(bodyEl(), step, renderPage);
      else renderPage();
    }
    return;
  }
  if (view !== 'statistics') { paint(); return; }
  const requestId = bumpStatisticsRequestId();
  setStatistics({ ...statistics, entries: [], bounds: null, loading: true, error: false });
  paint();
  try { await refreshStatistics(); }
  catch (error) {
    if (requestId !== statisticsRequestId) return;
    setStatistics({ ...statistics, loading: false, error });
  }
  if (requestId === statisticsRequestId) renderPage();
}

function setShiftIconButtonIcon(button, iconName) {
  button.querySelectorAll('i[data-lucide], svg.lucide').forEach((el) => el.remove());
  button.insertAdjacentHTML('afterbegin', '<i data-lucide="' + esc(iconName || 'plus') + '" aria-hidden="true"></i>');
  window.lucide?.createIcons({ el: button });
}

function applyShiftPreset(form) {
  const selected = ALL_PRESETS.find((preset) => preset.key === form.elements.shift_preset?.value);
  if (!selected) return;
  form.elements.name.value = shiftPresetLabel(selected.key);
  form.elements.short_code.value = presetShortCode(selected);
  form.elements.start_time.value = selected.startTime;
  form.elements.end_time.value = selected.endTime;
  setColorPickerValue(form.querySelector('[data-color-picker]'), selected.color);
  form.elements.icon.value = selected.icon ?? '';
  const iconButton = form.querySelector('[data-action="pick-shift-icon"]');
  if (iconButton) setShiftIconButtonIcon(iconButton, selected.icon);
}

/** Nur fuer Tests: den Zustand setzen, aus dem die Besitzer-Auswahl liest. */
function setOwnerContext({ users = [], people = [], patterns = [], overrides = [], extras = [], me = null, mayManageOthers = false } = {}) {
  setState({ ...state, users, patterns, overrides, extras });
  setOverview({ ...overview, people });
  setCurrentUserId(me);
  setCanManageOthers(mayManageOthers);
}

function shiftFields(type = {}) {
  return [
    formField(t('schedule.name'), '<input class="form-input" required name="name" maxlength="200" value="' + esc(type.name ?? '') + '">'),
    formField(t('schedule.shortCode'), '<input class="form-input" name="short_code" maxlength="12" value="' + esc(type.short_code ?? '') + '">'),
    colorField(type.color),
    // EIN Bedienelement fuer das Symbol (Critique R24 G1-Schichtplan-P2-3):
    // ohne Symbol steht kein durchgestrichenes Bild ("image-off" las sich wie
    // ein Fehler), sondern das Plus der Auswahl, die man gleich oeffnet.
    formField(t('schedule.icon'), '<button type="button" class="btn btn--secondary schedule-icon-picker" data-action="pick-shift-icon">'
      + '<i data-lucide="' + esc(type.icon || 'plus') + '" aria-hidden="true"></i>'
      + '<span>' + esc(t('schedule.chooseIcon')) + '</span></button>'
      + '<input type="hidden" name="icon" value="' + esc(type.icon ?? '') + '">'),
    // Beginn und Ende in EINER Zeile (`.form-pair`, Critique R24
    // G1-Schichtplan-P2-3) - die Zeitspanne liest sich wie im Termin-Dialog
    // als ein Paar; im schmalen Blatt faellt sie von selbst untereinander.
    '<div class="form-pair schedule-time-pair">'
      + formField(t('schedule.startTime'), '<yuvomi-datepicker name="start_time" type="time" label="' + esc(t('schedule.startTime')) + '" value="' + esc(type.start_time ?? '') + '"></yuvomi-datepicker>')
      + formField(t('schedule.endTime'), '<yuvomi-datepicker name="end_time" type="time" label="' + esc(t('schedule.endTime')) + '" value="' + esc(type.end_time ?? '') + '"></yuvomi-datepicker>')
      + '</div>',
  ].join('');
}

/**
 * Oeffnet die Symbolauswahl fuer den Knopf, der gerade geklickt wurde, und
 * schreibt das Ergebnis ins versteckte `icon`-Feld desselben Formulars -
 * gemeinsame Logik fuer beide Wege dorthin: den Klick-Delegierten von
 * action() (Inline-Bearbeitung, im DOM von `root`) und die Verdrahtung in
 * openScheduleCreateModal()'s onSave (das Modal haengt an document.body,
 * ausserhalb von `root`, der Delegierte erreicht es nicht).
 */
async function pickShiftIcon(button) {
  const form = button.closest('form');
  const hidden = form?.elements?.icon;
  if (!hidden) return;
  const { openIconPicker } = await import('/components/icon-picker.js');
  const chosen = await openIconPicker(hidden.value || null, { owner: button });
  if (chosen === undefined) return;
  hidden.value = chosen ?? '';
  setShiftIconButtonIcon(button, chosen);
}

// "Zyklus beginnt am" und "Gueltig ab" standen als zwei Datumsfelder direkt
// untereinander (Re-Critique 2026-09-27, W2/A2): wer woertlich liest, sieht
// zweimal dasselbe. Das Gueltigkeitsfenster ist die seltene Einstellung (ein
// Muster gilt meist unbegrenzt) und steht hinter "Weitere Einstellungen" -
// aufgeklappt, sobald eine Grenze gesetzt ist, damit nichts Gesetztes
// verschwindet. Die Felder bleiben im DOM (advancedSection), die Vorschau der
// Zyklustage liest sie weiter ueber das Formular.
function patternFields(pattern = {}) {
  const active = pattern.is_active === false || pattern.is_active === 0 ? '' : ' checked';
  const hasWindow = Boolean(pattern.valid_from || pattern.valid_until);
  return [
    formField(t('schedule.name'), '<input class="form-input" required name="name" maxlength="200" value="' + esc(pattern.name ?? '') + '">'),
    formField(t('schedule.anchorDate'), '<yuvomi-datepicker required name="anchor_date" type="date" label="' + esc(t('schedule.anchorDate')) + '" value="' + esc(pattern.anchor_date ?? todayKey()) + '"></yuvomi-datepicker>'),
    formField(t('schedule.cycleLength'), '<input class="form-input" required name="cycle_length" type="number" min="1" max="366" value="' + esc(String(pattern.cycle_length ?? 7)) + '">'),
    formSwitchRowHtml({ label: t('schedule.active'), checked: Boolean(active), attrs: { name: 'is_active' } }),
    advancedSection([
      formField(t('schedule.validFrom'), '<yuvomi-datepicker name="valid_from" type="date" label="' + esc(t('schedule.validFrom')) + '" value="' + esc(pattern.valid_from ?? '') + '"></yuvomi-datepicker>'),
      formField(t('schedule.validUntil'), '<yuvomi-datepicker name="valid_until" type="date" label="' + esc(t('schedule.validUntil')) + '" value="' + esc(pattern.valid_until ?? '') + '"></yuvomi-datepicker>'),
    ].join(''), { open: hasWindow, hint: `${t('schedule.validFrom')}, ${t('schedule.validUntil')}` }),
  ].join('');
}

/**
 * Was von der ALTEN Spanne ausserhalb der NEUEN liegt - 0 bis 2 Reststuecke
 * (verkuerzt sie an einem Ende, an beiden, oder erweitert sie nur, dann keins).
 * String-Vergleich reicht: YYYY-MM-DD sortiert lexikographisch identisch zur
 * Kalenderordnung, dieselbe Eigenschaft, auf der `date_key >= ?` in den Routen
 * schon beruht.
 */
function rangeDifference(oldFrom, oldTo, newFrom, newTo) {
  const spans = [];
  if (oldFrom < newFrom) {
    const end = addLocalDays(newFrom, -1) < oldTo ? addLocalDays(newFrom, -1) : oldTo;
    if (oldFrom <= end) spans.push({ from: oldFrom, to: end });
  }
  if (oldTo > newTo) {
    const start = addLocalDays(newTo, 1) > oldFrom ? addLocalDays(newTo, 1) : oldFrom;
    if (start <= oldTo) spans.push({ from: start, to: oldTo });
  }
  return spans;
}

function renderScheduleWarnings() {
  if (!state.warnings.length) return '';
  return '<div class="schedule-warnings" role="status">' + state.warnings.map((warning) => '<p>' + esc(t('schedule.overlapWarning', { date: dateText(warning.date_key), user: userName(warning.user_id) })) + '</p>').join('') + '</div>';
}

// Ein Reiterwechsel ist eine Navigation: Adresse UND Verlaufseintrag. Bis R17
// fragte er vorher nach ungespeicherten Zyklustagen einer offenen Karte
// (S-03); seit das Bearbeiten im Dialog laeuft, haelt dessen eigener
// Verwerfen-Schutz die Eingabe, und hinter einem Dialog wechselt niemand den Reiter.
function navigateToView(id) {

  // S-10: navigate() statt eines blossen activateView() - haengt Adresse UND
  // Verlaufseintrag an. Da /schedule/<tab> bereits als eigene Route
  // registriert ist (router.js) und dieses Modul schon gerendert ist, nimmt
  // der Router den Soft-Nav-Pfad (update() unten fuehrt dieselbe
  // activateView() dann aus) statt eines vollen Neu-Renderns.
  window.yuvomi?.navigate(scheduleRouteForView(id));
}

/**
 * Builds the toolbar and tab rail ONCE. `renderPage()` below only touches
 * `.schedule-body` on a tab switch, so a FAB the router docks into
 * `.page-toolbar__actions` survives every subsequent tab change instead of
 * being destroyed along with a full-page reset.
 */
/**
 * Kopf der Seite: Titel und Reiter. Zwischen 768 und 1023px stehen die Reiter
 * in der Titelzeile (`.page-toolbar--tabs-title`), darunter wieder unter dem
 * Titel - der Kopf nennt den Ort (R21, D7). Auch der Ladefehler in render()
 * baut diesen Kopf, statt die Seite ohne ihn zu zeigen.
 */
function scheduleHeadHtml(current = activeView) {
  // DER PLAN ZUERST (Entscheidung R17, E1). Die Uebersicht - die Woche als Raster,
  // bis R21 "Vergleich" (Critique a3: anders benannt als der erste Reiter jedes
  // anderen Moduls) - ist das, wofuer jemand den Schichtplan oeffnet; bis R17 stand er als
  // letzter Reiter hinter drei Reitern Stammdaten und verlangte dort erst eine
  // Personenwahl. Die Adressen der Reiter bleiben (utils/schedule-tabs.js).
  const tabs = [
    ['overview', t('schedule.overview')],
    ['shifts', t('schedule.shiftTypes')],
    ['patterns', t('schedule.planning')],
    ['statistics', t('schedule.statistics')],
  ];
  // DER KOPF DER KALENDER-BAUART (R24 S7b, Entscheidung S7-F1): Zeitraum,
  // Woche/Tag und Personen der Uebersicht stehen im Center-Slot des Kopfs
  // (renderOverviewNav), in jeder Breite - wie im Kalender und im Budget,
  // nicht als klebende Inhaltszeile. Die Seite ist gedeckelt (schedule.css),
  // jeder Reiter scrollt in seinem eigenen Port, und der Kopf klappt beim
  // Scrollen per Klasse ein (`--period`, die Kopf-Mechanik der Shell in utils/ux.js).
  return `<header class="page-toolbar page-toolbar--wrap page-toolbar--period page-toolbar--period-inline schedule-toolbar">
      <h1 class="page-toolbar__title">${esc(t('schedule.title'))}</h1>
      <div class="page-toolbar__center schedule-nav"></div>
      <div class="page-toolbar__actions"></div>
      <div class="sub-tabs-bar schedule-tabs page-toolbar__bar" role="tablist" aria-label="${esc(t('schedule.title'))}">
        ${tabs.map(([id, label]) => `<button class="sub-tab${id === current ? ' sub-tab--active' : ''}" id="schedule-tab-${id}" type="button" role="tab" data-tab-id="${id}" aria-controls="schedule-body" aria-selected="${id === current ? 'true' : 'false'}" tabindex="${id === current ? '0' : '-1'}">${esc(label)}</button>`).join('')}
      </div>
    </header>`;
}

function renderShell() {
  root.replaceChildren();
  root.insertAdjacentHTML('beforeend', `<div class="schedule-page app-page app-page--full" data-composition="full">
    ${scheduleHeadHtml()}
    <div class="schedule-today-slot"></div>
    <div class="schedule-body" id="schedule-body" role="tabpanel" tabindex="0"></div>
  </div>`);
  // Geteilte Tablist-Verhaltensschicht (Klick + Pfeiltasten/Home/End + Roving-
  // Tabindex + ARIA, utils/tablist.js) statt einer Handnachbildung ohne
  // Tastatursteuerung - dieselbe Grammatik wie Budget/Kalender/Rewards/
  // Haushaltshilfe fuer ihre jeweilige Haupt-Tab-Leiste. wireTablist() malt den
  // aktiven Tab selbst (Klasse/aria-selected/tabindex) und bringt die
  // Scroll-Fade-Affordanz gleich mit - eine zusaetzliche wireScrollFade()-Zeile
  // hier waere seither doppelt verdrahtet.
  // manualActivation (Review zu #1099): onChange() hier navigiert echt
  // (window.yuvomi?.navigate) und fetcht Statistik/Uebersicht neu -
  // ohne manualActivation loeste JEDER Pfeiltastendruck beim blossen
  // Durchblaettern der Tableiste jeweils einen davon aus. Mit
  // manualActivation bewegen Pfeiltasten/Home/End nur den Fokus; erst
  // Enter/Leertaste (oder ein Klick) aktiviert den Tab wirklich.
  scheduleTablist = wireTablist(root.querySelector('.schedule-tabs'), {
    activeId: activeView,
    manualActivation: true,
    onChange: (id, { direction = 0 } = {}) => { pendingTabDirection = direction; navigateToView(id); },
  });
  // Gleitende Auswahl-Kapsel (utils/segment-indicator.js), dieselbe Bewegung
  // wie die Gesundheit auf derselben `.sub-tabs-bar` (Kanon, Runde 7 D8). Die
  // Leiste wird hier EINMAL gebaut; die Kapsel folgt sync()/Klick selbst.
  attachSegmentIndicator(root.querySelector('.schedule-tabs'));
  // Links/Rechts blaettern am Stepper im Kopf (utils/period-stepper.js,
  // Critique R21) - einmal am Slot, der den Neuaufbau des Steppers ueberlebt.
  wirePeriodArrowKeys(root.querySelector('.schedule-nav'));
  root.addEventListener('submit', submitStatisticsForm);
  // Die Mehr-Knoepfe der Listenzeilen (editDeleteMenu) - idempotent.
  installPopoverMenus(root);
  root.addEventListener('click', (event) => {
    const actionButton = event.target.closest('[data-action]');
    if (actionButton) action({ currentTarget: actionButton });
  });
  root.addEventListener('change', async (event) => {
    if (event.target.matches('.schedule-stat-range__select')) {
      // Das schmale Gegenstueck zum Segment (R9 M11) - derselbe Wechsel.
      setStatisticsRange(event.target.value);
    } else if (event.target.closest('form[data-form="statistics"]')) {
      // Person, Monate oder Tage: sofort neu rechnen (applyStatistics).
      applyStatistics();
    }
  });
  // S-17: Tastaturaktivierung der als role="button" ausgezeichneten
  // Heute-Zeilen/Uebersicht-Bloecke (Enter/Space) - dasselbe Muster wie
  // calendar.js' Agenda-Ansicht fuer ihre eigenen role="button"-Zeilen.
  root.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    // Der Tageskopf der Woche ist ein Knopf in den Tag (wie im Kalender).
    const target = event.target.closest('[data-action="view-schedule-entry"], [data-action="overview-open-day"]');
    if (!target || target !== event.target) return;
    event.preventDefault();
    action({ currentTarget: target });
  });
}

/**
 * S-04: Start-/Zykluslaengen-Feld einer Musterkarte hat sich geaendert - die
 * Kopfzeilen ihrer bereits gerenderten Zyklustage neu beschriften, rein aus
 * den LIVE-Formularwerten (noch ungespeichert), ohne die Zeilen selbst
 * anzufassen. Kein Server-Roundtrip, reine Datumsrechnung (cycleDayHeaderLabel()).
 */
function updateCycleDayHeadersFor(target) {
  const name = target?.name || target?.getAttribute?.('name');
  if (name !== 'anchor_date' && name !== 'cycle_length' && name !== 'valid_from' && name !== 'valid_until') return;
  const form = target.closest('[data-form="pattern-update"]');
  if (!form) return;
  const anchor = formValue(form, 'anchor_date');
  const cycleLength = Number(formValue(form, 'cycle_length'));
  const validFrom = formValue(form, 'valid_from') || null;
  const validUntil = formValue(form, 'valid_until') || null;
  if (!anchor || !cycleLength) return;
  form.querySelectorAll('[data-day-group]').forEach((group) => {
    const position = Number(group.dataset.dayGroup) + 1;
    const label = group.querySelector('[data-day-group-label]');
    if (label) label.textContent = cycleDayHeaderLabel(anchor, cycleLength, validFrom, validUntil, position);
  });
}

function renderPage() {
  // JEDER REITER SCROLLT IN SEINEM EIGENEN PORT (R24 S7b, Bauart der
  // Kalender-Woche): die Seite ist gedeckelt, `.schedule-content` bzw. das
  // Raster der Uebersicht tragen die Rolle `.page-scrollport`. Ein Neubau
  // ersetzt den Port, und der Fokus faellt dabei auf <body> - derselbe Reiter
  // neu gezeichnet (Statistik-Felder, Blaettern, Personenwahl) behaelt deshalb
  // seinen Stand, senkrecht und waagerecht. Ein ANDERER Reiter beginnt oben
  // (R23, Critique G1 P2); die Uebersicht stellt sich danach selbst auf die
  // laufende Stunde. Der Kopf klappt dabei nicht um: ein Reiterwechsel ist
  // keine Geste (die Kopf-Mechanik der Shell urteilt nur ueber Nutzer-Scrolls).
  const sameView = renderedView === activeView;
  renderedView = activeView;
  const oldPort = root?.querySelector('.schedule-body .page-scrollport');
  const keep = sameView && oldPort ? { top: oldPort.scrollTop, left: oldPort.scrollLeft } : null;
  // Repaint statt Neubau: wireTablist() haelt Klasse/aria-selected/tabindex der
  // schon bestehenden Knoepfe selbst nach (sync() loest dabei bewusst KEIN
  // erneutes onChange aus - activeView aendert sich hier ueber Wege, die die
  // Leiste selbst nie angeklickt haben, z. B. den FAB oder "Heute" im
  // Uebersicht-Tab).
  scheduleTablist?.sync(activeView);
  // KEIN LEERER REITER VORN (Critique R21, a3): ohne Schichtart gibt es nichts
  // zu ueberblicken, und der Start liegt auf "Schichtarten" (render()). Die
  // Uebersicht erscheint, sobald etwas angelegt ist - und bleibt sichtbar,
  // solange sie selbst gewaehlt ist (eine Adresse /schedule/overview).
  const overviewTab = root.querySelector('#schedule-tab-overview');
  if (overviewTab) overviewTab.hidden = planningNeedsShiftTypes() && activeView !== 'overview';
  const panel = activeView === 'shifts'
    ? shiftTypesPanel()
    : activeView === 'patterns'
      ? planningPanel()
      : activeView === 'overview'
        ? renderOverview()
        : renderStatistics();
  const body = root.querySelector('.schedule-body');
  body.replaceChildren();
  // Das Raster der Uebersicht bringt seinen Port selbst mit (renderOverview);
  // jeder andere Inhalt - auch Leer-, Start- und Fehlerzustand der
  // Uebersicht - scrollt im Inhaltsport.
  const grid = activeView === 'overview' && panel.includes('schedule-overview--grid');
  body.insertAdjacentHTML('beforeend', grid
    ? `<div class="schedule-content schedule-content--grid">${panel}</div>`
    : `<div class="schedule-content page-scrollport" data-scroll-port="schedule">${panel}</div>`);
  renderOverviewNav();
  renderTodayCard();
  updateScheduleFab();
  window.lucide?.createIcons({ el: body });
  if (grid) {
    wireScrollFade(body.querySelector('.schedule-overview__scroll'));
    wireOverviewScroll(body);
  }
  // Der Statistik-Zeitraum entsteht mit jedem renderPage() neu: der Schluessel
  // laesst die neue Kapsel von der Stelle der alten gleiten.
  const statRange = body.querySelector('.schedule-stat-range__choices');
  if (statRange) attachSegmentIndicator(statRange, { key: 'schedule-stat-range' });
  const port = body.querySelector('.page-scrollport');
  if (port && keep) {
    port.scrollTop = keep.top;
    port.scrollLeft = keep.left;
    const head = body.querySelector('.schedule-overview__head');
    if (head) head.scrollLeft = port.scrollLeft;
  }
  // Beim Oeffnen der Uebersicht (und bei "Heute") steht das Raster auf der
  // laufenden Stunde; Blaettern und Personenwahl behalten den Scrollstand.
  if (grid && overviewAlignPending) {
    alignOverviewToNow();
    if (!overview.loading) overviewAlignPending = false;
  }
}

// DER SLOT UEBER DEN REITERN TRAEGT NUR NOCH DIE UEBERSCHNEIDUNGS-WARNUNG.
// Bis R24 stand hier die Zeile „Heute" mit einer Marke je Eintrag - seit
// 2026-09-12 ueber JEDEM Reiter, damit der erste Block beim Wechsel nicht
// springt. Die Critique (G1-Schichtplan-P2-2) fand sie am falschen Ort: auf
// Schichtarten, Planung und Auswertung klebte sie ohne Abstand unter der
// Reiterlinie, und auf der Uebersicht - wo „heute" hingehoert - lag sie ueber
// dem Bild, weil die Seite zur laufenden Stunde rollt. Heute steht jetzt im
// Raster der Uebersicht (Tageskopf im Akzentkreis, Jetzt-Linie, die Bloecke
// selbst; jeder oeffnet das Detail), die Konfigurations-Reiter sind ruhig. Der
// Slot bleibt ein Geschwister von `.schedule-body`, gefuellt unabhaengig vom
// Reiter: die Warnung gilt fuer alle.
function renderTodayCard() {
  const slot = root?.querySelector('.schedule-today-slot');
  if (!slot) return;
  slot.replaceChildren();
  slot.insertAdjacentHTML('beforeend', renderScheduleWarnings());
}

// Drag ist NIE der einzige Weg (siehe utils/sortable.js) - die Auf/Ab-Knoepfe
// in shiftTypeFieldRow() bedienen dieselbe lokale Umsortierung tastaturbasiert.
// `onEnd` bleibt bewusst leer: SortableJS hat das DOM bereits physisch
// umgestellt, und wie beim Zyklustage-Editor schreibt erst der eigene
// Speichern-Klick etwas - keine Instanz-Nachverfolgung noetig, `renderPage()`
// ersetzt den ganzen Teilbaum bei jeder Aenderung ohnehin neu.
function wireShiftTypeFieldSortables(body) {
  body.querySelectorAll('[data-type-fields-rows]').forEach((listEl) => {
    makeSortable(listEl, { handle: '.schedule-type-field-row__handle', onEnd: () => {} }).catch(() => {});
  });
}

/**
 * Was der FAB auf einem Tab anlegt. Auf der Planung OHNE Schichtart
 * (planningNeedsShiftTypes(), Re-Critique 2026-09-28 A2 P2-6) nennt er das
 * Nomen, das fehlt - "Schichtart" - und oeffnet dessen Formular, statt in ein
 * Eintrag-Formular zu fuehren, das nichts zum Waehlen hat. Dieselbe Regel wie
 * die Entsorgung ohne Abfallart.
 */
function scheduleFabIntent(view = activeView) {
  // DIE UEBERSICHT HAT EINEN ANLEGEWEG (R23 S10, Critique G1 P3): sie ist der
  // Startreiter, und wer dort eine Luecke sieht, legt den Plan von hier an -
  // derselbe Dialog wie in der Planung, kein Umweg ueber den Reiter.
  const planned = view === 'overview' ? 'patterns' : view;
  const target = planned === 'patterns' && planningNeedsShiftTypes() ? 'shifts' : planned;
  return { view: target };
}

function updateScheduleFab() {
  if (!scheduleFab) return;
  const intent = scheduleFabIntent(activeView);
  // `aria-label` nennt die AKTION ("Schichtart erstellen", "Eintrag
  // hinzufuegen"), das angedockte Wort das NOMEN der Sache ("Schichtart",
  // "Eintrag") - wie jedes Modul (Komponenten-Kanon, Runde 7 D3; die
  // Verbphrase war mit 193px der breiteste Kopfknopf der App, Re-Critique
  // 2026-09-27 A8 P3-3). Nie der Tabname: ein eigenes Kurzwort ("Planning")
  // sah am Docking-Ort aus, als liesse sich der Tab selbst antippen (S-09).
  // R23 D14: „Eintrag" sagte nicht, was entsteht - die Planung legt
  // Schichtplaene an (Muster, Ausnahme, Zusatzschicht); das Nomen ist dasselbe
  // Wort, das die Ueberlappungswarnung schon benutzt.
  const labels = {
    shifts: t('schedule.createShiftType'),
    patterns: t('schedule.addPlan'),
  };
  const nouns = {
    shifts: t('newLabel.scheduleShiftType'),
    patterns: t('newLabel.schedulePlan'),
  };
  setPageFabAction(scheduleFab, {
    label: labels[intent.view],
    // Auf den Lese-Tabs versteckt, aber mit Nomen: ohne `data-dock-label`
    // dockte der Knopf nach einem Einstieg ueber Statistik/Uebersicht nie an.
    dockLabel: nouns[intent.view] || scheduleFab.dataset.dockLabel || nouns.shifts,
    // Die Auswertung ist eine reine Leseansicht - kein "Anlegen"; die
    // Uebersicht legt seit R23 einen Plan an (scheduleFabIntent). Ausgeblendet ist nicht dasselbe wie unerreichbar (siehe readOnly()/
    // action()) - der Handler bleibt trotzdem gesperrt.
    hidden: readOnly() || activeView === 'statistics',
    onClick: () => openScheduleCreateModal(scheduleFabIntent(activeView).view),
  });
}

/**
 * Bearbeitet eine ganze Gruppe (siehe overrideGroups()) statt eines einzelnen
 * Tages - auch ein Einzeltag ist nur eine Gruppe der Groesse 1. Von/Bis sind
 * bewusst EDITIERBAR (anders als frueher, wo nur das Datum stand): die Reihe
 * so anzupassen, wie man sie angelegt hat, statt sie erst zu loeschen und neu
 * zu fuellen, ist genau die Bedienung, die das Nutzer-Feedback nach dem
 * Live-Test verlangt hat. `saveCreatedSchedule()` gleicht Erweiterung und
 * Verkuerzung der Spanne beim Speichern automatisch ab (fill + Rest-Deltas).
 */
function openOverrideEditModal(group) {
  const type = state.types.find((item) => Number(item.id) === Number(group.shift_type_id));
  const content = '<form id="schedule-create-form" novalidate class="form-stack schedule-modal-form" data-form="override-edit">'
    + '<input type="hidden" name="user_id" value="' + esc(String(group.user_id)) + '">'
    + '<input type="hidden" name="original_from" value="' + esc(group.from) + '">'
    + '<input type="hidden" name="original_to" value="' + esc(group.to) + '">'
    + formField(t('schedule.owner'), '<input class="form-input" readonly value="' + esc(userName(group.user_id)) + '">')
    + formField(t('schedule.rangeFrom'), '<yuvomi-datepicker required name="from" type="date" label="' + esc(t('schedule.rangeFrom')) + '" value="' + esc(group.from) + '"></yuvomi-datepicker>')
    + formField(t('schedule.rangeTo'), '<yuvomi-datepicker required name="to" type="date" label="' + esc(t('schedule.rangeTo')) + '" value="' + esc(group.to) + '"></yuvomi-datepicker>')
    + formField(t('schedule.shiftType'), '<select class="form-input" name="shift_type_id">' + typeOptions(type?.id ?? null) + '</select>')
    + formField(t('schedule.note'), '<input class="form-input" name="note" maxlength="5000" value="' + esc(group.note ?? '') + '">')
    + dayRowFieldsHtml(type?.id ?? null, group.field_values)
    + '<div class="modal-panel__footer modal-panel__footer--plain"><button type="button" class="btn btn--secondary" data-action="close-modal">' + esc(t('common.cancel')) + '</button><button type="submit" class="btn btn--primary">' + esc(t('schedule.save')) + '</button></div></form>';
  openModal({
    title: t('schedule.editOverride'),
    size: 'md',
    content,
    onSave: (modal) => {
      const form = modal.querySelector('#schedule-create-form');
      wireOccurrenceFieldReactivity(form);
      wireRangeFollow(form);
      form?.addEventListener('submit', saveCreatedSchedule);
    },
  });
}

// Die Override-/Extra-Modale haengen am document.body, ausserhalb von `root` -
// der Klick-/Change-Delegierte in renderShell() erreicht sie nicht, deshalb
// hier eigens verdrahtet (derselbe Grund wie pick-shift-icon). Ein Feld-
// Unterblock direkt nach dem Schichttyp-Feld, neu gebaut bei jedem Wechsel -
// dieselbe dayRowFieldsHtml(), die auch der Zyklustage-Editor benutzt.
// JEDES [name="shift_type_id"] im Bereich wird verdrahtet, nicht nur das
// erste - das gemeinsame Anlege-Formular (openScheduleCreateModal) traegt
// zwei davon (Ersetzen/Hinzufuegen, je ein eigenes <fieldset>, per
// disabled/hidden nur eines davon aktiv), und jedes braucht seinen eigenen,
// auf sein EIGENES Fieldset begrenzten Feld-Unterblock.
function wireOccurrenceFieldReactivity(scope) {
  scope?.querySelectorAll('[name="shift_type_id"]').forEach((select) => {
    select.addEventListener('change', () => {
      const container = select.closest('fieldset') ?? select.closest('form');
      const existing = container?.querySelector('[data-day-row-fields]');
      const html = dayRowFieldsHtml(select.value);
      if (existing) {
        existing.insertAdjacentHTML('afterend', html);
        existing.remove();
      } else if (html) select.closest('.form-field')?.insertAdjacentHTML('afterend', html);
      window.lucide?.createIcons({ el: container });
    });
  });
}

/**
 * Additiv zu Muster/Override, deshalb ein eigenes, kleineres Formular statt
 * einer weiteren Verzweigung in openScheduleCreateModal(). Eine Gruppe statt
 * einer einzelnen Zeile - wie openOverrideEditModal(), eine einzelne Zusatz-
 * schicht ist nur eine Gruppe der Groesse 1 (from === to). Extras haben aber
 * kein ON CONFLICT wie Overrides: das Speichern legt fuer den neuen Zeitraum
 * zuerst frische Zeilen an und loescht die alten IDs erst danach - schlaegt
 * das Anlegen fehl, bleiben hoechstens Duplikate statt eines Datenverlusts.
 */
function openExtraGroupEditModal(group) {
  const content = '<form id="schedule-create-form" novalidate class="form-stack schedule-modal-form" data-form="extra-edit-range">'
    + '<input type="hidden" name="ids" value="' + esc(group.ids.join(',')) + '">'
    + '<input type="hidden" name="user_id" value="' + esc(String(group.user_id)) + '">'
    + formField(t('schedule.owner'), '<input class="form-input" readonly value="' + esc(userName(group.user_id)) + '">')
    + formField(t('schedule.rangeFrom'), '<yuvomi-datepicker required name="from" type="date" label="' + esc(t('schedule.rangeFrom')) + '" value="' + esc(group.from) + '"></yuvomi-datepicker>')
    + formField(t('schedule.rangeTo'), '<yuvomi-datepicker required name="to" type="date" label="' + esc(t('schedule.rangeTo')) + '" value="' + esc(group.to) + '"></yuvomi-datepicker>')
    + formField(t('schedule.shiftType'), '<select class="form-input" required name="shift_type_id">' + typeOptions(group.shift_type_id, false) + '</select>')
    + formField(t('schedule.note'), '<input class="form-input" name="note" maxlength="5000" value="' + esc(group.note ?? '') + '">')
    + reminderOffsetField(group.reminder_offset_minutes)
    + dayRowFieldsHtml(group.shift_type_id, group.field_values)
    + '<div class="modal-panel__footer modal-panel__footer--plain"><button type="button" class="btn btn--secondary" data-action="close-modal">' + esc(t('common.cancel')) + '</button><button type="submit" class="btn btn--primary">' + esc(t('schedule.save')) + '</button></div></form>';
  openModal({
    title: t('schedule.editExtraShift'),
    size: 'md',
    content,
    onSave: (modal) => {
      const form = modal.querySelector('#schedule-create-form');
      form?.querySelector('[name="reminder_enabled"]')?.addEventListener('change', (event) => {
        form.querySelector('[name="reminder_offset_minutes"]').disabled = !event.currentTarget.checked;
      });
      wireOccurrenceFieldReactivity(form);
      wireRangeFollow(form);
      form?.addEventListener('submit', saveCreatedSchedule);
    },
  });
}

function openScheduleCreateModal(view, { mode = 'pattern' } = {}) {
  let title;
  let content;
  if (view === 'shifts') {
    title = t('schedule.createShiftType');
    content = '<form id="schedule-create-form" novalidate class="form-stack schedule-modal-form" data-form="shift-create">'
      + formField(t('schedule.preset'), '<select class="form-input" name="shift_preset">' + shiftPresetOptions() + '</select>')
      + shiftFields()
      + '<div class="modal-panel__footer modal-panel__footer--plain"><button type="button" class="btn btn--secondary" data-action="close-modal">' + esc(t('common.cancel')) + '</button><button type="submit" class="btn btn--primary">' + esc(t('common.add')) + '</button></div></form>';
  } else if (view === 'patterns') {
    // EIN Formular fuer drei Faelle statt drei getrennter Modale: eine
    // wiederkehrende Rotation (Muster), eine einmalige ERSETZUNG eines Tages
    // (frueher "Override", ersetzt was das Muster sagt - NULL ist ein
    // ausdruecklich freier Tag) und eine einmalige ZUSAETZLICHE Schicht
    // (Extra, stapelt sich immer, egal was sonst an dem Tag steht). EIN
    // dreiteiliger Umschalter (.segmented, wie schedule-stat-range__choices)
    // statt zweier verschachtelter Kippschalter - jeder Modus lebt in einem
    // eigenen <fieldset>, das ausser dem aktiven immer disabled ist. Das ist
    // absichtlich mehr als Kosmetik: ein disabled fieldset nimmt FormData UND
    // die native Validierung automatisch aus - ein verstecktes, aber weiterhin
    // required und aktives Feld (wie zuvor "name") blockiert sonst den Submit
    // lautlos, weil Chromium ein unsichtbares Pflichtfeld nicht fokussieren
    // kann, um den Fehler zu zeigen.
    title = t('schedule.addEntry');
    const modes = [['pattern', 'schedule.pattern'], ['replace', 'schedule.override'], ['add', 'schedule.extraBadgeLabel']];
    content = '<form id="schedule-create-form" novalidate class="form-stack schedule-modal-form" data-form="pattern-create">'
      + formField(t('schedule.owner'), '<select class="form-input" required name="user_id">' + userOptions(selectedOwner()) + '</select>')
      // data-dirty-ignore (S-14): merely switching the segmented Pattern/
      // Override/Extra control rewrites this hidden value - without the
      // opt-out, modal.js's dirty guard read that as a real change and
      // prompted "Discard changes?" on Escape even though nothing was typed.
      + '<input type="hidden" name="mode" value="' + esc(mode) + '" data-dirty-ignore>'
      // Kein zweites sichtbares Label hier - der Modaltitel sagt bereits
      // "Add entry", ein identisches Label direkt darunter war reine
      // Wiederholung. `aria-label` traegt den Kontext weiterhin fuer
      // Screenreader, ohne ihn ein zweites Mal sichtbar zu zeigen.
      + '<div class="segmented schedule-create-mode" role="group" aria-label="' + esc(t('schedule.addEntry')) + '">'
      + modes.map(([value, key]) => '<button type="button" class="segmented__item' + (mode === value ? ' is-active' : '') + '" data-mode="' + value + '" aria-pressed="' + (mode === value ? 'true' : 'false') + '">' + esc(t(key)) + '</button>').join('')
      + '</div>'
      + '<fieldset data-field="mode-pattern"' + (mode === 'pattern' ? '' : ' hidden disabled') + '>' + patternFields() + '</fieldset>'
      // Kein Einzeltag-/Zeitraum-Umschalter mehr: ein einzelner Tag ist einfach
      // ein Zeitraum, dessen Von und Bis gleich sind (beide defaulten auf
      // heute) - dieselbe Sache doppelt abzufragen war die eigentliche
      // Redundanz. saveCreatedSchedule() entscheidet an einer Stelle
      // (range_from === range_to), ob der Einzeltag-Endpunkt oder /fill mit
      // Rueckfrage genommen wird - fuer den haeufigen Einzeltag-Fall aendert
      // sich am Verhalten nichts.
      + '<fieldset data-field="one-time-shared"' + (mode === 'pattern' ? ' hidden disabled' : '') + '>'
      + formField(t('schedule.rangeFrom'), '<yuvomi-datepicker name="range_from" type="date" label="' + esc(t('schedule.rangeFrom')) + '" value="' + esc(todayKey()) + '"></yuvomi-datepicker>')
      + formField(t('schedule.rangeTo'), '<yuvomi-datepicker name="range_to" type="date" label="' + esc(t('schedule.rangeTo')) + '" value="' + esc(todayKey()) + '"></yuvomi-datepicker>')
      + formField(t('schedule.note'), '<input class="form-input" name="note" maxlength="5000">')
      + '</fieldset>'
      // Zwei Auswahlfelder, nicht eins: ein Override darf frei sein (NULL,
      // schedule_overrides.shift_type_id ist nullable), ein Extra nicht
      // (schedule_extra_shifts.shift_type_id ist NOT NULL) - deshalb traegt
      // nur die Ersetzen-Variante die Option "Freier Tag".
      + '<fieldset data-field="mode-replace"' + (mode === 'replace' ? '' : ' hidden disabled') + '>' + formField(t('schedule.shiftType'), '<select class="form-input" name="shift_type_id">' + typeOptions(null) + '</select>') + '</fieldset>'
      // Anders als "Ersetzen" (dessen freier Tag defaultet, also nie eigene
      // Felder traegt) waehlt ein natives <select> ohne `includeFree` und ohne
      // explizit markierte Auswahl (typeOptions(null, false)) schon selbst den
      // ERSTEN echten Schichttyp - der Feld-Unterblock muss also von Anfang an
      // zu GENAU diesem (impliziten) Typ passen, nicht erst nach dem ersten
      // manuellen Wechsel (der einzige Moment, in dem
      // wireOccurrenceFieldReactivity() ihn bisher nachzog). Dieselbe
      // Reihenfolge wie openExtraGroupEditModal(): Reminder-Feld, dann der
      // Feld-Unterblock.
      // S-02/S-07: ohne einen einzigen Schichttyp ist typeOptions(null, false)
      // ein <select> mit NULL Optionen - ein Klick auf Speichern landete bisher
      // beim Server, der den rohen Text "shift_type_id must be a positive
      // number." zurueckgab. `required` laesst den Browser das jetzt selbst
      // verhindern, der Hinweis ersetzt das leere <select> ganz (ein leerer
      // Waehler ist kein Formularfeld, das ausfuellbar waere), und der
      // Speichern-Knopf bleibt bedienbar (Dialogregel D4, R24): wer ohne Typ
      // absendet, bekommt den Hinweis als Meldung (saveCreatedSchedule,
      // reportMissingShiftTypes) - kein Absenden ohne Typ, kein grauer Knopf,
      // der nicht sagt, was fehlt.
      + '<fieldset data-field="mode-add"' + (mode === 'add' ? '' : ' hidden disabled') + '>' + (state.types.length
        ? formField(t('schedule.shiftType'), '<select class="form-input" required name="shift_type_id">' + typeOptions(null, false) + '</select>')
        : '<p class="form-hint schedule-no-types-hint">' + esc(t('schedule.noShiftTypesHint')) + '</p>')
      + reminderOffsetField(null) + dayRowFieldsHtml(state.types[0]?.id ?? null) + '</fieldset>'
      + '<div class="modal-panel__footer modal-panel__footer--plain"><button type="button" class="btn btn--secondary" data-action="close-modal">' + esc(t('common.cancel')) + '</button><button type="submit" class="btn btn--primary" data-role="save-entry">' + esc(t('common.add')) + '</button></div></form>';
  }
  openModal({
    staged: true, // Buehne zuerst, Felder nach dem ersten Bild (modal.js, R21 a6)
    title,
    size: 'md',
    content,
    onSave: (modal) => {
      const form = modal.querySelector('#schedule-create-form');
      form?.querySelector('[name="shift_preset"]')?.addEventListener('change', () => applyShiftPreset(form));
      wireColorPicker(form);
      // Wie der Fuell-Umschalter direkt darunter: das Modal haengt an
      // document.body, ausserhalb von `root` - der Klick-Delegierte in
      // action() erreicht es nicht, also eigens verdrahten.
      form?.querySelector('[data-action="pick-shift-icon"]')?.addEventListener('click', (event) => pickShiftIcon(event.currentTarget));
      // Ein dreiteiliger Umschalter statt zweier verschachtelter Kippschalter:
      // jeder Klick setzt `hidden` UND `disabled` gemeinsam auf jedem
      // <fieldset> - `disabled` ist der eigentliche Fix, nicht nur Kosmetik,
      // siehe Kommentar oben an der Formularerzeugung.
      // Die Kapsel des Umschalters gleitet wie jede Segmentleiste (Kanon,
      // Runde 7 D8) und folgt dem Klassenwechsel unten selbst.
      const modeBar = form?.querySelector('.schedule-create-mode');
      if (modeBar) attachSegmentIndicator(modeBar);
      form?.querySelectorAll('[data-mode]').forEach((button) => {
        button.addEventListener('click', () => {
          const mode = button.dataset.mode;
          form.querySelector('[name="mode"]').value = mode;
          form.querySelectorAll('[data-mode]').forEach((item) => {
            const active = item.dataset.mode === mode;
            item.classList.toggle('is-active', active);
            item.setAttribute('aria-pressed', String(active));
          });
          const setGroup = (field, enabled) => {
            const fieldset = form.querySelector('[data-field="' + field + '"]');
            fieldset.hidden = !enabled;
            fieldset.disabled = !enabled;
          };
          setGroup('mode-pattern', mode === 'pattern');
          setGroup('one-time-shared', mode !== 'pattern');
          setGroup('mode-replace', mode === 'replace');
          setGroup('mode-add', mode === 'add');
        });
      });
      form?.querySelector('[name="reminder_enabled"]')?.addEventListener('change', (event) => {
        form.querySelector('[name="reminder_offset_minutes"]').disabled = !event.currentTarget.checked;
      });
      wireOccurrenceFieldReactivity(form);
      wireRangeFollow(form);
      form?.addEventListener('submit', saveCreatedSchedule);
    },
  });
}

// `[data-field-value]`-Eingaben tragen bewusst kein `name` - ihr Schluessel
// ist die Feld-Id, nicht ein fester Formularname, deshalb liest sie die
// native FormData() nicht mit. Auf den uebergebenen Bereich begrenzt statt
// das ganze Formular zu durchsuchen: das gemeinsame Anlege-Formular haelt
// bis zu zwei Feld-Unterbloecke gleichzeitig im DOM (Ersetzen/Hinzufuegen je
// eigenes <fieldset>), nur einer davon aktiv - sonst laesen bereits
// getippte, aber inzwischen verlassene Werte des anderen Modus mit hinein.
function collectFieldValues(scope) {
  const values = {};
  scope?.querySelectorAll('[data-field-value]').forEach((input) => {
    if (input.value.trim()) values[input.dataset.fieldValue] = input.value.trim();
  });
  return values;
}

/**
 * "Extra" ohne einen einzigen Schichttyp (S-02/S-07): der Primaerknopf bleibt
 * bedienbar (D4), und das Absenden meldet sich an der Stelle, an der sonst die
 * Typ-Auswahl stuende - der Hinweis wird zur Meldung und nimmt den Fokus.
 * @returns {boolean} true, wenn nichts gesendet werden darf
 */
function reportMissingShiftTypes(form) {
  if (form?.dataset.form !== 'pattern-create') return false;
  if (form.querySelector('[name="mode"]')?.value !== 'add' || state.types.length) return false;
  const hint = form.querySelector('.schedule-no-types-hint');
  if (!hint) return false;
  hint.classList.add('form-hint--danger');
  hint.setAttribute('role', 'alert');
  hint.tabIndex = -1;
  hint.focus({ preventScroll: false });
  return true;
}

async function saveCreatedSchedule(event) {
  event.preventDefault();
  const form = event.currentTarget;
  // KEINE BROWSER-BLASEN (Critique R21, Muster der Gesundheit): das Formular
  // traegt `novalidate`, die Regeln des Markups melden sich am Feld.
  if (reportFieldErrors(constraintErrors(form))) return;
  if (reportMissingShiftTypes(form)) return;
  const data = formData(form);
  if (reportReversedRange(form, data)) return;
  // Der Dialog, aus dem gesendet wird - VOR der ersten Rueckfrage und Anfrage
  // festgehalten: geschlossen wird am Ende nur er, nicht einer, der waehrend
  // der Anfrage aufgegangen ist (#1997).
  const modalContext = captureModalContext();
  try {
    if (form.dataset.form === 'shift-create') await api.post('/schedule/shift-types', data);
    if (form.dataset.form === 'pattern-create') {
      if (data.mode === 'pattern') {
        data.user_id = Number(data.user_id);
        data.cycle_length = Number(data.cycle_length);
        data.is_active = form.elements.is_active.checked;
        // S-05: eine neue AKTIVE Karte, die eine bestehende aktive Karte
        // derselben Person ueberschneidet, flippt jede Ansicht sofort auf sich
        // selbst (server-seitig gewinnt "valid_from DESC, id DESC" - siehe
        // resolveWinningPatternId()) - bisher war der Ueberlappungs-Banner das
        // einzige (nachtraegliche) Signal dafuer. Eine inaktive Karte kann
        // nichts ueberschreiben, deshalb kein Check in diesem Zweig.
        if (data.is_active) {
          const overlap = findOverlappingActivePattern(state.patterns, data.user_id, data.valid_from || null, data.valid_until || null);
          if (overlap) {
            // confirmOverModal statt confirmModal: dieses Anlege-Formular ist
            // noch offen (siehe der gleiche Grund am "replace"-Zweig unten) -
            // "Abbrechen" soll die getippten Felder nicht loeschen.
            //
            // closeOnConfirm: false (Review zu #1099) - der Schreibversuch
            // (api.post weiter unten) laeuft ERST NACH der Bestaetigung.
            // Schloesse confirmOverModal hier schon selbst, waere das
            // Formular bei einem fehlgeschlagenen POST bereits weg, und der
            // Fehler-Toast erschiene ueber einer leeren Seite statt ueber dem
            // noch getippten Formular. Der gemeinsame Erfolgspfad am Ende von
            // saveCreatedSchedule() schliesst stattdessen.
            const confirmed = await confirmOverModal(
              t('schedule.patternOverlapConfirmTitle', { user: userName(data.user_id) }),
              { confirmLabel: t('schedule.patternOverlapConfirmAction'), detail: t('schedule.patternOverlapConfirmDetail', { name: overlap.name }), closeOnConfirm: false },
            );
            if (!confirmed) return;
          }
        }
        await api.post('/schedule/patterns', data);
      } else if (data.mode === 'replace') {
        const userId = Number(data.user_id);
        const shiftTypeId = data.shift_type_id ? Number(data.shift_type_id) : null;
        const fieldValues = collectFieldValues(form.querySelector('[data-field="mode-replace"]'));
        // Kein Umschalter mehr - ein einzelner Tag ist einfach ein Zeitraum,
        // dessen Von und Bis gleich sind. Nur ein echter Mehrtagesbereich
        // bekommt die Rueckfrage, das entspricht dem bisherigen Verhalten
        // fuer den (haeufigeren) Einzeltag-Fall unveraendert.
        if (data.range_from === data.range_to) {
          await api.put('/schedule/overrides/' + encodeURIComponent(data.range_from), { user_id: userId, shift_type_id: shiftTypeId, note: data.note, field_values: fieldValues });
        } else {
          const type = state.types.find((item) => Number(item.id) === shiftTypeId);
          const typeLabel = type ? (shiftTypeLabel(type)) : t('schedule.freeDay');
          // confirmOverModal statt confirmModal: dieser Aufruf laeuft WAEHREND
          // das Anlege-Formular noch offen ist. confirmModal haengt an
          // openModal, und das schliesst ein bereits offenes Modal mit
          // `force: true` weg (kein Stacking) - "Abbrechen" hier, der einzige
          // Grund ueberhaupt nachzufragen, vernichtete damit lautlos jedes
          // getippte Feld. confirmOverModal parkt das Formular stattdessen und
          // gibt es bei "Abbrechen" unveraendert zurueck (H-3).
          //
          // closeOnConfirm: false (Review zu #1099) - der Schreibversuch laeuft
          // ERST NACH der Bestaetigung. Schloesse confirmOverModal hier schon
          // selbst, waere das Formular bei einem fehlgeschlagenen POST bereits
          // weg, und der Fehler-Toast erschiene ueber einer leeren Seite statt
          // ueber dem noch getippten Formular. Der gemeinsame Erfolgspfad am
          // Ende von saveCreatedSchedule() schliesst stattdessen.
          const confirmed = await confirmOverModal(
            t('schedule.fillRangeConfirmTitle'),
            { confirmLabel: t('schedule.fillRange'), detail: t('schedule.fillRangeConfirmDetail', { from: dateText(data.range_from), to: dateText(data.range_to), type: typeLabel }), closeOnConfirm: false },
          );
          if (!confirmed) return;
          await api.post('/schedule/overrides/fill', { user_id: userId, from: data.range_from, to: data.range_to, shift_type_id: shiftTypeId, note: data.note, field_values: fieldValues });
        }
      } else {
        const payload = {
          user_id: Number(data.user_id),
          shift_type_id: Number(data.shift_type_id),
          note: data.note,
          reminder_offset_minutes: form.elements.reminder_enabled.checked ? Number(data.reminder_offset_minutes) : null,
          field_values: collectFieldValues(form.querySelector('[data-field="mode-add"]')),
        };
        if (data.range_from === data.range_to) {
          await api.post('/schedule/extras', { ...payload, date_key: data.range_from });
        } else {
          await api.post('/schedule/extras/fill', { ...payload, from: data.range_from, to: data.range_to });
        }
      }
    }
    if (form.dataset.form === 'override-edit') {
      const userId = Number(data.user_id);
      const shiftTypeId = data.shift_type_id ? Number(data.shift_type_id) : null;
      const type = state.types.find((item) => Number(item.id) === shiftTypeId);
      const typeLabel = type ? (shiftTypeLabel(type)) : t('schedule.freeDay');
      const fieldValues = collectFieldValues(form);
      // Gleicher Grund wie im "replace"-Zweig oben: das Editier-Formular ist
      // beim Speichern noch offen, confirmOverModal parkt es statt es beim
      // Nachfragen zu vernichten (H-3). closeOnConfirm: false aus demselben
      // Grund wie dort (Review zu #1099): der Schreibversuch folgt erst nach
      // der Bestaetigung, und ein fehlgeschlagener POST soll das Formular
      // noch vorfinden, nicht ein bereits geschlossenes Modal.
      const confirmed = await confirmOverModal(
        t('schedule.fillRangeConfirmTitle'),
        { confirmLabel: t('schedule.save'), detail: t('schedule.fillRangeConfirmDetail', { from: dateText(data.from), to: dateText(data.to), type: typeLabel }), closeOnConfirm: false },
      );
      if (!confirmed) return;
      await api.post('/schedule/overrides/fill', { user_id: userId, from: data.from, to: data.to, shift_type_id: shiftTypeId, note: data.note, field_values: fieldValues });
      // Was ausserhalb der neuen Spanne lag, aber zur alten gehoerte, muss weg -
      // sonst bliebe ein verkuerztes Ende als Karteileiche stehen (fill fasst
      // nur die neue Spanne an, nie das, was davor oder danach lag).
      const leftovers = rangeDifference(data.original_from, data.original_to, data.from, data.to);
      for (const span of leftovers) {
        await api.delete(`/schedule/overrides?user_id=${userId}&from=${span.from}&to=${span.to}`);
      }
    }
    if (form.dataset.form === 'extra-edit-range') {
      const payload = {
        user_id: Number(data.user_id),
        shift_type_id: Number(data.shift_type_id),
        note: data.note,
        reminder_offset_minutes: form.elements.reminder_enabled.checked ? Number(data.reminder_offset_minutes) : null,
        field_values: collectFieldValues(form),
      };
      // Extras kennen kein ON CONFLICT wie Overrides - erst die neuen Zeilen
      // fuer den (moeglicherweise verschobenen/veraenderten) Zeitraum anlegen,
      // dann die alten IDs loeschen. In dieser Reihenfolge kostet ein
      // fehlgeschlagener zweiter Schritt hoechstens ein Duplikat, nie einen
      // Datenverlust.
      if (data.from === data.to) {
        await api.post('/schedule/extras', { ...payload, date_key: data.from });
      } else {
        await api.post('/schedule/extras/fill', { ...payload, from: data.from, to: data.to });
      }
      for (const id of data.ids.split(',')) {
        await api.delete(`/schedule/extras/${id}`);
      }
    }
    await reloadAfterSave(() => reloadAfterWrite());
    renderPage();
    await closeModal({ force: true, context: modalContext });
    window.yuvomi?.showToast(t('schedule.saved'), 'success');
  } catch (error) {
    // Der Dialog bleibt offen mit der Eingabe; nur der Satz.
    window.yuvomi?.showToast(scheduleErrorMessage(error), 'danger');
  }
}

// Eigenes, kleines Modal statt eines vierten Zweigs in saveCreatedSchedule():
// die Registrierung eines Feldes ist ein Ein-Feld-Formular ohne Beruehrung mit
// Mustern/Ausnahmen/Extras, ein weiterer Zweig dort haette nur die ohnehin
// schon grosse Funktion weiter aufgeblaeht.
function openCustomFieldModal(field = null) {
  const isEdit = Boolean(field);
  openModal({
    title: isEdit ? t('schedule.editCustomField') : t('schedule.createCustomField'),
    size: 'sm',
    initialFocus: dialogInitialFocus(isEdit),
    content: '<form id="schedule-custom-field-form" novalidate class="form-stack schedule-modal-form">'
      + formField(t('schedule.fieldName'), '<input class="form-input" required name="name" maxlength="100" value="' + esc(field?.name ?? '') + '">')
      + '<div class="modal-panel__footer modal-panel__footer--plain"><button type="button" class="btn btn--secondary" data-action="close-modal">' + esc(t('common.cancel')) + '</button><button type="submit" class="btn btn--primary">' + esc(t(isEdit ? 'schedule.save' : 'common.add')) + '</button></div></form>',
    onSave: (modal) => {
      modal.querySelector('#schedule-custom-field-form')?.addEventListener('submit', (event) => saveCustomField(event, field?.id ?? null));
    },
  });
}

async function saveCustomField(event, fieldId) {
  event.preventDefault();
  const form = event.currentTarget;
  // KEINE BROWSER-BLASEN (Critique R21, Muster der Gesundheit): das Formular
  // traegt `novalidate`, die Regeln des Markups melden sich am Feld.
  if (reportFieldErrors(constraintErrors(form))) return;
  const data = formData(form);
  const modalContext = captureModalContext();
  try {
    if (fieldId) await api.put(`/schedule/custom-fields/${fieldId}`, data);
    else await api.post('/schedule/custom-fields', data);
    await reloadAfterSave(() => reloadAfterWrite());
    renderPage();
    await closeModal({ force: true, context: modalContext });
    window.yuvomi?.showToast(t('schedule.saved'), 'success');
  } catch (error) {
    // Der Dialog bleibt offen mit der Eingabe; nur der Satz.
    window.yuvomi?.showToast(scheduleErrorMessage(error), 'danger');
  }
}

/**
 * Die rein lokalen Handgriffe der beiden Bearbeiten-Dialoge: Zeilen eines
 * Zyklustags und eigene Felder einer Schichtart hinzufuegen, entfernen,
 * umsortieren, das Symbol waehlen. Kein API-Aufruf - erst das EINE "Speichern"
 * des Dialogs schreibt. Die Dialoge haengen an document.body, ausserhalb von
 * `root`; der Klick-Delegierte der Seite erreicht sie nicht, deshalb verdrahtet
 * jeder Dialog diese Funktion selbst (wireEditorActions()).
 */
function editorAction(button) {
  const kind = button.dataset.action;
  if (kind === 'pick-shift-icon') { pickShiftIcon(button); return; }
  if (kind === 'add-pattern-day-row') {
    const rows = button.closest('[data-day-group]')?.querySelector('.schedule-day-rows');
    rows?.insertAdjacentHTML('beforeend', dayRowHtml(Number(button.dataset.position), null, true));
    if (rows) window.lucide?.createIcons({ el: rows });
    return;
  }
  if (kind === 'remove-pattern-day-row') {
    button.closest('[data-day-row]')?.remove();
    return;
  }
  if (kind === 'add-type-field') {
    const scope = button.closest('form');
    const container = scope?.querySelector('[data-type-fields-rows]');
    const picker = scope?.querySelector('[data-field-picker]');
    if (!container || !picker?.value) return;
    const field = state.customFields.find((item) => Number(item.id) === Number(picker.value));
    if (!field) return;
    container.querySelector('.u-meta')?.remove();
    // Ein Feld, das in DIESEM Dialog entfernt wurde, kommt mit seinem Haken
    // zurueck (removedOverlayState); ein neues beginnt ohne.
    const overlay = removedOverlayState.get(scope)?.get(String(field.id)) ?? false;
    container.insertAdjacentHTML('beforeend', shiftTypeFieldRow({ ...field, show_in_overlay: overlay }));
    syncTypeFieldPicker(scope);
    window.lucide?.createIcons({ el: container.parentElement });
    // War das das letzte waehlbare Feld, ist die Auswahl samt diesem Knopf
    // jetzt verborgen - der Fokus geht auf die neue Zeile statt ins Leere.
    if (button.closest('[hidden]')) container.lastElementChild?.querySelector('[data-action="remove-type-field"]')?.focus();
    return;
  }
  if (kind === 'remove-type-field') {
    const row = button.closest('[data-type-field-row]');
    const container = row?.closest('[data-type-fields-rows]');
    const scope = button.closest('form');
    if (row && scope) {
      if (!removedOverlayState.has(scope)) removedOverlayState.set(scope, new Map());
      removedOverlayState.get(scope).set(String(row.dataset.customFieldId), Boolean(row.querySelector('[data-show-in-overlay]')?.checked));
    }
    row?.remove();
    if (container && !container.children.length) container.insertAdjacentHTML('beforeend', '<p class="u-meta">' + esc(t('schedule.noFieldsAttached')) + '</p>');
    // Das entfernte Feld kehrt in die Auswahl zurueck (#1775).
    syncTypeFieldPicker(scope);
    return;
  }
  // Tastaturbedienbarer Reorder-Pfad neben dem Ziehen ueber makeSortable()
  // (utils/sortable.js verlangt genau das).
  if (kind === 'move-type-field') {
    const row = button.closest('[data-type-field-row]');
    const sibling = button.dataset.direction === 'up' ? row?.previousElementSibling : row?.nextElementSibling;
    if (!row || !sibling) return;
    if (button.dataset.direction === 'up') row.parentElement.insertBefore(row, sibling);
    else row.parentElement.insertBefore(sibling, row);
  }
}

function wireEditorActions(form) {
  wireColorPicker(form);
  form?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-action]');
    if (button && button.dataset.action !== 'close-modal') editorAction(button);
  });
}

/** Die eigenen Felder einer Schichtart, wie sie im Dialog gerade stehen. */
function collectShiftTypeFields(form) {
  const container = form.querySelector('[data-type-fields-rows]');
  if (!container) return null;
  return [...container.querySelectorAll('[data-type-field-row]')].map((row, index) => ({
    custom_field_id: Number(row.dataset.customFieldId),
    position: index,
    show_in_overlay: row.querySelector('[data-show-in-overlay]')?.checked ?? false,
  }));
}

/** Die Zyklustage, wie sie im Dialog gerade stehen - eine Zeile je Schicht. */
function collectPatternDays(form) {
  // Ohne die verborgenen Gruppen: das sind Tage jenseits der getippten
  // Zykluslaenge, die syncPatternDayGroups() nur zurueckhaelt.
  return [...form.querySelectorAll('[data-day-group]:not([hidden]) [data-day-row]')].map((row) => {
    const select = row.querySelector('[data-day]');
    return { position: Number(select.dataset.day), shift_type_id: select.value ? Number(select.value) : null, field_values: collectFieldValues(row) };
  });
}

/**
 * Stellt den Zyklustage-Editor auf die getippte Zykluslaenge ein: fehlende
 * Tage kommen leer dazu, ueberzaehlige werden VERBORGEN, nicht entfernt. Das
 * laeuft bei jedem Tastendruck im Laengenfeld: wer 7 durch 14 ersetzt, tippt
 * zuerst "1" - entfernte Gruppen kamen danach leer zurueck, und "Speichern"
 * schrieb die leeren Tage ueber die belegten (ebenso 7 -> 5 -> 7). Verborgene
 * Gruppen zaehlt collectPatternDays() nicht mit; waechst die Laenge wieder,
 * stehen sie mit ihren Schichten und Feldwerten wieder da.
 * So speichert EIN Knopf Angaben
 * und Tage zusammen - bis R17 musste man erst die Laenge speichern, um die
 * neuen Tage zu sehen, und die alte Laenge mit belegten Tagen wies der Server
 * ab. Die Zahl bleibt in den Grenzen des Felds (1-366); alles andere laesst
 * den Editor stehen und ueberlaesst die Meldung dem Feld.
 */
function syncPatternDayGroups(form) {
  const host = form.querySelector('[data-pattern-days]');
  const cycleLength = Number(formValue(form, 'cycle_length'));
  if (!host || !Number.isInteger(cycleLength) || cycleLength < 1 || cycleLength > 366) return;
  const groups = [...host.querySelectorAll('[data-day-group]')];
  for (const group of groups) group.hidden = Number(group.dataset.dayGroup) >= cycleLength;
  const window_ = { anchor: formValue(form, 'anchor_date'), cycleLength, validFrom: formValue(form, 'valid_from') || null, validUntil: formValue(form, 'valid_until') || null };
  for (let position = groups.length; position < cycleLength; position += 1) {
    host.insertAdjacentHTML('beforeend', dayGroupHtml(position, null, true, window_));
  }
  const hint = form.querySelector('[data-cycle-hint]');
  if (hint) hint.textContent = t('schedule.cycleDaysHint', { count: cycleLength });
  window.lucide?.createIcons({ el: host });
}

/**
 * Bearbeiten einer Schichtart: DERSELBE Dialog wie das Anlegen (Entscheidung
 * R17, E1) - dieselben Felder, derselbe Fuss "Abbrechen + Speichern". Die
 * eigenen Felder stehen als aufklappbarer Abschnitt darunter und gehen mit
 * demselben Knopf mit.
 */
function openShiftTypeEditModal(type) {
  const fieldsEditor = state.customFields.length ? shiftTypeFieldsEditor(type) : '';
  const content = '<form id="schedule-edit-form" novalidate class="form-stack schedule-modal-form" data-form="shift-update" data-id="' + type.id + '">'
    + shiftFields(type)
    + fieldsEditor
    + '<div class="modal-panel__footer modal-panel__footer--plain"><button type="button" class="btn btn--secondary" data-action="close-modal">' + esc(t('common.cancel')) + '</button><button type="submit" class="btn btn--primary">' + esc(t('schedule.save')) + '</button></div></form>';
  openModal({
    title: t('schedule.editShiftType'),
    size: 'md',
    content,
    onSave: (modal) => {
      const form = modal.querySelector('#schedule-edit-form');
      wireEditorActions(form);
      wireShiftTypeFieldSortables(form);
      form?.addEventListener('submit', saveShiftTypeEdit);
    },
  });
}

async function saveShiftTypeEdit(event) {
  event.preventDefault();
  const form = event.currentTarget;
  if (readOnly()) return;
  // KEINE BROWSER-BLASEN (Critique R21, Muster der Gesundheit): das Formular
  // traegt `novalidate`, die Regeln des Markups melden sich am Feld.
  if (reportFieldErrors(constraintErrors(form))) return;
  const id = form.dataset.id;
  // ZWEI Schreibvorgaenge hinter EINEM "Speichern": die Stammdaten und die
  // Felder. Scheitert der zweite (ein gewaehltes Feld wurde inzwischen
  // geloescht), ist der erste schon geschrieben.
  let typeSaved = false;
  const modalContext = captureModalContext();
  try {
    await api.put(`/schedule/shift-types/${id}`, formData(form));
    typeSaved = true;
    const fields = collectShiftTypeFields(form);
    if (fields) await api.put(`/schedule/shift-types/${id}/fields`, { fields });
    // Geschrieben ist: erst schliessen, dann neu bauen. Die Zeile mit dem
    // ausloesenden "Bearbeiten" entsteht dabei neu - refocusAfterRender()
    // zieht den Fokus dorthin nach statt ihn auf <body> fallen zu lassen.
    await closeModal({ force: true, context: modalContext });
    await reloadAfterSave(() => reloadAfterWrite());
    renderPage();
    refocusAfterRender();
    window.yuvomi?.showToast(t('schedule.saved'), 'success');
  } catch (error) {
    window.yuvomi?.showToast(scheduleErrorMessage(error), 'danger');
    // Halb geschrieben: die Seite unter dem Dialog zeigt den Stand des
    // Servers, nicht den von vor dem Speichern - sonst blieben Name, Zeit und
    // Farbe bis zum Neuladen verborgen geaendert. Der Dialog bleibt offen.
    if (typeSaved) {
      try { await reloadAfterWrite(); renderPage(); } catch { /* die Meldung oben steht schon */ }
    }
  }
}

/**
 * Bearbeiten eines Schichtplans: DERSELBE Dialog wie das Anlegen (Entscheidung
 * R17, E1), dazu die Zyklustage - und EIN "Speichern" fuer beides. Ohne
 * Schreibrecht ist er eine Leseansicht: alle Felder gesperrt, im Fuss nur
 * "Schliessen".
 */
function openPatternEditModal(pattern) {
  const writable = canWrite(pattern.user_id);
  const content = '<form id="schedule-edit-form" novalidate class="form-stack schedule-modal-form" data-form="pattern-update" data-id="' + pattern.id + '">'
    + formField(t('schedule.owner'), '<input class="form-input" readonly value="' + esc(userName(pattern.user_id)) + '">')
    + '<fieldset class="schedule-pattern-fields" data-field="pattern-fields"' + (writable ? '' : ' disabled') + '>' + patternFields(pattern) + '</fieldset>'
    + patternDaysEditorHtml(pattern, writable)
    + '<div class="modal-panel__footer modal-panel__footer--plain"><button type="button" class="btn btn--secondary" data-action="close-modal">' + esc(t(writable ? 'common.cancel' : 'common.close')) + '</button>'
    + (writable ? '<button type="submit" class="btn btn--primary">' + esc(t('schedule.save')) + '</button>' : '')
    + '</div></form>';
  openModal({
    title: writable ? t('schedule.editPattern') : pattern.name,
    size: 'md',
    content,
    dirtyGuard: writable,
    onSave: (modal) => {
      const form = modal.querySelector('#schedule-edit-form');
      if (!writable) return;
      wireEditorActions(form);
      const onFieldEdit = (event) => {
        const name = event.target?.getAttribute?.('name');
        if (name === 'cycle_length') syncPatternDayGroups(form);
        updateCycleDayHeadersFor(event.target);
      };
      form?.addEventListener('input', onFieldEdit);
      form?.addEventListener('change', (event) => {
        onFieldEdit(event);
        // Der gewaehlte Schichttyp entscheidet, welche Felder die Zeile zeigt -
        // ein Wechsel baut den Unterblock neu aus dem NEUEN Typ, ohne die
        // bereits getippten Werte anderer Zeilen anzufassen.
        if (!event.target.matches?.('[data-day]')) return;
        const row = event.target.closest('[data-day-row]');
        const existing = row?.querySelector('[data-day-row-fields]');
        const html = dayRowFieldsHtml(event.target.value);
        if (existing) {
          existing.insertAdjacentHTML('afterend', html);
          existing.remove();
        } else if (html) row.insertAdjacentHTML('beforeend', html);
        window.lucide?.createIcons({ el: row });
      });
      form?.addEventListener('submit', savePatternEdit);
    },
  });
}

/**
 * In welcher Reihenfolge Angaben und Tage geschrieben werden. Der Server
 * weist eine Zykluslaenge ab, die belegte Tage ausschliesst, und Tage jenseits
 * der gespeicherten Laenge: wird der Zyklus KUERZER, gehen deshalb zuerst die
 * Tage (alle innerhalb der neuen UND der alten Laenge), sonst zuerst die Angaben.
 */
function patternSaveOrder(oldCycleLength, newCycleLength) {
  return Number(newCycleLength) < Number(oldCycleLength) ? ['days', 'pattern'] : ['pattern', 'days'];
}

async function savePatternEdit(event) {
  event.preventDefault();
  const form = event.currentTarget;
  // KEINE BROWSER-BLASEN (Critique R21, Muster der Gesundheit): das Formular
  // traegt `novalidate`, die Regeln des Markups melden sich am Feld.
  if (reportFieldErrors(constraintErrors(form))) return;
  const id = form.dataset.id;
  const pattern = state.patterns.find((item) => Number(item.id) === Number(id));
  if (!pattern || !canWrite(pattern.user_id)) return;
  const data = formData(form);
  data.cycle_length = Number(data.cycle_length);
  data.is_active = form.elements.is_active.checked;
  const days = collectPatternDays(form);
  // S-02/S-37: vorab pruefen statt den Rohtext des Servers abzuwarten -
  // dieselbe Bedingung, die der Server durchsetzt (siehe
  // patternDaysExceedingCycleLength()), jetzt gegen die Tage IM DIALOG:
  // syncPatternDayGroups() haelt sie zur Laenge passend, die Pruefung faengt
  // den Rest (eine Laenge ausserhalb der Feldgrenzen laesst den Editor stehen).
  const conflict = patternDaysExceedingCycleLength(days.filter((day) => day.shift_type_id != null), data.cycle_length);
  if (conflict) {
    reportFieldError(form.querySelector('[name="cycle_length"]'), t('schedule.cycleLengthTooShort', conflict));
    return;
  }
  // VOR der Rueckfrage: confirmOverModal parkt diesen Dialog, und geschlossen
  // wird am Ende nur er (#1997).
  const modalContext = captureModalContext();
  try {
    // S-05: ein Umschalten von aus -> an kann denselben stillen
    // Ueberlappungs-Sieg ausloesen wie ein neu angelegter aktiver Plan.
    // confirmOverModal: dieser Dialog ist noch offen, "Abbrechen" soll die
    // getippten Felder nicht loeschen; closeOnConfirm: false, weil erst der
    // Erfolgspfad unten schliesst (siehe saveCreatedSchedule()).
    if (data.is_active && !pattern.is_active) {
      const overlap = findOverlappingActivePattern(state.patterns, pattern.user_id, data.valid_from || null, data.valid_until || null, pattern.id);
      if (overlap) {
        const confirmed = await confirmOverModal(
          t('schedule.patternOverlapConfirmTitle', { user: userName(pattern.user_id) }),
          { confirmLabel: t('schedule.patternOverlapConfirmAction'), detail: t('schedule.patternOverlapConfirmDetail', { name: overlap.name }), closeOnConfirm: false },
        );
        if (!confirmed) return;
      }
    }
    for (const step of patternSaveOrder(pattern.cycle_length, data.cycle_length)) {
      if (step === 'pattern') await api.put(`/schedule/patterns/${id}`, data);
      else await api.put(`/schedule/patterns/${id}/days`, { days });
    }
    // Geschrieben ist: erst schliessen, dann neu bauen. Die Zeile mit dem
    // ausloesenden "Bearbeiten" entsteht dabei neu - refocusAfterRender()
    // zieht den Fokus dorthin nach statt ihn auf <body> fallen zu lassen.
    await closeModal({ force: true, context: modalContext });
    await reloadAfterSave(() => reloadAfterWrite());
    renderPage();
    refocusAfterRender();
    window.yuvomi?.showToast(t('schedule.saved'), 'success');
  } catch (error) {
    // Zwei Schreibvorgaenge, kein gemeinsamer Abschluss: scheitert der zweite,
    // steht der erste schon. Der Dialog bleibt offen (die Eingabe ist nicht
    // verloren), die Seite dahinter zeigt den Stand des Servers.
    window.yuvomi?.showToast(scheduleErrorMessage(error), 'danger');
    try { await reloadAfterWrite(); renderPage(); } catch { /* der Toast oben nennt den Fehler */ }
  }
}

// Jede `data-action` dieser Seite, die NICHT schreibt (reine Navigation/
// Ansicht). Eine Positivliste, damit eine spaeter ergaenzte Schreib-Aktion
// standardmaessig gesperrt ist statt standardmaessig offen - die
// Markup-Unterdrueckung (readOnly()-Abfragen in den render*-Funktionen) ist die
// erste Verteidigungslinie, dieser Wachposten in action() die zweite (ein
// veralteter oder per Devtools wiederbelebter Knopf findet denselben Riegel).
// Selbes Muster wie READ_SAFE_ACTIONS in public/pages/waste.js.
const READ_SAFE_ACTIONS = new Set([
  'print-statistics', 'statistics-range', 'overview-week', 'overview-view-mode',
  'overview-people', 'overview-open-day',
  'retry-statistics', 'retry-overview',
  // S-17: nur ein Lesevorgang (openScheduleEntryDetailModal ruft nie eine
  // schreibende API) - auch ein Nur-lesen-Mitglied darf einen Eintrag ansehen.
  'view-schedule-entry',
  // Reine Navigation zum Schichtarten-Tab (Leerzustand der Planung).
  'go-to-shift-types',
  // Oeffnet den Plan-Dialog; ohne Schreibrecht ist er eine Leseansicht ohne
  // Speichern (openPatternEditModal()), und savePatternEdit() prueft selbst.
  'edit-pattern',
]);

async function action(event) {
  const button = event.currentTarget;
  if (readOnly() && !READ_SAFE_ACTIONS.has(button.dataset.action)) return;
  try {
    if (button.dataset.action === 'open-create') {
      openScheduleCreateModal(button.dataset.view || activeView);
      return;
    }
    if (button.dataset.action === 'go-to-shift-types') {
      navigateToView('shifts');
      return;
    }
    if (button.dataset.action === 'view-schedule-entry') {
      const entry = findScheduleEntry(button.dataset.scheduleKey);
      if (entry) openScheduleEntryDetailModal(entry);
      return;
    }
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
    if (button.dataset.action === 'quick-start-shifts') {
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
        await reloadAfterSave(() => reloadAfterWrite());
        renderPage();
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
    }
    if (button.dataset.action === 'pick-shift-icon') {
      await pickShiftIcon(button);
      return;
    }
    if (button.dataset.action === 'print-statistics') {
      window.print();
      return;
    }
    if (button.dataset.action === 'statistics-range') {
      // Zaehler und Zuruecksetzen stehen in setStatisticsRange() (Review zu #1099).
      setStatisticsRange(button.dataset.range);
      return;
    }
    // Wiederholen-CTA des Fehlerzustands (renderStatistics()/renderOverview()) -
    // laeuft ueber activateView(), denselben Weg wie ein Tab-Wechsel, damit
    // Ladezustand, Generationszaehler und Fehler-Rueckstellung an genau einer
    // Stelle bleiben statt hier verdoppelt zu werden.
    if (button.dataset.action === 'retry-statistics') {
      await activateView('statistics');
      return;
    }
    if (button.dataset.action === 'retry-overview') {
      await activateView('overview');
      return;
    }
    if (button.dataset.action === 'overview-week') {
      const step = overview.viewMode === 'day' ? 1 : 7;
      const days = button.dataset.direction === 'prev' ? -step : button.dataset.direction === 'next' ? step : null;
      // Richtung des Schritts; "Heute" kommt von dort, wo heute liegt
      // (Tagesschluessel vergleichen sich als Text).
      const today = todayKey();
      const towards = days ? Math.sign(days) : (today === overview.weekCursor ? 0 : (today < overview.weekCursor ? -1 : 1));
      setOverview({ ...overview, weekCursor: days ? addLocalDays(overview.weekCursor, days) : today });
      if (!days) overviewAlignPending = true;
      // Der Stepper entsteht mit dem Neuaufbau neu: wer per Tastatur blaettert
      // (Pfeile oder Enter), behaelt den Fokus auf demselben Pfeil, statt auf
      // <body> zu fallen (Critique R21, Persona Alex).
      // Gefragt wird der FOKUSSIERTE Teil, nicht der ausgeloeste: die
      // Pfeiltasten (wirePeriodArrowKeys) loesen den anderen Pfeil aus, waehrend
      // der Fokus bleibt, wo er war - mit dem Ausloeser verglichen fiel er nach
      // Links auf "weiter" auf <body> (gemessen R24 S7b).
      const focused = document.activeElement?.closest?.('[data-action="overview-week"]');
      const keepFocus = focused && focused.dataset.direction !== 'today' ? focused.dataset.direction : null;
      await activateView('overview', { step: towards });
      if (keepFocus) root?.querySelector(`[data-action="overview-week"][data-direction="${keepFocus}"]`)?.focus();
      return;
    }
    if (button.dataset.action === 'overview-people') {
      openOverviewPeople();
      return;
    }
    if (button.dataset.action === 'overview-open-day') {
      setOverview({ ...overview, viewMode: 'day', weekCursor: button.dataset.date });
      saveOverviewViewMode(overview.viewMode);
      renderPage();
      root?.querySelector('[data-action="overview-view-mode"][data-mode="day"]')?.focus();
      return;
    }
    if (button.dataset.action === 'overview-view-mode') {
      // Das Segment entsteht im Kopf neu: der Fokus geht auf den neuen Knopf,
      // statt auf <body> zu fallen (R24 S7b).
      const hadFocus = document.activeElement === button;
      setOverview({ ...overview, viewMode: button.dataset.mode });
      saveOverviewViewMode(overview.viewMode);
      renderPage();
      if (hadFocus) root?.querySelector(`[data-action="overview-view-mode"][data-mode="${overview.viewMode}"]`)?.focus();
      return;
    }
    if (button.dataset.action === 'edit-shift-type') {
      const type = state.types.find((item) => Number(item.id) === Number(button.dataset.id));
      if (type && canEditType(type)) openShiftTypeEditModal(type);
      return;
    }
    if (button.dataset.action === 'edit-pattern') {
      const pattern = state.patterns.find((item) => Number(item.id) === Number(button.dataset.id));
      if (pattern) openPatternEditModal(pattern);
      return;
    }
    if (button.dataset.action === 'edit-override') {
      const group = overrideGroups().find((item) => item.from === button.dataset.from && Number(item.user_id) === Number(button.dataset.userId));
      if (group) openOverrideEditModal(group);
      return;
    }
    // Ob auf diesem Weg eine Rueckfrage geschlossen wurde. Das gemeinsame
    // `renderPage()` am Ende erreichen auch Zweige ohne Dialog - dort griffe
    // `refocusAfterRender()` auf den Merker eines frueheren zurueck (#1083).
    let gefragt = false;
    // Bisher die einzige Loeschung im Modul ohne Rueckfrage (S-01) - Muster,
    // Override-Bereich, Extra-Bereich und Eigenes Feld fragen alle schon nach,
    // ein Schichttyp verschwand mit einem Klick, ohne Undo. Derselbe
    // confirmModal-Aufbau wie 'delete-pattern' direkt unten.
    if (button.dataset.action === 'delete-shift') {
      const type = state.types.find((item) => Number(item.id) === Number(button.dataset.id));
      const confirmed = await confirmModal(
        t('schedule.deleteShiftTypeTitle'),
        { danger: true, confirmLabel: t('schedule.delete'), detail: t('schedule.deleteShiftTypeDetail', { name: type?.name ?? '' }) },
      );
      if (!confirmed) return;
      gefragt = true;
      await deleteUnlessGone(`/schedule/shift-types/${button.dataset.id}`, 'schedule_shift_type_not_found');
    }
    if (button.dataset.action === 'open-create-custom-field') {
      openCustomFieldModal();
      return;
    }
    if (button.dataset.action === 'edit-custom-field') {
      const field = state.customFields.find((item) => Number(item.id) === Number(button.dataset.id));
      if (field) openCustomFieldModal(field);
      return;
    }
    // Kaskadiert serverseitig ueber Zuordnung UND Werte (ON DELETE CASCADE,
    // Migration 189) - anders als ein Schichttyp (409, solange er noch
    // referenziert ist) ist das Loeschen eines Feldes eine bewusst
    // bestaetigte Aktion, deshalb die Rueckfrage hier statt eines
    // Server-Schutzes.
    if (button.dataset.action === 'delete-custom-field') {
      const field = state.customFields.find((item) => Number(item.id) === Number(button.dataset.id));
      const affected = state.types.filter((type) => (type.fields ?? []).some((f) => Number(f.id) === Number(button.dataset.id))).length;
      const confirmed = await confirmModal(
        t('schedule.deleteCustomFieldTitle', { name: field?.name ?? '' }),
        { danger: true, confirmLabel: t('schedule.delete'), detail: t('schedule.deleteCustomFieldDetail', { count: affected }) },
      );
      if (!confirmed) return;
      gefragt = true;
      await deleteUnlessGone(`/schedule/custom-fields/${button.dataset.id}`, 'schedule_custom_field_not_found');
    }
    // Ein Muster loeschen nimmt seine Zyklustage mit (ON DELETE CASCADE): eine
    // Achttage-Rotation ist mit einem Fingertipp weg, und es gibt keinen Weg
    // zurueck. Deshalb fragt genau DIESE Loeschung nach und nennt dabei, was
    // dranhaengt - die anderen beiden sind je eine Zeile und ohne Nachfrage.
    if (button.dataset.action === 'delete-pattern') {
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
      gefragt = true;
      await deleteUnlessGone(`/schedule/patterns/${button.dataset.id}`, 'schedule_pattern_not_found');
    }
    // Ein Bereich kann viele Tage tragen, darum fragt das Loeschen hier nach,
    // anders als ein Einzeltag frueher (der jetzt selbst eine Gruppe der
    // Groesse 1 ist und denselben Weg nimmt - eine Rueckfrage fuer einen Tag
    // ist kein Verlust, eine fehlende fuer vierzehn waere einer).
    if (button.dataset.action === 'delete-override-range') {
      const { from, to, userId } = button.dataset;
      const confirmed = await confirmModal(
        t('schedule.deleteOverrideRangeTitle'),
        { danger: true, confirmLabel: t('schedule.delete'), detail: t('schedule.deleteOverrideRangeDetail', { from: dateText(from), to: dateText(to), user: userName(userId) }) },
      );
      if (!confirmed) return;
      gefragt = true;
      await api.delete(`/schedule/overrides?user_id=${userId}&from=${from}&to=${to}`);
    }
    if (button.dataset.action === 'open-create-extra') {
      openScheduleCreateModal('patterns', { mode: 'add' });
      return;
    }
    if (button.dataset.action === 'open-create-override') {
      openScheduleCreateModal('patterns', { mode: 'replace' });
      return;
    }
    if (button.dataset.action === 'edit-extra-range') {
      const group = extraGroups().find((item) => item.ids.join(',') === button.dataset.ids);
      if (group) openExtraGroupEditModal(group);
      return;
    }
    // Dieselbe Begruendung wie 'delete-override-range': ein Bereich kann viele
    // Tage tragen, darum fragt das Loeschen hier nach - ein Extra-Tag ist
    // seitdem selbst nur eine Gruppe der Groesse 1 und nimmt denselben Weg.
    if (button.dataset.action === 'delete-extra-range') {
      const { from, to, userId } = button.dataset;
      const confirmed = await confirmModal(
        t('schedule.deleteOverrideRangeTitle'),
        { danger: true, confirmLabel: t('schedule.delete'), detail: t('schedule.deleteOverrideRangeDetail', { from: dateText(from), to: dateText(to), user: userName(userId) }) },
      );
      if (!confirmed) return;
      gefragt = true;
      try {
        for (const id of button.dataset.ids.split(',')) {
          await deleteUnlessGone(`/schedule/extras/${id}`, 'schedule_extra_shift_not_found');
        }
      } catch (error) {
        // Extras haben kein Range-Delete-Endpoint - die Schleife loescht Zeile
        // fuer Zeile, und ein Fehlschlag in der Mitte hat bereits einige davon
        // entfernt, bevor der Fehler auftrat. Ohne Neuladen bliebe die alte
        // (jetzt falsche) Liste stehen und taeuschte vor, nichts sei passiert.
        await reloadAfterWrite();
        renderPage();
        refocusAfterRender();
        window.yuvomi?.showToast(scheduleErrorMessage(error), 'danger');
        return;
      }
    }
    await reloadAfterSave(() => reloadAfterWrite());
    renderPage();
    if (gefragt) refocusAfterRender();
    window.yuvomi?.showToast(button.dataset.action.startsWith('delete') ? t('schedule.deleted') : t('schedule.saved'), 'success');
  } catch (error) {
    await reportScheduleError(error);
  }
}

/**
 * Neu laden nach einem Schreibvorgang. Steht der Vergleich offen, kommt seine
 * Woche mit: er ist seit R17 der Startreiter, und eine dort angelegte
 * Schichtart oder ein dort angelegter Plan muss im Raster stehen, ohne dass
 * jemand erst den Reiter wechselt. Der Aufrufer zeichnet danach (renderPage()).
 */
async function reloadAfterWrite() {
  await load();
  if (activeView !== 'overview') return;
  const requestId = bumpOverviewRequestId();
  try { await refreshOverview(); }
  catch (error) {
    if (requestId === overviewRequestId) setOverview({ ...overview, loading: false, error });
  }
}

export async function render(container, { user } = {}) {
  setRoot(container);
  setCurrentUserId(user?.id ?? null);
  setCanManageOthers(user?.role === 'admin');
  // EIN LADEFEHLER IST EIN ZUSTAND DER SEITE (R19, Critique 2026-10-16).
  // load() warf bis hierher durch render() in den Fehlerbildschirm des
  // Routers - unter 429 (Rate-Limit hinter einem Proxy) stand der Schichtplan
  // als "Seite konnte nicht geladen werden" da. Jetzt zeigt die Seite selbst
  // den geteilten Ladefehler (Ursache aus dem Fehler, Status in den Details)
  // mit "Erneut versuchen", wie Haushaltshilfe und Abos.
  //
  // DER KOPF BLEIBT STEHEN (Re-Kritik 2026-10-17): unter 1024px sind die
  // Reiter der Titel - ein Fehler, der die ganze Seite ersetzte, liess auf
  // dem Telefon nur "Etwas ist schiefgelaufen" ohne jeden Hinweis, wo man
  // ist. Der Fehler steht jetzt im Inhalt unter Titel und Reitern. Ein Reiter
  // laedt neu (update() gibt nach einem Ladefehler false zurueck, der Router
  // rendert die Seite also ganz).
  loadFailed = false;
  try {
    await load();
  } catch (error) {
    if (root !== container) return;
    loadFailed = true;
    const shownView = scheduleViewFromPath(window.location?.pathname ?? '') ?? activeView;
    container.replaceChildren();
    container.insertAdjacentHTML('beforeend', `<div class="schedule-page app-page app-page--full" data-composition="full">
    ${scheduleHeadHtml(shownView)}
    <div class="schedule-body" id="schedule-body" role="tabpanel" tabindex="0"></div>
  </div>`);
    const tabsEl = container.querySelector('.schedule-tabs');
    scheduleTablist = wireTablist(tabsEl, {
      activeId: shownView,
      manualActivation: true,
      onChange: (id) => navigateToView(id),
    });
    attachSegmentIndicator(tabsEl);
    mountLoadError(container.querySelector('.schedule-body'), {
      title: t('common.errorOccurred'),
      error,
      retryLabel: t('common.retry'),
      onRetry: () => render(container, { user }),
    });
    return;
  }
  // S-10: ein ausdruecklicher Tab-Deep-Link (Dashboard-Kachel, Erinnerung,
  // ein gemerkter Browser-Verlaufseintrag) gewinnt IMMER - er ist eine
  // explizite Anfrage, keine geerbte Sitzungsvorgabe. Nur die nackte Wurzel
  // '/schedule' faellt auf die S-07-Datenlage-Vorgabe zurueck (oder, nach dem
  // allerersten Laden, auf die eigene Tab-Wahl der Person - siehe naechster
  // Kommentar).
  const requestedView = scheduleViewFromPath(window.location.pathname);
  if (requestedView) {
    setActiveView(requestedView);
    initialViewDecided = true;
  } else if (!initialViewDecided) {
    // DER STARTREITER IST DER PLAN (Entscheidung R17, E1): "Vergleich" mit der
    // eigenen Person vorgewaehlt (load()). Bis R17 entschied hier die Datenlage
    // zwischen "Planung" und "Schichtarten" (S-07), weil die Planung ohne
    // Schichtart eine Sackgasse war - der Vergleich ist keine: ohne Schichtart
    // zeigt er den Leerzustand, der sie anlegt (renderOverview()). Nur beim
    // allerersten Laden entschieden (initialViewDecided), niemals danach - ein
    // spaeterer Besuch soll die eigene Tab-Wahl der Person nicht
    // ueberschreiben (siehe Kommentar an `activeView` oben).
    //
    // LEER STARTET ER AUF „SCHICHTARTEN" (Critique 2026-10-16, D3/D5): ohne
    // eine einzige Schichtart und ohne Geplantes landete ein Erstnutzer auf
    // „Vergleich" - einer Leseansicht ohne FAB, mit vier gleichrangigen
    // Knoepfen im Leerzustand. Auf „Schichtarten" ist der FAB „+ Schichtart"
    // der eine Anlege-Weg, die Vorlagen stehen leiser darunter.
    setActiveView(planningNeedsShiftTypes() ? 'shifts' : 'overview');
    initialViewDecided = true;
  }
  // `statistics`/`overview`/`activeView` sind Modul-globaler Zustand, der eine
  // Client-Route ueberlebt (SPA, kein Reload zwischen zwei Seitenbesuchen) -
  // ein blosses Zuruecksetzen von userId/from/to reichte nicht: `entries`/
  // `bounds`/`holidays` blieben sonst vom LETZTEN Besuch stehen und erschienen
  // unter den frisch zurueckgesetzten Filterwerten, so als gehoerten sie dazu
  // (M-5, z.B. ein anderer Nutzer in der Statistik-Auswahl). `weekCursor`
  // stammte bisher aus `todayKey()` beim MODUL-LADEN (einmalig) statt bei
  // jedem Seitenbesuch - nach Mitternacht zeigte "Heute" so noch den Vortag,
  // bis irgendjemand aktiv auf "Heute" klickte.
  setStatistics({ ...statistics, userId: currentUserId, monthFrom: monthKey(), monthTo: monthKey(), from: todayKey(), to: todayKey(), entries: [], bounds: null, error: false });
  setOverview({ ...overview, weekCursor: todayKey(), entries: [], holidays: [], error: false });
  renderShell();
  scheduleFab = createPageFab({ id: 'schedule-fab', dockLabel: t('newLabel.scheduleShiftType') });
  root.querySelector('.schedule-page')?.appendChild(scheduleFab);
  // activateView() statt eines blossen renderPage(): fuer 'statistics'/
  // 'overview' raeumt sie den obigen Reset ins Bild UND laedt frisch nach
  // (genau das, was ein Tab-Wechsel ohnehin tut); fuer 'shifts'/'patterns'
  // entspricht sie unveraendert einem einzelnen renderPage().
  await activateView(activeView);
  // S-10: die Adresse auf die konkrete Tab-Route normalisieren - ein Besuch
  // ueber die nackte Wurzel (Seitenleiste, alter Bookmark) zeigt danach genau
  // den Tab, auf dem die Person tatsaechlich steht (Neuladen/Zurueck landen
  // dann direkt dort, statt wieder auf der Wurzel zu entscheiden).
  const resolvedRoute = scheduleRouteForView(activeView);
  if (window.location.pathname !== resolvedRoute) {
    history.replaceState({ path: resolvedRoute }, '', resolvedRoute);
  }
  window.lucide?.createIcons({ el: root });
}

/**
 * S-10: Soft-Navigation zwischen Schedule-Tabs (vom Router aufgerufen, wenn
 * dieses Modul bereits gerendert ist - siehe router.js' SCHEDULE_PAGE_ROUTES).
 * Tauscht nur `.schedule-body` aus (ueber activateView(), dieselbe Funktion
 * wie ein Tab-Klick), kein Full-Reload. Rueckgabe false erzwingt volles
 * Rendern (hier nur, wenn der Container bereits verschwunden ist).
 */
export async function update({ path } = {}) {
  if (!root?.isConnected || loadFailed) return false;
  const requestedView = scheduleViewFromPath(path || window.location.pathname);
  const nextView = requestedView ?? activeView;
  const resolvedRoute = scheduleRouteForView(nextView);
  if (window.location.pathname !== resolvedRoute) {
    history.replaceState({ path: resolvedRoute }, '', resolvedRoute);
  }
  if (nextView !== activeView) {
    await activateView(nextView);
    // Den Stand des neuen Reiters hat renderPage() in dessen eigenem Port
    // gesetzt (oben, die Uebersicht auf der laufenden Stunde) - der Router
    // fasst den Seitenport nicht noch einmal an (utils/router-navigate.js).
    return 'own-scroll';
  }
  return true;
}

// Reines Verhalten statt Text-Muster (PR #930 review): beide Funktionen sind
// bereits pur bzw. nehmen ihre Eingabe jetzt als Parameter statt sie fest aus
// `state` zu lesen - ein Test kann so echte Tage hineingeben und das Ergebnis
// pruefen, statt nur zu belegen, dass der Funktionsname im Quelltext steht.
export const __test = { reportMissingShiftTypes, shiftTypeGroups, shiftTypeListHtml, PRESET_TEMPLATES, presetShortCode, presetAlreadyThere, NUMERIC_PRESET_CODES, setStatisticsEntries: (entries) => { setStatistics({ ...statistics, entries }); }, availableTypeFields, shiftTypeFieldsEditor, syncTypeFieldPicker, editorAction, shiftTypeRow, patternRow, patternDaysEditorHtml, patternSaveOrder, initialOverviewSelection, renderOverview, overviewLaneHeader, planningPanel, scheduleFabIntent, renderStatistics, patternFields, formField, shiftFields, reminderOffsetField, emptyShiftTypesState, emptyPatternState, emptyOverrideState, emptyExtraShiftsState, emptyCustomFieldsState, customFieldsSection, scheduleState: () => state, userOptions, setOwnerContext, overrideGroups, extraGroups, patternsInMemberOrder, rangeDifference, wireRangeFollow, reportReversedRange, saveCreatedSchedule, saveCustomField, saveShiftTypeEdit, savePatternEdit, setRootForTest: (element) => { setRoot(element); scheduleTablist = null; }, setShiftIconButtonIcon, overtimeInfo, sameFieldValues, overlayMeta, buildOverviewLanes, normalizeOverviewSelection, setOverviewForTest: (next) => { setOverview({ ...overview, ...next }); }, isOvernightEntry, overviewEntryBlock, alignOverviewToNow, renderOverviewNav, overviewFetchRange, patternDaysExceedingCycleLength, scheduleErrorMessage, cycleDayNextDate, cycleDayHeaderLabel, windowsOverlap, findOverlappingActivePattern, resolveWinningPatternId, scheduleEntryMatchKey };
