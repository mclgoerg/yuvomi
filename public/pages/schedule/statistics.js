import { api } from '/api.js';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.js';
import { esc } from '/utils/html.js';
import { renderSkeletonList } from '/utils/skeleton.js';
import { shiftTypeLabel } from '/utils/shift-label.js';
import { todayKey, parseLocalDateKey } from '/utils/date.js';
import { reportFieldErrors, constraintErrors } from '/components/modal.js';
import { emptyStateHTML, loadErrorHTML } from '/utils/empty-state.js';
import { requestActivate, bumpStatisticsRequestId, canManageOthers, currentUserId, formData, formField, formValue, formatHours, monthKey, renderSchedulePage, root, scheduleErrorMessage, setStatistics, shiftMinutes, state, statistics, statisticsRequestId, userName, userOptions } from '/pages/schedule/shared.js';
import { attachSegmentIndicator } from '/utils/segment-indicator.js';

// Die drei Berichtszeitraeume der Auswertung - EINE Liste fuer Segment und
// Auswahlfeld (R9 M11), damit beide nie verschiedene Wahlen anbieten.
const STATISTICS_RANGES = [['current', 'schedule.currentMonth'], ['months', 'schedule.selectedMonths'], ['custom', 'schedule.customRange']];

function monthBounds(month) {
  if (!/^\d{4}-\d{2}$/.test(month || '')) return null;
  const [year, value] = month.split('-').map(Number);
  if (value < 1 || value > 12) return null;
  const lastDay = new Date(Date.UTC(year, value, 0)).getUTCDate();
  return { from: month + '-01', to: month + '-' + String(lastDay).padStart(2, '0') };
}

function statisticBounds() {
  const current = monthBounds(monthKey());
  if (statistics.range === 'current') return current;
  if (statistics.range === 'months') {
    const first = monthBounds(statistics.monthFrom);
    const last = monthBounds(statistics.monthTo);
    if (!first || !last || first.from > last.from) return null;
    return { from: first.from, to: last.to };
  }
  if (!statistics.from || !statistics.to || statistics.from > statistics.to) return null;
  return { from: statistics.from, to: statistics.to };
}

// Personenbezogen und konfigurierbar (users.schedule_weekly_hours), NICHT ein
// Haushaltsfeld - ein Teilzeit- und ein Vollzeit-Mitglied im selben Haushalt
// haben unterschiedliche Sollstunden. 40 ist der Rueckfall, solange niemand
// einen eigenen Wert gesetzt hat; die Markierung bleibt ein Hinweis, kein
// Urteil - es gibt keine Ablehnung, nur eine Zahl neben einer anderen.
const DEFAULT_WEEKLY_HOURS = 40;

export function overtimeInfo(entries, weeklyHours = DEFAULT_WEEKLY_HOURS) {
  const days = entries
    .map((entry) => ({ day: parseLocalDateKey(entry.date_key).getTime(), minutes: entry.shift_type ? (shiftMinutes(entry.shift_type) ?? 0) : 0 }))
    .sort((a, b) => a.day - b.day);
  const sixDaysMs = 6 * 86400000;
  let windowStart = 0;
  let windowSum = 0;
  let worstWindowMinutes = 0;
  for (let end = 0; end < days.length; end += 1) {
    windowSum += days[end].minutes;
    while (days[windowStart].day < days[end].day - sixDaysMs) {
      windowSum -= days[windowStart].minutes;
      windowStart += 1;
    }
    worstWindowMinutes = Math.max(worstWindowMinutes, windowSum);
  }
  const excessMinutes = Math.max(0, worstWindowMinutes - weeklyHours * 60);
  return { over: excessMinutes > 0, excessMinutes };
}

// Vorlauf-Auswahl (Presets, eigene Eingabe): utils/schedule-reminder-offset.js,
// geteilt mit dem Einstellungsblatt des Moduls (settings/pages/personal-schedule.js).

