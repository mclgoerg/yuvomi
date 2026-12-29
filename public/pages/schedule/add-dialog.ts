// "Was moechtest du eintragen?" - der Dialog hinter dem FAB "+ Eintrag" (Mein Plan, Haushalt). Er fragt
// zuerst die Absicht, nicht das Formular: vier Wege in einfachen Worten, jeder mit einem Beispiel aus
// Kuerzel-Kacheln. Danach oeffnet der passende Editor - der Dialog selbst schreibt nichts.
import type { DialogOpeners } from './types.ts';
import type { ShiftType, UiEvent } from './types.ts';
import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { defaultDateInPeriod, monthPeriodKeys } from '/shared/date.ts';
import { openModal } from '/components/modal/index.ts';
import { hasClockTimes, readOnly, monthKey, openDialog, selectedOwner, shiftUnitHtml, state } from './shared.ts';
import { ownerChoices } from './rotation.ts';
import { openMonthEditor } from './month-editor.ts';
import { chipsHtml, openRotationEditor, wireRadioChips } from './rotation-editor.ts';

const ABSENCE_NAME = /urlaub|vacation|holiday|vacances|vacaciones|f(é|e)rias|ferie|vakantie|urlop|semester|loma|tatil|άδεια|отпуск|відпустк|休暇|假|휴가/i;

/** Eine Abwesenheit ist eine Schichtart ohne Uhrzeiten (ganztaegig): Urlaub bevorzugt, sonst die erste. null ohne eine. */
export function absenceType(types = state.types) {
  const allDay = types.filter((type) => !hasClockTimes(type));
  return allDay.find((type) => ABSENCE_NAME.test(type.name ?? '')) ?? allDay[0] ?? null;
}

// Die Ziele hinter den Wahlen; ein Test reicht eigene hinein und sieht, was jede Wahl aufruft.
const DEFAULT_OPENERS = { monthEditor: openMonthEditor, rotationEditor: openRotationEditor, dialog: openDialog };

// Das Datum eines neuen Eintrags liegt im angesehenen Monat (Hausregel defaultDateInPeriod): heute, wenn der Monat heute enthaelt, sonst sein erster Tag.
function dateInMonth(month: string) {
  const { from, to } = monthPeriodKeys(month);
  return defaultDateInPeriod(from, to);
}

interface AddContext {
  userId: number | null;
  month: string;
  dateKey: string | null;
  types: ShiftType[];
}

/** Wohin fuehrt jede Wahl - eine reine Zuordnung (Wahl -> Aufruf). */
export const ADD_CHOICES = {
  'single-days': ({ userId, month }: AddContext, open: DialogOpeners) => open.monthEditor({ userId, month, mode: 'paint' }),
  rhythm: ({ userId }: AddContext, open: DialogOpeners) => open.rotationEditor({ userId }),
  extra: ({ userId, month, dateKey }: AddContext, open: DialogOpeners) => open.dialog('create', 'mine', { mode: 'add', userId, dateKey: dateKey ?? dateInMonth(month) }),
  off: ({ userId, month, dateKey, types }: AddContext, open: DialogOpeners) => open.dialog('create', 'mine', { mode: 'replace', userId, dateKey: dateKey ?? dateInMonth(month), typeId: absenceType(types)?.id ?? null }),
};

/** Fuehrt eine Wahl aus: die gewaehlte Person, der Monat (Vorgabe: der laufende) und die Schichtarten fliessen mit. */
export function chooseAddIntent(choice: string, { userId = null, month = monthKey(), dateKey = null, types = state.types }: Partial<AddContext> = {}, openers: DialogOpeners = DEFAULT_OPENERS) {
  const open = ADD_CHOICES[choice as keyof typeof ADD_CHOICES];
  // Ein gegebener Tag bestimmt auch den Monat (eine Woche ueber zwei Monate: der Monats-Editor oeffnet im Monat des Datums).
  return open ? open({ userId: Number(userId), month: dateKey ? dateKey.slice(0, 7) : month, dateKey, types }, openers) : undefined;
}

function examples(choice: string) {
  const timed = state.types.filter(hasClockTimes);
  const pool = timed.length ? timed : state.types;
  const tile = (type: ShiftType | null) => shiftUnitHtml(type, { variant: 'tile', free: !type });
  const at = (index: number) => pool[index % Math.max(pool.length, 1)] ?? null;
  if (choice === 'single-days') return [at(1), at(0), at(2), at(2)].map(tile).join('') + tile(null);
  if (choice === 'rhythm') return [at(0), at(0), at(1), at(1), at(2)].map(tile).join('') + '<i data-lucide="repeat" aria-hidden="true"></i>';
  if (choice === 'extra') return tile(at(1)) + '<b aria-hidden="true">+</b>' + tile(at(2));
  const away = absenceType();
  return [away, away, away].map(tile).join('');
}

const CHOICES = [
  { id: 'single-days', icon: 'paintbrush', title: 'schedule.add.singleDays', text: 'schedule.add.singleDaysText' },
  { id: 'rhythm', icon: 'repeat', title: 'schedule.add.rhythm', text: 'schedule.add.rhythmText' },
  { id: 'extra', icon: 'calendar-plus', title: 'schedule.add.extra', text: 'schedule.add.extraText' },
  { id: 'off', icon: 'tree-palm', title: 'schedule.add.off', text: 'schedule.add.offText' },
];

export function addDialogHtml(selectedUser: number) {
  const chips = ownerChoices().length > 1 ? chipsHtml({ userId: selectedUser }, null, { attr: 'data-add-user' }) : '';
  const choices = CHOICES.map((choice) => '<button type="button" class="add-choice" data-add-choice="' + choice.id + '">'
    + '<span class="add-choice__icon"><i data-lucide="' + choice.icon + '" aria-hidden="true"></i></span>'
    + '<span class="add-choice__text"><b>' + esc(t(choice.title)) + '</b><span>' + esc(t(choice.text)) + '</span><span class="add-choice__examples" aria-hidden="true">' + examples(choice.id) + '</span></span>'
    + '<i data-lucide="chevron-right" class="add-choice__chevron" aria-hidden="true"></i></button>').join('');
  return '<div class="add-dialog">' + chips + '<div class="add-choices">' + choices + '</div></div>';
}

/** Oeffnet den Eintragen-Dialog. `userId` belegt die Person vor (Vorgabe: ich bzw. die erste waehlbare). */
export function openAddDialog({ userId = null, month = null, dateKey = null }: { userId?: number | null; month?: string | null; dateKey?: string | null } = {}) {
  if (readOnly()) return;
  let chosen = Number(userId ?? selectedOwner());
  const people = ownerChoices();
  if (!people.some((user) => Number(user.id) === chosen) && people.length) chosen = Number(people[0].id);
  openModal({
    title: t('schedule.add.title'),
    size: 'md',
    content: addDialogHtml(chosen),
    dirtyGuard: false,
    onSave: (modal) => {
      window.lucide?.createIcons?.({ el: modal });
      const group = modal.querySelector('.rotation-chips');
      if (group) wireRadioChips(group, '[data-add-user]', (chip: HTMLElement) => { chosen = Number(chip.dataset.addUser); });
      modal.addEventListener('click', (event: UiEvent) => {
        const choice = event.target.closest?.('[data-add-choice]');
        if (choice) chooseAddIntent(choice.dataset.addChoice!, { userId: chosen, month: month ?? monthKey(), dateKey });
      });
    },
  });
}
