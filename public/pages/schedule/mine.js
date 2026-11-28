import { t } from '/i18n.js';
import { dateRangeText, dateText } from '/utils/date-format.js';
import { esc } from '/utils/html.js';
import { shiftTypeLabel } from '/utils/shift-label.js';
import { todayKey, addLocalDays } from '/utils/date.js';
import { memberRanks, memberRankOf } from '/utils/member-order.js';
import { emptyStateHTML } from '/utils/empty-state.js';
import { rowActionHtml } from '/utils/row-action.js';
import { canWrite, editDeleteMenu, emptyPatternState, emptyPlanningNeedsTypesState, planningNeedsShiftTypes, readOnly, state, userName, scheduleErrorMessage, deleteUnlessGone, planFabIntent, renderSchedulePage, requestReload, openDialog } from '/pages/schedule/shared.js';
import { confirmModal, refocusAfterRender } from '/components/modal.js';
import { api } from '/api.js';
import * as plan from '/pages/schedule/mine-plan.js';
import { resolveWinningPatternId, patternDaysEditorHtml, patternDaysExceedingCycleLength, cycleDayNextDate, cycleDayHeaderLabel, windowsOverlap, findOverlappingActivePattern } from '/pages/schedule/rotation.js';

// ZWEISPALTIG: Teil der vollbreiten Schedule-Seite (pages/schedule.js) - ihre
// Zeilenlisten tragen deren Kopf und Bedienzeilen, kein eigenes Lesemass.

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
// TOTER CODE: die Handler und Helfer dieser Datei stammen aus der Planungsliste vor dem
// Umbau (WP-C); der Reiter zeichnet sie nicht mehr. Wer sie braucht (WP-G: Rotationszeilen in
// Einrichten), uebernimmt sie dort; WP-H loescht den Rest.
const legacyActions = {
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

const legacyReadSafe = ['edit-pattern'];

const actions = { ...legacyActions, ...plan.actions };

/** Der Reiter-Deskriptor: die Huelle (pages/schedule.js) schlaegt ihn nur nach. */
export const view = {
  id: 'mine',
  render: plan.renderMine,
  renderNav: plan.renderMineNav,
  activate: plan.activate,
  reload: plan.reload,
  reset: plan.reset,
  afterRender: plan.afterRender,
  fabIntent: planFabIntent,
  actions,
  readSafeActions: [...legacyReadSafe, ...plan.readSafeActions],
  testApi: { planningPanel, patternRow, patternDaysEditorHtml, overrideGroups, extraGroups, patternsInMemberOrder, emptyOverrideState, emptyExtraShiftsState, sameFieldValues, patternDaysExceedingCycleLength, cycleDayNextDate, cycleDayHeaderLabel, windowsOverlap, findOverlappingActivePattern, resolveWinningPatternId },
};