function statisticsSummary() {
  const types = new Map();
  let freeDays = 0;
  for (const entry of statistics.entries) {
    if (!entry.shift_type) { freeDays += 1; continue; }
    const id = Number(entry.shift_type.id);
    const item = types.get(id) || { type: entry.shift_type, count: 0, minutes: 0, hasHours: false };
    const minutes = shiftMinutes(entry.shift_type);
    item.count += 1;
    if (minutes != null) { item.minutes += minutes; item.hasHours = true; }
    types.set(id, item);
  }
  const values = [...types.values()].sort((a, b) => b.count - a.count || a.type.name.localeCompare(b.type.name));
  return { values, freeDays, totalCount: values.reduce((total, item) => total + item.count, 0), totalMinutes: values.reduce((total, item) => total + item.minutes, 0) };
}

/**
 * `magnitudeOf` gives the raw number the bar length compares (count or
 * minutes); `valueFor` gives its display string ("9" vs "9 h"). The bar
 * scales relative to the largest item in THIS list, not a fixed axis - a
 * floor keeps the smallest bar visible instead of collapsing to a hairline.
 */
function statisticsRows(items, valueFor, magnitudeOf, emptyLabel) {
  if (!items.length) return '<p class="schedule-stat-empty">' + esc(emptyLabel) + '</p>';
  const max = Math.max(...items.map(magnitudeOf), 1);
  return '<div class="schedule-stat-list">' + items.map((item) => {
    const scale = Math.max(0.03, magnitudeOf(item) / max).toFixed(3);
    const color = esc(item.type.color);
    const name = esc(shiftTypeLabel(item.type));
    return '<div class="schedule-stat-row">'
      + '<div class="schedule-stat-row__head">'
      + '<span class="schedule-swatch" style="--schedule-color:' + color + '"></span>'
      + '<span class="schedule-stat-row__name">' + name + '</span>'
      + '<strong>' + esc(valueFor(item)) + '</strong>'
      + '</div>'
      + '<div class="schedule-stat-row__track"><div class="schedule-stat-row__fill" style="--schedule-color:' + color + '; --bar-scale:' + scale + '"></div></div>'
      + '</div>';
  }).join('') + '</div>';
}

// Liest `statisticsRequestId` bewusst OHNE Parameter: der Aufrufer (requestActivate()/
// submitForm()) erhoeht den geteilten Zaehler synchron, BEVOR er diese Funktion
// ruft (kein await dazwischen), sodass die hier gelesene Nummer garantiert die
// ist, die der Aufrufer gerade reserviert hat. Kommt die Antwort zurueck,
// nachdem ein juengerer Aufruf den Zaehler weitergedreht hat, ist dieses
// Ergebnis veraltet und darf `statistics` nicht mehr ueberschreiben - sonst
// gewinnt ein schnelles Doppel-Klicken auf "Anwenden" oder ein rascher
// Tab-Wechsel manchmal die AELTERE Antwort gegen die juengere.
export async function refreshStatistics() {
  const requestId = statisticsRequestId;
  const bounds = statisticBounds();
  // S-06: ein ungueltiger Zeitraum (leer oder umgekehrt, from > to) ist kein
  // Verbindungsfehler - kein Fetch, kein Fehler-Toast, nur der bereits
  // vorhandene "Waehle einen gueltigen Zeitraum"-Zustand (renderStatistics()'
  // !bounds-Zweig unten). Vorher warf diese Funktion hier, und beide Aufrufer
  // (requestActivate()/submitForm()) fingen das im catch als generischen Fehler
  // auf (statistics.error = true) - der invalidRange-Text existierte zwar
  // schon lange, war aber ueber keinen der beiden Wege je erreichbar.
  if (!bounds) {
    if (requestId !== statisticsRequestId) return; // ueberholt, siehe Kommentar unten
    setStatistics({ ...statistics, bounds: null, loading: false });
    return;
  }
  const userId = statistics.userId || currentUserId;
  const result = await api.get('/schedule/entries?from=' + encodeURIComponent(bounds.from) + '&to=' + encodeURIComponent(bounds.to) + '&user_id=' + encodeURIComponent(userId));
  if (requestId !== statisticsRequestId) return; // ueberholt - eine juengere Anfrage laeuft/liegt bereits vor
  setStatistics({ ...statistics, userId: Number(userId), entries: result.data?.entries ?? [], bounds, loading: false });
}

