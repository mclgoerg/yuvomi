import type { ScheduleView, ScheduleOverride, ScheduleExtra, CustomField, DayBounds, SchedulePerson } from './types.ts';
import { navigate } from '/shell/navigation.ts';
import { showToast } from '/utils/toast-show.ts';
import type { SchedulePattern, UiEvent } from './types.ts';
import { api } from '/api.js';
import { t, setWeekStart } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { esc } from '/utils/html.ts';
import { wirePeriodArrowKeys } from '/utils/period-stepper.ts';
import { swapContent } from '/utils/content-swap.ts';
import { shiftTypeLabel } from '/utils/shift-label.ts';
import { todayKey, addLocalDays } from '/shared/date.ts';
import { openModal, closeModal, captureModalContext, confirmOverModal, dialogInitialFocus } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { reportFieldError, reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import { createPageFab, setPageFabAction } from '/utils/fab.ts';
import { mountLoadError } from '/utils/empty-state.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { wireTablist } from '/utils/tablist.ts';
import { attachSegmentIndicator } from '/utils/segment-indicator.ts';
import { formSwitchRowHtml } from '/components/toggle-row.ts';
import { reminderOffsetOptions } from '/utils/schedule-reminder-offset.ts';
import { scheduleViewFromPath, scheduleRouteForView } from '/utils/schedule-tabs.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { isGone } from '/utils/friendly-error.ts';
import { submitOnce, registerScheduleHost, activeView, emptyPatternState, formData, formField, overview, planningNeedsShiftTypes, readOnly, root, scheduleErrorMessage, selectedOwner, setActiveView, setCanManageOthers, setCurrentUserId, setOverview, setRoot, setState, state, typeOptions, userName, userOptions, emptyPlanningNeedsTypesState } from './shared.ts';
import { view as householdView } from './household.ts';
import { view as statisticsView } from './statistics.ts';
import { view as setupView } from './setup.ts';
import { openTypeDialog, testApi as typeDialogTestApi } from './type-dialog.ts';
import { view as mineView } from './mine.ts';
import { dayRowFieldsHtml, testApi as rotationTestApi } from './rotation.ts';
import { openRotationEditor, saveRotation } from './rotation-editor.ts';
import { openAddDialog } from './add-dialog.ts';

// Die Reiter (je ein Deskriptor `view` in pages/schedule/<tab>.ts): die Huelle schlaegt nur nach.
const VIEWS: Record<string, ScheduleView> = { mine: mineView, household: householdView, statistics: statisticsView, setup: setupView };

// Ohne Schichtart zeigt jeder Reiter ausser Einrichten den Leerzustand und laedt nichts.
const needsShiftTypes = (view: string) => planningNeedsShiftTypes() && view !== 'setup';

registerScheduleHost({
  renderPage,
  activateView,
  reloadAfterWrite,
  dialogs: {
    create: openCreateEntry,
    // Rotations-Editor: `pattern` gesetzt = bearbeiten, null = anlegen (`{ userId, template }`).
    'pattern-edit': (pattern: SchedulePattern, options = {}) => openRotationEditor({ pattern, ...options }),
    'override-edit': openOverrideEditModal,
    'extra-edit': openExtraGroupEditModal,
    'shift-type-edit': openTypeDialog,
    'custom-field': openCustomFieldModal,
  },
});

// ZWEISPALTIG: Schedule is a full-width responsive library and statistics view;
// constraining its row lists to the narrow reading measure would recreate the
// unused desktop column this module intentionally avoids.

let scheduleFab: HTMLButtonElement | null = null;

let scheduleTablist: ReturnType<typeof wireTablist> | null = null;

// Der letzte Ladeversuch scheiterte: update() rendert dann ganz neu (render()).
let loadFailed = false;

// Der Vorgabewert oben gilt nur, bevor jemals entschieden wurde - render()
// setzt ihn beim ALLERERSTEN Laden dieses Moduls (in dieser Sitzung) auf den
// Startreiter "Mein Plan" (siehe dort), aber niemals danach: `activeView` ist ausdruecklich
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
async function reportScheduleError(error: unknown) {
  showToast(scheduleErrorMessage(error), 'danger');
  if (!isGone(error)) return;
  try { await reloadAfterWrite(); renderPage(); } catch { /* der Toast oben nennt den Fehler */ }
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

function rangeFields(form: HTMLFormElement) {
  for (const [fromName, toName] of RANGE_FIELD_PAIRS) {
    const from = form?.querySelector<HTMLInputElement>('[name="' + fromName + '"]');
    const to = form?.querySelector<HTMLInputElement>('[name="' + toName + '"]');
    if (from && to) return { from, to, fromName, toName };
  }
  return null;
}

const rangeReversed = (from: string, to: string) => Boolean(from && to && from > to);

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
function wireRangeFollow(form: HTMLFormElement) {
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
function reportReversedRange(form: HTMLFormElement, data: Record<string, any>) {
  const fields = rangeFields(form);
  if (!fields || !rangeReversed(data?.[fields.fromName], data?.[fields.toName])) return false;
  reportFieldError(fields.to, t('schedule.rangeOrderError'));
  return true;
}

// Nummer des juengsten Ladevorgangs: ein aelterer, spaeter eintreffender Abruf darf den Stand nicht ueberschreiben (ein schnelles
// Rueckgaengig laedt gleich nach dem Schreiben noch einmal, und der alte Stand steuerte sonst die naechste Aenderung).
let loadSeq = 0;

async function load() {
  const seq = ++loadSeq;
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
    // Vorgefiltert (householdMemberSql()) fuer den Haushalt-Tab - Haushaltshilfen
    // und Split-Expense-Gaeste sollen dort nie eine eigene Spur bekommen.
    api.get('/schedule/household-members').catch(() => ({ data: [] })),
  ]);
  const patterns = patternResult.data ?? [];
  const days = await Promise.all(patterns.map((pattern: SchedulePattern) => api.get(`/schedule/patterns/${pattern.id}/days`)));
  if (seq !== loadSeq) return;
  setState({
    users: users.data ?? [],
    types: types.data ?? [],
    customFields: customFields.data ?? [],
    patterns: patterns.map((pattern: SchedulePattern, index: number) => ({ ...pattern, days: days[index].data ?? [] })),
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
  // Was ein Reiter aus den frischen Daten ableitet (Haushalt: Personen und Auswahl), tut er selbst.
  for (const view of Object.values(VIEWS)) view.afterLoad?.({ householdMembers: householdMembers.data ?? [] });
}

// Ein eigener Vorlauf je Extra, unabhaengig vom haushaltweiten Feld unten -
// eine Bereitschaft will vielleicht einen laengeren Vorlauf als die eigene
// regulaere Schicht (server/services/schedule-reminders.js#syncExtraRemindersForUser).
// Gleiches Umschalter-plus-Auswahl-Muster wie der eigene Vorlauf im Modulblatt
// (settings/pages/personal-schedule.ts),
// damit sich beide Stellen gleich bedienen, auch wenn diese hier in einem
// Formular statt einer Karte lebt.
function reminderOffsetField(selectedMinutes: number | null | undefined) {
  const active = selectedMinutes != null;
  return formSwitchRowHtml({ label: t('schedule.extraReminderOffset'), checked: active, attrs: { name: 'reminder_enabled' } })
    + '<select class="form-input" name="reminder_offset_minutes" aria-label="' + esc(t('schedule.extraReminderOffset')) + '"' + (active ? '' : ' disabled') + '>' + reminderOffsetOptions(selectedMinutes) + '</select>';
}

/* Richtung des naechsten Reiterwechsels (R16, Bewegung). Der Klick in der
 * Leiste navigiert ueber den Router (navigateToView -> navigate ->
 * update -> activateView); die Richtung reist deshalb nicht als Argument,
 * sondern wartet hier auf GENAU den naechsten activateView() und faellt dann.
 * null = kein Reiterwechsel (Deep-Link, Retry, FAB): tauschen ohne Blende. */
let pendingTabDirection: number | null = null;


// Welcher Reiter zuletzt gezeichnet wurde (renderPage: neuer Reiter beginnt oben).
let renderedView: string | null = null;

/**
 * `step` setzt nur das Blaettern im Haushalt-Tab (intern `overview`): dann bleibt der gezeigte
 * Zeitraum stehen, bis die Antwort da ist, und der neue kommt gerichtet herein
 * (swapPeriod) - vorher leerte jeder Schritt die Flaeche in eine Ladekarte.
 */
async function activateView(view: string, { step = null }: { step?: number | null } = {}) {
  const direction = pendingTabDirection;
  pendingTabDirection = null;
  setActiveView(view);
  const bodyEl = () => root?.querySelector<HTMLElement>('.schedule-body') ?? null;
  // Erster Aufbau dieser Aktivierung: beim Reiterwechsel als Blende in
  // Schrittrichtung der Leiste, sonst ein schlichtes Neuzeichnen.
  const paint = () => {
    if (direction === null) renderPage();
    else swapContent(bodyEl(), renderPage, { direction });
  };
  // OHNE SCHICHTART LAEDT KEIN REITER DATEN (ausser Einrichten, der sie anlegt):
  // renderPage() zeigt allen denselben Leerzustand.
  const view_ = VIEWS[view];
  if (needsShiftTypes(view) || !view_?.activate) { paint(); return; }
  await view_.activate({ step, paint, bodyEl });
}

/** Nur fuer Tests: den Zustand setzen, aus dem die Besitzer-Auswahl liest. */
function setOwnerContext({ users = [], people = [], patterns = [], overrides = [], extras = [], me = null, mayManageOthers = false }: { users?: SchedulePerson[]; people?: SchedulePerson[]; patterns?: SchedulePattern[]; overrides?: ScheduleOverride[]; extras?: ScheduleExtra[]; me?: number | null; mayManageOthers?: boolean } = {}) {
  setState({ ...state, users, patterns, overrides, extras });
  setOverview({ ...overview, people });
  setCurrentUserId(me);
  setCanManageOthers(mayManageOthers);
}

/**
 * Was von der ALTEN Spanne ausserhalb der NEUEN liegt - 0 bis 2 Reststuecke
 * (verkuerzt sie an einem Ende, an beiden, oder erweitert sie nur, dann keins).
 * String-Vergleich reicht: YYYY-MM-DD sortiert lexikographisch identisch zur
 * Kalenderordnung, dieselbe Eigenschaft, auf der `date_key >= ?` in den Routen
 * schon beruht.
 */
function rangeDifference(oldFrom: string, oldTo: string, newFrom: string, newTo: string) {
  const spans: DayBounds[] = [];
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

/**
 * Fragt das Bearbeiten einer Ausnahme vor dem Speichern? Nur, wenn es ersetzt, was der Nutzer nicht vor sich hat: neue Tage
 * ausserhalb der alten Spanne, oder eine andere Schichtart ueber mehr als einen Tag. Ein Tag mit neuer Notiz, neuen Feldwerten
 * oder anderer Schichtart (er schreibt genau diesen einen Eintrag, den das Formular zeigt) und eine verkuerzte Spanne fragen nicht.
 */
function overrideEditNeedsConfirm({ originalFrom, originalTo, from, to, originalTypeId, typeId }: { originalFrom: string; originalTo: string; from: string; to: string; originalTypeId: unknown; typeId: unknown }) {
  const widens = rangeDifference(from, to, originalFrom, originalTo).length > 0;
  const retypedRange = originalFrom !== originalTo && Number(originalTypeId ?? 0) !== Number(typeId ?? 0);
  return widens || retypedRange;
}

function renderScheduleWarnings() {
  if (!state.warnings.length) return '';
  return '<div class="schedule-warnings" role="status">' + state.warnings.map((warning) => '<p>' + esc(t('schedule.overlapWarning', { date: dateText(warning.date_key), user: userName(warning.user_id) })) + '</p>').join('') + '</div>';
}

// Ein Reiterwechsel ist eine Navigation: Adresse UND Verlaufseintrag. Bis R17
// fragte er vorher nach ungespeicherten Zyklustagen einer offenen Karte
// (S-03); seit das Bearbeiten im Dialog laeuft, haelt dessen eigener
// Verwerfen-Schutz die Eingabe, und hinter einem Dialog wechselt niemand den Reiter.
function navigateToView(id: string) {

  // S-10: navigate() statt eines blossen activateView() - haengt Adresse UND
  // Verlaufseintrag an. Da /schedule/<tab> bereits als eigene Route
  // registriert ist (shell/router/routes.ts) und dieses Modul schon gerendert ist, nimmt
  // der Router den Soft-Nav-Pfad (update() unten fuehrt dieselbe
  // activateView() dann aus) statt eines vollen Neu-Renderns.
  void navigate(scheduleRouteForView(id));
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
  // VIER REITER: Mein Plan (Startreiter), Haushalt, Statistik, Einrichten. Die Adressen der Reiter und die
  // alten Adressen (overview, shifts, patterns) stehen in utils/schedule-tabs.ts.
  const tabs = [
    ['mine', t('schedule.tabs.mine')],
    ['household', t('schedule.tabs.household')],
    ['statistics', t('schedule.tabs.statistics')],
    ['setup', t('schedule.tabs.setup')],
  ];
  // DER KOPF DER KALENDER-BAUART (R24 S7b, Entscheidung S7-F1): Zeitraum,
  // Ansicht und Personen stehen im Center-Slot des Kopfs
  // (`renderNav` des Reiters) - ab 1440px auch die Personenchips, darunter stehen sie in der Inhaltszeile -, wie im Kalender
  // und im Budget, nicht als klebende Inhaltszeile. Die Seite ist gedeckelt (schedule.css),
  // jeder Reiter scrollt in seinem eigenen Port, und der Kopf klappt beim
  // Scrollen per Klasse ein (`--period`, die Kopf-Mechanik der Shell in utils/collapsing-header.ts).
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
  // Tabindex + ARIA, utils/tablist.ts) statt einer Handnachbildung ohne
  // Tastatursteuerung - dieselbe Grammatik wie Budget/Kalender/Rewards/
  // Haushaltshilfe fuer ihre jeweilige Haupt-Tab-Leiste. wireTablist() malt den
  // aktiven Tab selbst (Klasse/aria-selected/tabindex) und bringt die
  // Scroll-Fade-Affordanz gleich mit - eine zusaetzliche wireScrollFade()-Zeile
  // hier waere seither doppelt verdrahtet.
  // manualActivation (Review zu #1099): onChange() hier navigiert echt
  // (shell/navigation.ts) und fetcht Statistik/Haushalt neu -
  // ohne manualActivation loeste JEDER Pfeiltastendruck beim blossen
  // Durchblaettern der Tableiste jeweils einen davon aus. Mit
  // manualActivation bewegen Pfeiltasten/Home/End nur den Fokus; erst
  // Enter/Leertaste (oder ein Klick) aktiviert den Tab wirklich.
  scheduleTablist = wireTablist(root.querySelector<HTMLElement>('.schedule-tabs'), {
    activeId: activeView,
    manualActivation: true,
    onChange: (id, { direction = 0 } = {}) => { pendingTabDirection = direction; navigateToView(id); },
  });
  // Gleitende Auswahl-Kapsel (utils/segment-indicator.ts), dieselbe Bewegung
  // wie die Gesundheit auf derselben `.sub-tabs-bar` (Kanon, Runde 7 D8). Die
  // Leiste wird hier EINMAL gebaut; die Kapsel folgt sync()/Klick selbst.
  attachSegmentIndicator(root.querySelector<HTMLElement>('.schedule-tabs'));
  // Links/Rechts blaettern am Stepper im Kopf (utils/period-stepper.ts,
  // Critique R21) - einmal am Slot, der den Neuaufbau des Steppers ueberlebt.
  wirePeriodArrowKeys(root.querySelector<HTMLElement>('.schedule-nav'));
  root.addEventListener('submit', (event: UiEvent) => VIEWS[activeView]?.onSubmit?.(event));
  // Die Mehr-Knoepfe der Listenzeilen (editDeleteMenu) - idempotent.
  installPopoverMenus(root);
  root.addEventListener('click', (event: UiEvent) => {
    const actionButton = event.target.closest('[data-action]');
    if (actionButton) action(actionButton);
  });
  root.addEventListener('change', (event: UiEvent) => VIEWS[activeView]?.onChange?.(event));
  // S-17: Tastaturaktivierung der als role="button" ausgezeichneten
  // Zellen und Bloecke (Enter/Space) - dasselbe Muster wie
  // calendar.ts' Agenda-Ansicht fuer ihre eigenen role="button"-Zeilen.
  root.addEventListener('keydown', (event: UiEvent) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    // Der Tageskopf der Woche ist ein Knopf in den Tag (wie im Kalender).
    const target = event.target.closest('[role="button"][data-action]');
    if (!target || target !== event.target) return;
    event.preventDefault();
    action(target);
  });
}

function renderPage() {
  // JEDER REITER SCROLLT IN SEINEM EIGENEN PORT (R24 S7b, Bauart der
  // Kalender-Woche): die Seite ist gedeckelt, `.schedule-content`
  // traegt die Rolle `.page-scrollport`. Ein Neubau
  // ersetzt den Port, und der Fokus faellt dabei auf <body> - derselbe Reiter
  // neu gezeichnet (Statistik-Felder, Blaettern, Personenwahl) behaelt deshalb
  // seinen Stand, senkrecht und waagerecht. Ein ANDERER Reiter beginnt oben
  // (R23, Critique G1 P2); der Haushalt stellt sich danach selbst auf heute. Der Kopf klappt dabei nicht um: ein Reiterwechsel ist
  // keine Geste (die Kopf-Mechanik der Shell urteilt nur ueber Nutzer-Scrolls).
  const sameView = renderedView === activeView;
  renderedView = activeView;
  const oldPort = root?.querySelector<HTMLElement>('.schedule-body .page-scrollport');
  const keep = sameView && oldPort ? { top: oldPort.scrollTop, left: oldPort.scrollLeft } : null;
  // Repaint statt Neubau: wireTablist() haelt Klasse/aria-selected/tabindex der
  // schon bestehenden Knoepfe selbst nach (sync() loest dabei bewusst KEIN
  // erneutes onChange aus - activeView aendert sich hier ueber Wege, die die
  // Leiste selbst nie angeklickt haben, z. B. den FAB oder "Heute" im
  // Haushalt-Tab).
  scheduleTablist?.sync?.(activeView);
  const view = VIEWS[activeView];
  // OHNE SCHICHTART ZEIGT JEDER REITER (ausser Einrichten) DENSELBEN LEERZUSTAND:
  // der eine Weg fuehrt zu den Schichtarten.
  const panel = needsShiftTypes(activeView)
    ? '<section class="schedule-library schedule-library--empty">' + emptyPlanningNeedsTypesState() + '</section>'
    : view.render();
  const body = root.querySelector<HTMLElement>('.schedule-body')!;
  body.replaceChildren();
  // Jeder Inhalt - auch Leer-, Start- und Fehlerzustand - scrollt im Inhaltsport.
  body.insertAdjacentHTML('beforeend', `<div class="schedule-content page-scrollport" data-scroll-port="schedule">${panel}</div>`);
  // Der Center-Slot des Kopfs gehoert dem Reiter (Haushalt: Zeitraum, Raster | Leisten, Personen).
  root.querySelector<HTMLElement>('.schedule-nav')?.replaceChildren();
  if (!needsShiftTypes(activeView)) view.renderNav?.();
  renderTodayCard();
  updateScheduleFab();
  window.lucide?.createIcons({ el: body });
  const port = body.querySelector<HTMLElement>('.page-scrollport');
  if (port && keep) {
    port.scrollTop = keep.top;
    port.scrollLeft = keep.left;
  }
  if (!needsShiftTypes(activeView)) view.afterRender?.(body);
}

// DER SLOT UEBER DEN REITERN TRAEGT NUR DIE UEBERSCHNEIDUNGS-WARNUNG: ein Geschwister von `.schedule-body`, gefuellt
// unabhaengig vom Reiter, weil die Warnung fuer alle gilt. ("Heute" ist der Akzentkreis im Monat von Mein Plan und im
// Raster des Haushalts, keine Zeile ueber den Reitern.)
function renderTodayCard() {
  const slot = root?.querySelector<HTMLElement>('.schedule-today-slot');
  if (!slot) return;
  slot.replaceChildren();
  slot.insertAdjacentHTML('beforeend', renderScheduleWarnings());
}

/**
 * Was der FAB auf einem Tab anlegt. OHNE Schichtart
 * (planningNeedsShiftTypes(), Re-Critique 2026-09-28 A2 P2-6) nennt er das
 * Nomen, das fehlt - "Schichtart" - und oeffnet dessen Formular, statt in ein
 * Eintrag-Formular zu fuehren, das nichts zum Waehlen hat. Dieselbe Regel wie
 * die Entsorgung ohne Abfallart.
 */
function scheduleFabIntent(view = activeView) {
  // Ohne Schichtart legt der FAB auf jedem Reiter, der ihn zeigt, die Schichtart an.
  return { view: needsShiftTypes(view) ? 'setup' : (VIEWS[view]?.fabIntent() ?? null) };
}

function updateScheduleFab() {
  if (!scheduleFab) return;
  const intent = scheduleFabIntent(activeView);
  // `aria-label` nennt die AKTION ("Schichtart erstellen", "Eintrag
  // hinzufuegen"), das angedockte Wort das NOMEN der Sache ("Schichtart",
  // "Eintrag") - wie jedes Modul (Komponenten-Kanon, Runde 7 D3; die
  // Verbphrase war mit 193px der breiteste Kopfknopf der App, Re-Critique
  // 2026-09-27 A8 P3-3). Nie der Tabname: ein eigenes Kurzwort ("Setup")
  // sah am Docking-Ort aus, als liesse sich der Tab selbst antippen (S-09).
  // Mein Plan und Haushalt tragen "Eintrag": der FAB oeffnet den Eintragen-Dialog (add-dialog.ts),
  // der fragt, WAS eingetragen wird (einzelne Tage, Rhythmus, Zusatzschicht, Urlaub).
  const labels = {
    setup: t('schedule.createShiftType'),
    mine: t('schedule.addEntry'),
  };
  const nouns = {
    setup: t('newLabel.scheduleShiftType'),
    mine: t('newLabel.scheduleEntry'),
  };
  setPageFabAction(scheduleFab, {
    label: labels[intent.view as keyof typeof labels],
    // Auf den Lese-Tabs versteckt, aber mit Nomen: ohne `data-dock-label`
    // dockte der Knopf nach einem Einstieg ueber die Statistik nie an.
    dockLabel: nouns[intent.view as keyof typeof nouns] || scheduleFab.dataset.dockLabel || nouns.setup,
    // Die Statistik ist eine reine Leseansicht - kein "Anlegen"; Mein Plan und
    // Haushalt tragen "+ Eintrag" (scheduleFabIntent). Ausgeblendet ist nicht dasselbe wie unerreichbar (siehe readOnly()/
    // action()) - der Handler bleibt trotzdem gesperrt.
    hidden: readOnly() || intent.view === null,
    // Die Person, deren Plan offen steht (Mein Plan), nicht ich: "+ Eintrag" auf dem Plan von Sam traegt Sam ein.
    onClick: () => openCreateEntry(scheduleFabIntent(activeView).view ?? 'mine', { userId: VIEWS[activeView]?.fabUserId?.() ?? null, month: VIEWS[activeView]?.fabMonth?.() ?? null, dateKey: VIEWS[activeView]?.fabDate?.() ?? null }),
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
function openOverrideEditModal(group: any) {
  const type = state.types.find((item) => Number(item.id) === Number(group.shift_type_id));
  const content = '<form id="schedule-create-form" novalidate class="form-stack schedule-modal-form" data-form="override-edit">'
    + '<input type="hidden" name="user_id" value="' + esc(String(group.user_id)) + '">'
    + '<input type="hidden" name="original_from" value="' + esc(group.from) + '">'
    + '<input type="hidden" name="original_to" value="' + esc(group.to) + '">'
    + '<input type="hidden" name="original_type_id" value="' + esc(String(group.shift_type_id ?? '')) + '">'
    + formField(t('schedule.owner'), '<input class="form-input" readonly value="' + esc(userName(group.user_id)) + '">')
    + formField(t('schedule.rangeFrom'), '<yuvomi-datepicker required name="from" type="date" label="' + esc(t('schedule.rangeFrom')) + '" value="' + esc(group.from) + '"></yuvomi-datepicker>')
    + formField(t('schedule.rangeTo'), '<yuvomi-datepicker required name="to" type="date" label="' + esc(t('schedule.rangeTo')) + '" value="' + esc(group.to) + '"></yuvomi-datepicker>')
    + formField(t('schedule.shiftType'), '<select class="form-input" name="shift_type_id">' + typeOptions(type?.id ?? null) + '</select>')
    + dayRowFieldsHtml(type?.id ?? null, group.field_values)
    + formField(t('schedule.note'), '<input class="form-input" name="note" maxlength="5000" value="' + esc(group.note ?? '') + '">')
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
// hier eigens verdrahtet. Ein Feld-
// Unterblock direkt nach dem Schichttyp-Feld, neu gebaut bei jedem Wechsel -
// dieselbe dayRowFieldsHtml(), die auch der Zyklustage-Editor benutzt.
// JEDES [name="shift_type_id"] im Bereich wird verdrahtet, nicht nur das
// erste - das gemeinsame Anlege-Formular (openScheduleCreateModal) traegt
// zwei davon (Ersetzen/Hinzufuegen, je ein eigenes <fieldset>, per
// disabled/hidden nur eines davon aktiv), und jedes braucht seinen eigenen,
// auf sein EIGENES Fieldset begrenzten Feld-Unterblock.
function wireOccurrenceFieldReactivity(scope: ParentNode | null) {
  scope?.querySelectorAll<HTMLInputElement>('[name="shift_type_id"]').forEach((select) => {
    select.addEventListener('change', () => {
      const container = select.closest<HTMLElement>('fieldset') ?? select.closest<HTMLElement>('form');
      const existing = container?.querySelector<HTMLElement>('[data-day-row-fields]');
      const html = dayRowFieldsHtml(Number(select.value) || null);
      if (existing) {
        existing.insertAdjacentHTML('afterend', html);
        existing.remove();
      } else if (html) select.closest<HTMLElement>('.form-field')?.insertAdjacentHTML('afterend', html);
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
function openExtraGroupEditModal(group: any, { onClose }: { onClose?: () => void } = {}) {
  const content = '<form id="schedule-create-form" novalidate class="form-stack schedule-modal-form" data-form="extra-edit-range">'
    + '<input type="hidden" name="ids" value="' + esc(group.ids.join(',')) + '">'
    + '<input type="hidden" name="user_id" value="' + esc(String(group.user_id)) + '">'
    + formField(t('schedule.owner'), '<input class="form-input" readonly value="' + esc(userName(group.user_id)) + '">')
    + formField(t('schedule.rangeFrom'), '<yuvomi-datepicker required name="from" type="date" label="' + esc(t('schedule.rangeFrom')) + '" value="' + esc(group.from) + '"></yuvomi-datepicker>')
    + formField(t('schedule.rangeTo'), '<yuvomi-datepicker required name="to" type="date" label="' + esc(t('schedule.rangeTo')) + '" value="' + esc(group.to) + '"></yuvomi-datepicker>')
    + formField(t('schedule.shiftType'), '<select class="form-input" required name="shift_type_id">' + typeOptions(group.shift_type_id, false) + '</select>')
    + dayRowFieldsHtml(group.shift_type_id, group.field_values)
    + formField(t('schedule.note'), '<input class="form-input" name="note" maxlength="5000" value="' + esc(group.note ?? '') + '">')
    + reminderOffsetField(group.reminder_offset_minutes)
    + '<div class="modal-panel__footer modal-panel__footer--plain"><button type="button" class="btn btn--secondary" data-action="close-modal">' + esc(t('common.cancel')) + '</button><button type="submit" class="btn btn--primary">' + esc(t('schedule.save')) + '</button></div></form>';
  openModal({
    title: t('schedule.editExtraShift'),
    size: 'md',
    content,
    onClose,
    onSave: (modal) => {
      const form = modal.querySelector('#schedule-create-form');
      form?.querySelector('[name="reminder_enabled"]')?.addEventListener('change', (event: UiEvent) => {
        form.querySelector('[name="reminder_offset_minutes"]').disabled = !event.currentTarget.checked;
      });
      wireOccurrenceFieldReactivity(form);
      wireRangeFollow(form);
      form?.addEventListener('submit', saveCreatedSchedule);
    },
  });
}

/**
 * Der Weg hinter "+ Eintrag" und `openDialog('create', view, options)`. Ohne ausdruecklichen `mode` fragt auf
 * Mein Plan und Haushalt zuerst der Eintragen-Dialog, was eingetragen werden soll; mit `mode` ('replace' = Ausnahme /
 * Urlaub, 'add' = Zusatzschicht, optional `userId` und `typeId` vorbelegt) geht es direkt in dieses Formular, und
 * `mode: 'pattern'` ist der Rotations-Editor. `dateKey` belegt Von und Bis vor
 * (Tagesblatt: eine Zusatzschicht oder Abweichung fuer genau diesen Tag).
 */
type CreateOptions = { mode?: string; userId?: number | null; typeId?: number | null; dateKey?: string | null; fieldValues?: Record<string, string> };

function openCreateEntry(view: string, options: CreateOptions & { month?: string | null } = {}) {
  if (view === 'setup') return openScheduleCreateModal(view);
  if (options.mode === 'pattern') return openRotationEditor({ userId: options.userId ?? null });
  if (!options.mode && (view === 'mine' || view === 'household')) return openAddDialog({ userId: options.userId ?? null, month: options.month ?? null, dateKey: options.dateKey ?? null });
  return openScheduleCreateModal(view, options);
}

function openScheduleCreateModal(view: string, { mode = 'replace', userId = null, typeId = null, dateKey = null, fieldValues = {} }: CreateOptions = {}) {
  // Die Schichtart hat einen eigenen Dialog (pages/schedule/type-dialog.ts).
  if (view === 'setup') {
    openTypeDialog();
    return;
  }
  let title;
  let content;
  // EIN Formular fuer zwei Faelle statt zweier getrennter Modale (die
  // wiederkehrende Rotation hat seit dem Umbau ihren eigenen Editor,
  // rotation-editor.ts): eine einmalige ERSETZUNG eines Tages
  // (frueher "Override", ersetzt was das Muster sagt - NULL ist ein
  // ausdruecklich freier Tag) und eine einmalige ZUSAETZLICHE Schicht
  // (Extra, stapelt sich immer, egal was sonst an dem Tag steht). EIN
  // zweiteiliger Umschalter (.segmented, wie schedule-stat-range__choices)
  // statt zweier verschachtelter Kippschalter - jeder Modus lebt in einem
  // eigenen <fieldset>, das ausser dem aktiven immer disabled ist. Das ist
  // absichtlich mehr als Kosmetik: ein disabled fieldset nimmt FormData UND
  // die native Validierung automatisch aus - ein verstecktes, aber weiterhin
  // required und aktives Feld (wie zuvor "name") blockiert sonst den Submit
  // lautlos, weil Chromium ein unsichtbares Pflichtfeld nicht fokussieren
  // kann, um den Fehler zu zeigen.
  title = t('schedule.addEntry');
  const modes = [['replace', 'schedule.override'], ['add', 'schedule.extraBadgeLabel']];
  content = '<form id="schedule-create-form" novalidate class="form-stack schedule-modal-form" data-form="pattern-create">'
    + formField(t('schedule.owner'), '<select class="form-input" required name="user_id">' + userOptions(userId ?? selectedOwner()) + '</select>')
    // data-dirty-ignore (S-14): merely switching the segmented Pattern/
    // Override/Extra control rewrites this hidden value - without the
    // opt-out, the modal's dirty guard read that as a real change and
    // prompted "Discard changes?" on Escape even though nothing was typed.
    + '<input type="hidden" name="mode" value="' + esc(mode) + '" data-dirty-ignore>'
    // Kein zweites sichtbares Label hier - der Modaltitel sagt bereits
    // "Add entry", ein identisches Label direkt darunter war reine
    // Wiederholung. `aria-label` traegt den Kontext weiterhin fuer
    // Screenreader, ohne ihn ein zweites Mal sichtbar zu zeigen.
    + '<div class="segmented schedule-create-mode" role="group" aria-label="' + esc(t('schedule.addEntry')) + '">'
    + modes.map(([value, key]) => '<button type="button" class="segmented__item' + (mode === value ? ' is-active' : '') + '" data-mode="' + value + '" aria-pressed="' + (mode === value ? 'true' : 'false') + '">' + esc(t(key)) + '</button>').join('')
    + '</div>'
    // Kein Einzeltag-/Zeitraum-Umschalter mehr: ein einzelner Tag ist einfach
    // ein Zeitraum, dessen Von und Bis gleich sind (beide defaulten auf
    // heute) - dieselbe Sache doppelt abzufragen war die eigentliche
    // Redundanz. saveCreatedSchedule() entscheidet an einer Stelle
    // (range_from === range_to), ob der Einzeltag-Endpunkt oder /fill mit
    // Rueckfrage genommen wird - fuer den haeufigen Einzeltag-Fall aendert
    // sich am Verhalten nichts.
    + '<fieldset data-field="one-time-shared">'
    + formField(t('schedule.rangeFrom'), '<yuvomi-datepicker name="range_from" type="date" label="' + esc(t('schedule.rangeFrom')) + '" value="' + esc(dateKey ?? todayKey()) + '"></yuvomi-datepicker>')
    + formField(t('schedule.rangeTo'), '<yuvomi-datepicker name="range_to" type="date" label="' + esc(t('schedule.rangeTo')) + '" value="' + esc(dateKey ?? todayKey()) + '"></yuvomi-datepicker>')
    + '</fieldset>'
    // Zwei Auswahlfelder, nicht eins: ein Override darf frei sein (NULL,
    // schedule_overrides.shift_type_id ist nullable), ein Extra nicht
    // (schedule_extra_shifts.shift_type_id ist NOT NULL) - deshalb traegt
    // nur die Ersetzen-Variante die Option "Freier Tag".
    + '<fieldset data-field="mode-replace"' + (mode === 'replace' ? '' : ' hidden disabled') + '>' + formField(t('schedule.shiftType'), '<select class="form-input" name="shift_type_id">' + typeOptions(typeId) + '</select>') + dayRowFieldsHtml(typeId, fieldValues) + '</fieldset>'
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
    // Die Notiz steht NACH den Feldern der Schichtart: wer "Notiz & Felder" oeffnet, sieht zuerst, was die Schichtart verlangt.
    + '<fieldset data-field="note-shared">' + formField(t('schedule.note'), '<input class="form-input" name="note" maxlength="5000">') + '</fieldset>'
    + '<div class="modal-panel__footer modal-panel__footer--plain"><button type="button" class="btn btn--secondary" data-action="close-modal">' + esc(t('common.cancel')) + '</button><button type="submit" class="btn btn--primary" data-role="save-entry">' + esc(t('common.add')) + '</button></div></form>';
  openModal({
    staged: true, // Buehne zuerst, Felder nach dem ersten Bild (components/modal/, R21 a6)
    title,
    size: 'md',
    content,
    onSave: (modal) => {
      const form = modal.querySelector('#schedule-create-form');
      // Ein dreiteiliger Umschalter statt zweier verschachtelter Kippschalter:
      // jeder Klick setzt `hidden` UND `disabled` gemeinsam auf jedem
      // <fieldset> - `disabled` ist der eigentliche Fix, nicht nur Kosmetik,
      // siehe Kommentar oben an der Formularerzeugung.
      // Die Kapsel des Umschalters gleitet wie jede Segmentleiste (Kanon,
      // Runde 7 D8) und folgt dem Klassenwechsel unten selbst.
      const modeBar = form?.querySelector('.schedule-create-mode');
      if (modeBar) attachSegmentIndicator(modeBar);
      form?.querySelectorAll('[data-mode]').forEach((button: HTMLElement) => {
        button.addEventListener('click', () => {
          const mode = button.dataset.mode;
          form.querySelector('[name="mode"]').value = mode;
          form.querySelectorAll('[data-mode]').forEach((item: any) => {
            const active = item.dataset.mode === mode;
            item.classList.toggle('is-active', active);
            item.setAttribute('aria-pressed', String(active));
          });
          const setGroup = (field: string, enabled: boolean) => {
            const fieldset = form.querySelector('[data-field="' + field + '"]');
            fieldset.hidden = !enabled;
            fieldset.disabled = !enabled;
          };
          setGroup('mode-replace', mode === 'replace');
          setGroup('mode-add', mode === 'add');
        });
      });
      form?.querySelector('[name="reminder_enabled"]')?.addEventListener('change', (event: UiEvent) => {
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
function collectFieldValues(scope: ParentNode | null) {
  const values: Record<string, string> = {};
  scope?.querySelectorAll<HTMLInputElement>('[data-field-value]').forEach((input: HTMLInputElement) => {
    if (input.value.trim()) values[input.dataset.fieldValue!] = input.value.trim();
  });
  return values;
}

/**
 * "Extra" ohne einen einzigen Schichttyp (S-02/S-07): der Primaerknopf bleibt
 * bedienbar (D4), und das Absenden meldet sich an der Stelle, an der sonst die
 * Typ-Auswahl stuende - der Hinweis wird zur Meldung und nimmt den Fokus.
 * @returns {boolean} true, wenn nichts gesendet werden darf
 */
function reportMissingShiftTypes(form: HTMLFormElement) {
  if (form?.dataset.form !== 'pattern-create') return false;
  if (form.querySelector<HTMLInputElement>('[name="mode"]')?.value !== 'add' || state.types.length) return false;
  const hint = form.querySelector<HTMLElement>('.schedule-no-types-hint');
  if (!hint) return false;
  hint.classList.add('form-hint--danger');
  hint.setAttribute('role', 'alert');
  hint.tabIndex = -1;
  hint.focus({ preventScroll: false });
  return true;
}

const saveCreatedSchedule = (event: UiEvent) => submitOnce(event, saveCreatedScheduleNow);

async function saveCreatedScheduleNow(event: UiEvent) {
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
    if (form.dataset.form === 'pattern-create') {
      if (data.mode === 'replace') {
        const userId = Number(data.user_id);
        const shiftTypeId = data.shift_type_id ? Number(data.shift_type_id) : null;
        const fieldValues = collectFieldValues(form.querySelector('[data-field="mode-replace"]'));
        // Kein Umschalter mehr - ein einzelner Tag ist einfach ein Zeitraum,
        // dessen Von und Bis gleich sind. Nur ein echter Mehrtagesbereich
        // bekommt die Rueckfrage, das entspricht dem bisherigen Verhalten
        // fuer den (haeufigeren) Einzeltag-Fall unveraendert.
        if (data.range_from === data.range_to) {
          // Ein vorhandener Override mit Notiz oder Feldwerten wird ersetzt: "+ Eintrag" macht das zum Hauptweg, also fragt auch der
          // Einzeltag nach (wie der Monats-Editor), ueber dem offenen Formular (confirmOverModal, closeOnConfirm: false).
          const existing = state.overrides.find((row) => Number(row.user_id) === userId && row.date_key === data.range_from);
          const oldFields = existing?.field_values ?? {};
          const losesDetails = existing && ((existing.note && existing.note !== (data.note ?? ''))
            || (Object.keys(oldFields).length > 0 && JSON.stringify(Object.entries(oldFields).sort()) !== JSON.stringify(Object.entries(fieldValues).sort())));
          if (losesDetails && !(await confirmOverModal(t('schedule.editor.loseDetails', { count: 1 }), { confirmLabel: t('schedule.save'), closeOnConfirm: false }))) return;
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
      const asks = overrideEditNeedsConfirm({ originalFrom: data.original_from, originalTo: data.original_to, from: data.from, to: data.to, originalTypeId: data.original_type_id, typeId: shiftTypeId });
      const confirmed = !asks || await confirmOverModal(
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
    showToast(t('schedule.saved'), 'success');
  } catch (error) {
    // Der Dialog bleibt offen mit der Eingabe; nur der Satz.
    showToast(scheduleErrorMessage(error), 'danger');
  }
}

// Eigenes, kleines Modal statt eines vierten Zweigs in saveCreatedSchedule():
// die Registrierung eines Feldes ist ein Ein-Feld-Formular ohne Beruehrung mit
// Mustern/Ausnahmen/Extras, ein weiterer Zweig dort haette nur die ohnehin
// schon grosse Funktion weiter aufgeblaeht.
function openCustomFieldModal(field: CustomField | null = null) {
  const isEdit = Boolean(field);
  openModal({
    title: isEdit ? t('schedule.editCustomField') : t('schedule.createCustomField'),
    size: 'sm',
    initialFocus: dialogInitialFocus(isEdit),
    content: '<form id="schedule-custom-field-form" novalidate class="form-stack schedule-modal-form">'
      + formField(t('schedule.fieldName'), '<input class="form-input" required name="name" maxlength="100" value="' + esc(field?.name ?? '') + '">')
      + '<div class="modal-panel__footer modal-panel__footer--plain"><button type="button" class="btn btn--secondary" data-action="close-modal">' + esc(t('common.cancel')) + '</button><button type="submit" class="btn btn--primary">' + esc(t(isEdit ? 'schedule.save' : 'common.add')) + '</button></div></form>',
    onSave: (modal) => {
      modal.querySelector('#schedule-custom-field-form')?.addEventListener('submit', (event: UiEvent) => saveCustomField(event, field?.id ?? null));
    },
  });
}

const saveCustomField = (event: UiEvent, fieldId: number | null) => submitOnce(event, (inner: UiEvent) => saveCustomFieldNow(inner, fieldId));

async function saveCustomFieldNow(event: UiEvent, fieldId: number | null) {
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
    showToast(t('schedule.saved'), 'success');
  } catch (error) {
    // Der Dialog bleibt offen mit der Eingabe; nur der Satz.
    showToast(scheduleErrorMessage(error), 'danger');
  }
}

// Jede `data-action` dieser Seite, die NICHT schreibt (reine Navigation/
// Ansicht). Eine Positivliste, damit eine spaeter ergaenzte Schreib-Aktion
// standardmaessig gesperrt ist statt standardmaessig offen - die
// Markup-Unterdrueckung (readOnly()-Abfragen in den render*-Funktionen) ist die
// erste Verteidigungslinie, dieser Wachposten in action() die zweite (ein
// veralteter oder per Devtools wiederbelebter Knopf findet denselben Riegel).
// Selbes Muster wie READ_SAFE_ACTIONS in public/pages/waste/common.ts.
const READ_SAFE_ACTIONS = new Set<string>([
  // Reine Navigation zu Einrichten (Leerzustand ohne Schichtart).
  'go-to-shift-types',
  // Die Reiter nennen ihre lesenden Aktionen selbst.
  ...Object.values(VIEWS).flatMap((view) => view.readSafeActions),
]);

// Jeder Reiter fuehrt seine data-actions selbst; die Huelle schlaegt nur nach.
// Ein doppelter Name wuerde still einen anderen Reiter ueberdecken - deshalb wirft das hier.
const VIEW_ACTIONS = new Map<string, ScheduleView['actions'][string]>();
for (const view of Object.values(VIEWS)) {
  for (const [name, handler] of Object.entries(view.actions)) {
    if (VIEW_ACTIONS.has(name)) throw new Error(`Schedule action "${name}" is defined by two views`);
    VIEW_ACTIONS.set(name, handler);
  }
}

async function action(button: HTMLElement) {
  const name = button.dataset.action ?? '';
  if (readOnly() && !READ_SAFE_ACTIONS.has(name)) return;
  try {
    const viewAction = VIEW_ACTIONS.get(name);
    if (viewAction) {
      // `{ reload: true, asked }`: ein Loeschen ist durch - neu laden, zeichnen, melden.
      const result = await viewAction(button);
      if (!result?.reload) return;
      await reloadAfterSave(() => reloadAfterWrite());
      renderPage();
      if (result.asked) refocusAfterRender();
      showToast(t('schedule.deleted'), 'success');
      return;
    }
    if (button.dataset.action === 'open-create') {
      // Der Knopf im Leerzustand der Rotationen legt eine Rotation an - direkt der Editor, nicht die Auswahl.
      openCreateEntry(button.dataset.view || scheduleFabIntent(activeView).view!, { mode: button.dataset.mode || 'pattern' });
      return;
    }
    if (button.dataset.action === 'go-to-shift-types') {
      navigateToView('setup');
      return;
    }
  } catch (error) {
    await reportScheduleError(error);
  }
}

/**
 * Neu laden nach einem Schreibvorgang. Steht der Haushalt offen, kommt seine
 * Woche mit: eine dort angelegte Schichtart oder ein dort angelegter Plan muss
 * im Raster stehen, ohne dass jemand erst den Reiter wechselt. Der Aufrufer zeichnet danach (renderPage()).
 */
async function reloadAfterWrite() {
  await load();
  await VIEWS[activeView]?.reload?.();
}

/**
 * Die Adresse auf die konkrete Tab-Route normalisieren: die nackte Wurzel und
 * die alten Adressen (/schedule/overview ...) zeigen danach ihren Reiter.
 * replaceState - kein zusaetzlicher Verlaufseintrag.
 */
function normaliseUrl(view: string) {
  // Only an address of the shift plan is ours to write: a page that waited for its answers may
  // stand under the address of the next one (#3563).
  if (!/^\/schedule(?:\/|$)/.test(window.location?.pathname ?? '')) return;
  const resolvedRoute = scheduleRouteForView(view);
  if (window.location && window.location.pathname !== resolvedRoute) {
    history.replaceState({ path: resolvedRoute }, '', resolvedRoute);
  }
}

export async function render(container: HTMLElement, { user, signal }: { user?: { id?: number | null; role?: string } | null; signal?: AbortSignal } = {}) {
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
    // Left while it waited: the router empties this page only with the swap, so an error drawn
    // now would stand under the address of the next one (#3586).
    if (root !== container || signal?.aborted) return;
    loadFailed = true;
    const shownView = scheduleViewFromPath(window.location?.pathname ?? '') ?? activeView;
    normaliseUrl(shownView);
    container.replaceChildren();
    container.insertAdjacentHTML('beforeend', `<div class="schedule-page app-page app-page--full" data-composition="full">
    ${scheduleHeadHtml(shownView)}
    <div class="schedule-body" id="schedule-body" role="tabpanel" tabindex="0"></div>
  </div>`);
    const tabsEl = container.querySelector<HTMLElement>('.schedule-tabs');
    scheduleTablist = wireTablist(tabsEl, {
      activeId: shownView,
      manualActivation: true,
      onChange: (id) => navigateToView(id),
    });
    attachSegmentIndicator(tabsEl);
    mountLoadError(container.querySelector<HTMLElement>('.schedule-body'), {
      title: t('common.errorOccurred'),
      error,
      retryLabel: t('common.retry'),
      onRetry: () => render(container, { user, signal }),
    });
    return;
  }
  // Left while it waited: `location` already names the next page, and there is no page left to fill.
  if (signal?.aborted) return;
  // S-10: ein ausdruecklicher Tab-Deep-Link (Dashboard-Kachel, Erinnerung,
  // ein gemerkter Browser-Verlaufseintrag) gewinnt IMMER - er ist eine
  // explizite Anfrage, keine geerbte Sitzungsvorgabe. Nur die nackte Wurzel
  // '/schedule' faellt auf "Mein Plan" zurueck (oder, nach dem
  // allerersten Laden, auf die eigene Tab-Wahl der Person - siehe naechster
  // Kommentar).
  const requestedView = scheduleViewFromPath(window.location.pathname);
  if (requestedView) {
    setActiveView(requestedView);
    initialViewDecided = true;
  } else if (!initialViewDecided) {
    // DER STARTREITER IST "MEIN PLAN": die nackte Wurzel '/schedule' oeffnet ihn, auch fuer einen
    // Haushalt ohne Schichtart (er zeigt dann den Leerzustand, der sie anlegt - wie jeder Reiter
    // ausser Einrichten). Nur beim allerersten Laden entschieden (initialViewDecided), niemals
    // danach - ein spaeterer Besuch soll die eigene Tab-Wahl der Person nicht ueberschreiben
    // (siehe Kommentar an `activeView` oben).
    setActiveView('mine');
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
  for (const view of Object.values(VIEWS)) view.reset?.();
  renderShell();
  scheduleFab = createPageFab({ id: 'schedule-fab', dockLabel: t('newLabel.scheduleShiftType') });
  root.querySelector<HTMLElement>('.schedule-page')?.appendChild(scheduleFab);
  // The FAB's icon is a placeholder, and the FAB stands there while the tab loads (#3413).
  window.lucide?.createIcons({ el: scheduleFab });
  // activateView() statt eines blossen renderPage(): fuer 'statistics'/
  // 'household' raeumt sie den obigen Reset ins Bild UND laedt frisch nach
  // (genau das, was ein Tab-Wechsel ohnehin tut); fuer 'mine'/'setup'
  // entspricht sie einem einzelnen renderPage().
  // Die Adresse steht VOR dem Laden fest (S-10: die nackte Wurzel und alte
  // Lesezeichen zeigen danach den Reiter, auf dem die Person steht): wer
  // waehrenddessen die Seite verlaesst, soll keinen Verlaufseintrag einer
  // anderen Seite umschreiben.
  normaliseUrl(activeView);
  await activateView(activeView);
  if (root !== container || !container.isConnected) return;
  window.lucide?.createIcons({ el: root });
}

/**
 * S-10: Soft-Navigation zwischen Schedule-Tabs (vom Router aufgerufen, wenn
 * dieses Modul bereits gerendert ist - siehe shell/router/routes.ts' SCHEDULE_PAGE_ROUTES).
 * Tauscht nur `.schedule-body` aus (ueber activateView(), dieselbe Funktion
 * wie ein Tab-Klick), kein Full-Reload. Rueckgabe false erzwingt volles
 * Rendern (hier nur, wenn der Container bereits verschwunden ist).
 */
export async function update({ path }: { path?: string } = {}) {
  if (!root?.isConnected || loadFailed) return false;
  const requestedView = scheduleViewFromPath(path || window.location.pathname);
  const nextView = requestedView ?? activeView;
  normaliseUrl(nextView);
  if (nextView !== activeView) {
    await activateView(nextView);
    // Den Stand des neuen Reiters hat renderPage() in dessen eigenem Port
    // gesetzt (oben, der Haushalt auf heute) - der Router
    // fasst den Seitenport nicht noch einmal an (utils/router-navigate.ts).
    return 'own-scroll';
  }
  return true;
}

// Reines Verhalten statt Text-Muster (PR #930 review): beide Funktionen sind
// bereits pur bzw. nehmen ihre Eingabe jetzt als Parameter statt sie fest aus
// `state` zu lesen - ein Test kann so echte Tage hineingeben und das Ergebnis
// pruefen, statt nur zu belegen, dass der Funktionsname im Quelltext steht.
// Test-Haken: der Zustand, den ein Seitenbesuch ueberlebt, zurueck auf "Modul frisch geladen" (test/schedule-harness.js).
const freshState = structuredClone(state);
function resetForTest() {
  setState(structuredClone(freshState));
  setActiveView('mine');
  initialViewDecided = false;
  renderedView = null;
  loadFailed = false;
  pendingTabDirection = null;
}

export const __test = {
  resetForTest,
  ...Object.assign({}, ...Object.values(VIEWS).map((view) => view.testApi)),
  ...typeDialogTestApi,
  ...rotationTestApi,
  action, reportMissingShiftTypes, scheduleFabIntent, formField, reminderOffsetField, emptyPatternState,
  scheduleState: () => state, userOptions, setOwnerContext, rangeDifference, overrideEditNeedsConfirm, wireRangeFollow, reportReversedRange, saveCreatedSchedule, saveCustomField, savePatternEdit: saveRotation,
  setActiveViewForTest: setActiveView, setRootForTest: (element: HTMLElement) => { setRoot(element); scheduleTablist = null; }, scheduleErrorMessage, VIEWS,
};