/**
 * Woche neu laden, wenn overview.weekCursor sich aendert - die Auswahl der
 * Personen (overview.selectedIds) loest NIE einen Fetch aus, nur eine
 * Neuzeichnung; nur der Wochenwechsel tut das (siehe requestActivate()/
 * navigateOverviewWeek()).
 *
 * Liest `overviewRequestId` bewusst OHNE Parameter, aus demselben Grund wie
 * refreshStatistics() oben: der Aufrufer erhoeht den Zaehler synchron direkt
 * vor diesem Aufruf, ohne await dazwischen - was hier gelesen wird, ist also
 * garantiert die gerade reservierte Nummer. Kommt die Antwort zurueck,
 * nachdem ein juengerer Wochen-/Tab-Wechsel den Zaehler weitergedreht hat, ist
 * sie veraltet und darf `overview` nicht mehr ueberschreiben (schnelles
 * Vor-/Zurueck-Klicken liess sonst manchmal die AELTERE Woche gewinnen).
 */
/* LADEN ZEIGT DIE FORM DES INHALTS, NICHT EINEN SATZ (R16, Bewegung). Hier
 * stand eine Karte mit dem Wort "Laedt..." - die einzige Textkarte der App an
 * der Stelle, an der jedes andere Modul sein Skelett zeigt, und sie sprang
 * beim Eintreffen der Daten auf eine voellig andere Hoehe. Der Satz bleibt
 * fuer Screenreader (`role="status"`), sichtbar ist das geteilte Skelett:
 * eine Zeile je gewaehlter Person in der Uebersicht, drei Bloecke in der
 * Auswertung. */
function scheduleLoadingHtml({ rows, lines }) {
  return `<div class="schedule-stat-loading" role="status" aria-live="polite"><span class="sr-only">${esc(t('common.loading'))}</span>${renderSkeletonList({ rows, lines })}</div>`;
}

/**
 * Wechselt den Berichtszeitraum der Auswertung - aus dem Segment wie aus dem
 * schmalen Auswahlfeld (R9 M11).
 *
 * Review zu #1099: ++statisticsRequestId hier, aus demselben Grund wie beim
 * Wochenwechsel in Overview (++overviewRequestId) - ohne den Zaehler
 * weiterzudrehen, besteht eine noch laufende Anfrage von VOR dem Range-Wechsel
 * ihren statisticsRequest === statisticsRequestId-Vergleich weiterhin und
 * zeichnet die Zahlen des ALTEN Bereichs unter der neu gewaehlten Spanne.
 * `error: false` daneben, sonst ueberlebt ein Fehlerzustand vom vorigen
 * Bereich den Wechsel.
 */
export function setStatisticsRange(range) {
  if (!STATISTICS_RANGES.some(([value]) => value === range)) return;
  setStatistics({ ...statistics, range, entries: [], bounds: null, loading: false, error: false });
  bumpStatisticsRequestId();
  renderSchedulePage();
  applyStatistics();
}

/**
 * KEIN ANWENDEN-KNOPF (R19, Critique 2026-10-16): wer Person oder Zeitraum
 * wechselte, sah bis zum Tipp auf "Auswertung anzeigen" die alten oder gar
 * keine Zahlen. Jede Aenderung im Filter rechnet jetzt sofort neu - ueber
 * denselben Weg wie vorher das Absenden (submitForm, Generationszaehler).
 */
export function applyStatistics() {
  root?.querySelector('form[data-form="statistics"]')?.requestSubmit?.();
}

export function renderStatistics() {
  const bounds = statistics.bounds || statisticBounds();
  const summary = statisticsSummary();
  const weeklyHours = state.weeklyHours ?? DEFAULT_WEEKLY_HOURS;
  // S-24: aus heisst wirklich aus - keine Karte, kein Rechnen, nicht nur ein
  // verstecktes Ergebnis. `overtime?.over` unten bleibt dieselbe Pruefung wie
  // zuvor, `null` faellt einfach durch wie ein "kein Ueberschuss"-Ergebnis es
  // auch schon tat.
  const overtime = state.overtimeEnabled ? overtimeInfo(statistics.entries, weeklyHours) : null;
  const selectedUser = statistics.userId || currentUserId;
  const range = statistics.range;
  const countItems = [...summary.values];
  const hourItems = summary.values.filter((item) => item.hasHours);
  const controls = range === 'months'
    ? formField(t('schedule.monthFrom'), '<input class="form-input" required type="month" name="month_from" value="' + esc(statistics.monthFrom || monthKey()) + '">', '', { star: false })
      + formField(t('schedule.monthTo'), '<input class="form-input" required type="month" name="month_to" value="' + esc(statistics.monthTo || monthKey()) + '">', '', { star: false })
    : range === 'custom'
      // S-06: "Valid from/until" ist Muster-Vokabular (patternFields() oben) -
      // ein Berichtszeitraum ist kein Gueltigkeitsfenster. rangeFrom/rangeTo
      // sind dieselben Schluessel, die Override-/Extra-Bereiche schon tragen.
      ? formField(t('schedule.rangeFrom'), '<yuvomi-datepicker required name="from" type="date" label="' + esc(t('schedule.rangeFrom')) + '" value="' + esc(statistics.from || bounds?.from || todayKey()) + '"></yuvomi-datepicker>', '', { star: false })
        + formField(t('schedule.rangeTo'), '<yuvomi-datepicker required name="to" type="date" label="' + esc(t('schedule.rangeTo')) + '" value="' + esc(statistics.to || bounds?.to || todayKey()) + '"></yuvomi-datepicker>', '', { star: false })
      : '';
  // Ohne `bounds` gibt es keine Auswertung, sondern einen ungueltigen Zeitraum:
  // `statisticBounds()` antwortet mit null, `refreshStatistics()` wirft, und der
  // catch-Zweig rendert genau hierher zurueck. Vorher stand da `bounds.from` -
  // ein TypeError, noch bevor der Fehler-Toast lief. Die Seite blieb auf dem
  // vorigen Ergebnis stehen und sagte nichts.
  // Ein fehlgeschlagener Ladevorgang darf NIE als "0 Schichten - 0 h" landen -
  // das ist von einem echten leeren Monat nicht zu unterscheiden und ohne den
  // (laengst verschwundenen) Fehler-Toast bliebe der Nutzer bei einer stillen
  // Falschaussage. Eigener Zweig, denselben Fehlerzustand wie andere Module
  // (mountLoadError/emptyStateHTML variant:'error') statt erfundener Zahlen.
  const printable = !statistics.loading && !statistics.error && Boolean(bounds) && statistics.entries.length > 0;
  const results = statistics.loading
    ? scheduleLoadingHtml({ rows: 3, lines: 2 })
    : statistics.error
      ? loadErrorHTML({ title: t('common.errorGeneric'), error: statistics.error, attrs: { 'data-action': 'retry-statistics' } })
      : !bounds
      ? '<p class="card card--padded schedule-stat-empty" role="status">' + esc(t('schedule.invalidRange')) + '</p>'
      : !statistics.entries.length
      // LEER IST EIN ZUSTAND, KEINE ZWEI LEEREN KARTEN (R19): ohne einen
      // Eintrag im Zeitraum standen "0 Schichten", "0 h" und zwei Karten mit
      // "Keine Daten". Jetzt EIN Leerzustand, der Zeitraum und Person nennt.
      ? '<p class="schedule-stat-period u-meta">' + esc(t('schedule.statisticsFor', { user: userName(selectedUser), from: dateText(bounds.from), to: dateText(bounds.to) })) + '</p>'
        + emptyStateHTML({ icon: 'chart-column', title: t('schedule.noStatistics') })
      : '<p class="schedule-stat-period u-meta">' + esc(t('schedule.statisticsFor', { user: userName(selectedUser), from: dateText(bounds.from), to: dateText(bounds.to) })) + '</p>'
      + '<div class="metric-grid schedule-stat-metrics' + (overtime?.over ? ' schedule-stat-metrics--with-overtime' : '') + '">'
      + '<article class="metric-card"><div class="metric-card__label">' + esc(t('schedule.shiftCounts')) + '</div><div class="metric-card__value">' + esc(String(summary.totalCount)) + '</div><div class="metric-card__note">' + esc(summary.freeDays ? t('schedule.shifts') + ' · ' + t('schedule.freeDaysCount', { count: summary.freeDays }) : t('schedule.shifts')) + '</div></article>'
      // Re-Critique 2026-09-28 (A2 P2-4): die Kachel zeigt die SUMME und heisst
      // so - vorher "Stunden je Schichtart" ueber einer Gesamtzahl. Die Summen
      // stehen nur hier; die Karten darunter tragen keine "Gesamt"-Zeile mehr.
      + '<article class="metric-card"><div class="metric-card__label">' + esc(t('schedule.totalHours')) + '</div><div class="metric-card__value">' + esc(formatHours(summary.totalMinutes)) + '</div><div class="metric-card__note">' + esc(t('schedule.plannedNote')) + '</div></article>'
      + (overtime?.over ? '<article class="metric-card metric-card--warning"><div class="metric-card__label">' + esc(t('schedule.overtime')) + '</div><div class="metric-card__value">+' + esc(formatHours(overtime.excessMinutes)) + '</div><div class="metric-card__note">' + esc(t('schedule.overtimeNote', { hours: weeklyHours })) + '</div></article>' : '')
      + '</div>'
      + '<div class="schedule-stat-sections">'
      + '<section class="card card--padded schedule-stat-card"><div><h2 class="u-section-title">' + esc(t('schedule.shiftCounts')) + '</h2><p class="u-meta">' + esc(t('schedule.shiftCountsDescription')) + '</p></div>' + statisticsRows(countItems, (item) => String(item.count), (item) => item.count, t('schedule.noStatistics')) + '</section>'
      + '<section class="card card--padded schedule-stat-card"><div><h2 class="u-section-title">' + esc(t('schedule.workedHours')) + '</h2><p class="u-meta">' + esc(t('schedule.workedHoursDescription')) + '</p></div>' + statisticsRows(hourItems, (item) => formatHours(item.minutes), (item) => item.minutes, t('schedule.noStatistics')) + '</section>'
      + '</div>';
  // DIE AUSWERTUNG OEFFNET MIT DEN ZAHLEN (Re-Critique 2026-09-27, A2 P1).
  // "Meine Einstellungen" stand als erste Karte ueber allem: mobil 525px hoch,
  // die erste Kennzahl bei y=994 unter einem 844er-Fenster - wer "Auswertung"
  // antippte, sah Einstellungen. Jetzt: Zeitraum, Zahlen, und die
  // Einstellungen dahinter. Sie bleiben auf diesem Tab, weil sie die Zahlen
  // betreffen (Wochenstunden -> Ueberstunden-Kachel).
  return '<section class="schedule-statistics">'
    + '<form class="card card--padded schedule-stat-filters" novalidate data-form="statistics">'
    // S-13 (UX-Audit, Entscheidung D-B): userOptions() statt der vollen
    // state.users-Liste - ein Nicht-Admin sieht hier nur sich selbst, ein
    // Admin weiterhin alle. Das ist eine reine Client-Einschraenkung der
    // AGGREGAT-Ansicht: GET /schedule/entries selbst bleibt fuer jeden mit
    // Schichtplan-Lesezugriff fuer JEDEN user_id abrufbar (Today-Karte/
    // Uebersicht/Kalender/Dashboard-Kachel brauchen genau das, absichtlich
    // haushaltweit) - diese Auswahl versteckt nur die bequeme Auswertungs-
    // Zusammenfassung fuer fremde Konten, sie sperrt keine Rohdaten.
    + formField(t('schedule.owner'), '<select class="form-input" required name="user_id">' + userOptions(canManageOthers ? selectedUser : currentUserId) + '</select>')
    + '<div class="form-field schedule-stat-range"><span class="form-label">' + esc(t('schedule.statisticsRange')) + '</span><div class="segmented schedule-stat-range__choices" role="group" aria-label="' + esc(t('schedule.statisticsRange')) + '">'
    + STATISTICS_RANGES.map(([value, label]) => '<button type="button" class="segmented__item' + (range === value ? ' is-active' : '') + '" data-action="statistics-range" data-range="' + value + '" aria-pressed="' + (range === value ? 'true' : 'false') + '">' + esc(t(label)) + '</button>').join('')
    + '</div>'
    // R9 M11: dieselbe Wahl als Auswahlfeld fuer ein schmales Feld. Drei
    // Segmente brauchen gemessen 387px; bei 390px stand das Feld auf 324px und
    // scrollte seitlich ("Eigener Zeitraum" endete bei x=418). Welche der beiden
    // Formen sichtbar ist, entscheidet die Breite des Felds (schedule.css,
    // Container `schedule-stat-range`), nicht das Fenster - die unsichtbare ist
    // `display: none` und damit auch fuer Screenreader weg.
    + '<select class="form-input schedule-stat-range__select" name="statistics_range" aria-label="' + esc(t('schedule.statisticsRange')) + '">'
    + STATISTICS_RANGES.map(([value, label]) => '<option value="' + value + '"' + (range === value ? ' selected' : '') + '>' + esc(t(label)) + '</option>').join('')
    + '</select></div>' + (controls ? '<div class="schedule-stat-dates">' + controls + '</div>' : '')
    // DRUCKEN NUR, WO ES ETWAS ZU DRUCKEN GIBT (R20, Re-Critique 2026-10-17 a3):
    // ueber dem Leerzustand druckte der Knopf eine leere Seite.
    + (printable ? '<div class="schedule-stat-filter-actions">'
    + '<button type="button" class="btn btn--secondary" data-action="print-statistics"><i data-lucide="printer" aria-hidden="true"></i>' + esc(t('schedule.print')) + '</button></div>' : '') + '</form>'
    + results + '</section>';
}

export async function submitStatisticsForm(event) {
  event.preventDefault();
  const form = event.target;
  // KEINE BROWSER-BLASEN (Critique R21, Muster der Gesundheit): das Formular
  // traegt `novalidate`, die Regeln des Markups melden sich am Feld.
  if (reportFieldErrors(constraintErrors(form))) return;
  const data = formData(form);
  // Reserviert die Generation dieses Statistik-Ladevorgangs (siehe
  // refreshStatistics()/requestActivate()) - nur fuer den 'statistics'-Zweig
  // gesetzt, aber ausserhalb von try/catch deklariert, damit der catch-Zweig
  // unten denselben Wert lesen kann.
  let statisticsRequest = null;
  try {
    if (form.dataset.form === 'statistics') {
      statisticsRequest = bumpStatisticsRequestId();
      setStatistics({
        ...statistics,
        userId: Number(formValue(form, 'user_id', data.user_id)),
        monthFrom: formValue(form, 'month_from', data.month_from || statistics.monthFrom).slice(0, 7),
        monthTo: formValue(form, 'month_to', data.month_to || statistics.monthTo).slice(0, 7),
        from: formValue(form, 'from', data.from || statistics.from),
        to: formValue(form, 'to', data.to || statistics.to),
        entries: [],
        bounds: null,
        loading: true,
        error: false,
      });
      renderSchedulePage();
      await refreshStatistics();
      // Ueberholt? Eine juengere Anfrage (Tab-Wechsel, erneutes Absenden) hat
      // den Zaehler inzwischen weitergedreht - ihr Ergebnis zaehlt, nicht
      // dieses.
      if (statisticsRequest === statisticsRequestId) renderSchedulePage();
      return;
    }
    // Kein weiterer Zweig: Anlegen und Bearbeiten laufen in Dialogen (an
    // document.body, nicht in `root`), die ihr Formular selbst verdrahten
    // (saveCreatedSchedule(), saveShiftTypeEdit(), savePatternEdit()). Dieser
    // Delegierte an `root` sieht nur noch den Filter der Auswertung.
  } catch (error) {
    if (form.dataset.form === 'statistics') {
      // Die Flaeche zeigt den Fehler selbst - kein Toast daneben (Critique R19).
      // Eine ueberholte Anfrage schweigt: die juengere entscheidet.
      if (statisticsRequest === statisticsRequestId) {
        setStatistics({ ...statistics, loading: false, error });
        renderSchedulePage();
      }
      return;
    }
    window.yuvomi?.showToast(scheduleErrorMessage(error), 'danger');
  }
}

/**
 * data-action-Handler des Statistik-Reiters (Klick-Delegat in der Huelle).
 * Die Huelle (pages/schedule.js) vereint alle Tabellen in action(); jede Aktion
 * hier liest nur (READ_SAFE) oder prueft ihr Recht selbst.
 */
const actions = {
  'print-statistics': async () => {
    window.print();
    return;
  },
  'statistics-range': async (button) => {
    // Zaehler und Zuruecksetzen stehen in setStatisticsRange() (Review zu #1099).
    setStatisticsRange(button.dataset.range);
    return;
  },
  // Wiederholen-CTA des Fehlerzustands (renderStatistics()/renderOverview()) -
  // laeuft ueber activateView(), denselben Weg wie ein Tab-Wechsel, damit
  // Ladezustand, Generationszaehler und Fehler-Rueckstellung an genau einer
  // Stelle bleiben statt hier verdoppelt zu werden.
  'retry-statistics': async () => {
    await requestActivate('statistics');
    return;
  },
};

const readSafeActions = ['print-statistics', 'statistics-range', 'retry-statistics'];

/** Laden beim Oeffnen des Reiters; `paint()` zeichnet (mit Blende beim Reiterwechsel). */
async function activate({ paint }) {
  const requestId = bumpStatisticsRequestId();
  setStatistics({ ...statistics, entries: [], bounds: null, loading: true, error: false });
  paint();
  try { await refreshStatistics(); }
  catch (error) {
    if (requestId !== statisticsRequestId) return;
    setStatistics({ ...statistics, loading: false, error });
  }
  if (requestId === statisticsRequestId) renderSchedulePage();
}

/** Das schmale Auswahlfeld und jede Aenderung im Filter rechnen sofort neu (kein Anwenden-Knopf). */
function onChange(event) {
  if (event.target.matches('.schedule-stat-range__select')) {
    // Das schmale Gegenstueck zum Segment (R9 M11) - derselbe Wechsel.
    setStatisticsRange(event.target.value);
  } else if (event.target.closest('form[data-form="statistics"]')) {
    // Person, Monate oder Tage: sofort neu rechnen (applyStatistics).
    applyStatistics();
  }
}

/** Der Zeitraum entsteht mit jedem Zeichnen neu: der Schluessel laesst die neue Kapsel von der Stelle der alten gleiten. */
function afterRender(body) {
  const range = body.querySelector('.schedule-stat-range__choices');
  if (range) attachSegmentIndicator(range, { key: 'schedule-stat-range' });
}

/** Bei jedem Seitenbesuch: Person und Zeitraum auf Anfang, nichts vom letzten Besuch (M-5). */
function reset() {
  setStatistics({ ...statistics, userId: currentUserId, monthFrom: monthKey(), monthTo: monthKey(), from: todayKey(), to: todayKey(), entries: [], bounds: null, error: false });
}

/** Der Reiter-Deskriptor: die Huelle (pages/schedule.js) schlaegt ihn nur nach. */
export const view = {
  id: 'statistics',
  render: renderStatistics,
  activate,
  reset,
  afterRender,
  onChange,
  onSubmit: submitStatisticsForm,
  // Eine reine Leseansicht: kein "Anlegen".
  fabIntent: () => null,
  actions,
  readSafeActions,
  testApi: { renderStatistics, overtimeInfo, setStatisticsEntries: (entries) => { setStatistics({ ...statistics, entries }); } },
};
