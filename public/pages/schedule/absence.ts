// Holiday or sick: a person, an all-day shift type or free, the first and the last day in a small calendar. It says
// how many planned entries it replaces and writes the whole range in one request (PUT /schedule/overrides/bulk).
import type { ScheduleEntry, ShiftType } from './types.ts';
import { showToast } from '/utils/toast-show.ts';
import { api } from '/api.js';
import { t, formatMonthYear } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { dateText, dateRangeText, dayNumberText } from '/utils/date-format.ts';
import { addLocalDays, parseLocalDateKey, todayKey, weekdayOrder } from '/shared/date.ts';
import { captureModalContext, closeModal } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { shiftMonth, MAX_BULK_DAYS } from './month-editor-state.ts';
import { canWrite, hasClockTimes, renderSchedulePage, requestReload, scheduleErrorMessage, state, userName, weekdayShortByIndex } from './shared.ts';
import { showPanel, type Panel, type PanelControl } from './panel.ts';
import { changeRange, freshOverrides, overrideOn } from './day-sheet.ts';
import { indexEntries, personDay } from './model.ts';
import { colorStyle, disc, daySummary, dayText } from './parts.ts';
import { people, monthGridOf, weekStart } from './view-state.ts';

export interface AbsenceDraft {
  userId: number;
  /** The all-day shift type, or null for "free". */
  typeId: number | null;
  month: string;
  from: string | null;
  to: string | null;
  entries: ScheduleEntry[];
}

/** The kinds offered: the shift types without clock times (vacation, sick, ...), then "free". */
const absenceTypes = (types: ShiftType[] = state.types) => types.filter((type) => !hasClockTimes(type));

export function rangeDates(from: string, to: string): string[] {
  const dates = [];
  for (let day = from; day <= to && dates.length <= MAX_BULK_DAYS; day = addLocalDays(day, 1)) dates.push(day);
  return dates;
}

/** A tap on a day: the first one starts a range, the second ends it (either order), a third starts anew. */
export function pickDay(draft: Pick<AbsenceDraft, 'from' | 'to'>, dateKey: string) {
  if (!draft.from || draft.to) return { from: dateKey, to: null };
  return dateKey < draft.from ? { from: dateKey, to: draft.from } : { from: draft.from, to: dateKey };
}

const dayOf = (draft: AbsenceDraft, dateKey: string) => personDay(indexEntries(draft.entries), dateKey, draft.userId);

/** The days of the range that already carry a planned entry. */
const replacedCount = (draft: AbsenceDraft, dates: string[]) => dates.filter((dateKey) => dayOf(draft, dateKey).main.length > 0).length;

/** The days whose entered field values the new shift type would drop. */
const lossCount = (userId: number, dates: string[], typeId: number | null) => dates.filter((dateKey) => {
  const row = overrideOn(userId, dateKey);
  return row && Object.keys(row.field_values ?? {}).length > 0 && (row.shift_type_id ?? null) !== typeId;
}).length;

const kindName = (typeId: number | null) => (typeId === null ? t('schedule.day.freeShort') : state.types.find((type) => Number(type.id) === typeId)?.name ?? '');

async function loadEntries(draft: AbsenceDraft) {
  const grid = monthGridOf(`${draft.month}-01`);
  // The shown month and the whole chosen range, which may reach beyond it.
  const from = [grid[0], draft.from ?? grid[0]].sort()[0];
  const to = [grid[grid.length - 1], draft.to ?? draft.from ?? grid[0]].sort()[1];
  const result = await api.get(`/schedule/entries?from=${from}&to=${to}&user_id=${draft.userId}`);
  draft.entries = result.data?.entries ?? [];
}

function absenceHtml(draft: AbsenceDraft) {
  const writable = people().filter((person) => canWrite(person.id));
  const chip = (attrs: string, active: boolean, label: string, lead = '') => `<button type="button" class="filter-chip${active ? ' filter-chip--active' : ''}" ${attrs} aria-pressed="${active}">${lead}${esc(label)}</button>`;
  const who = writable.length > 1 ? `<div class="day-sheet__chips" role="group" aria-label="${esc(t('schedule.owner'))}">${writable.map((person) => chip(`data-panel="person" data-user="${person.id}"`, Number(person.id) === draft.userId, person.display_name, disc(person.id, 20))).join('')}</div>` : '';
  const kinds = [...absenceTypes().map((type) => chip(`data-panel="kind" data-type-id="${type.id}"`, Number(type.id) === draft.typeId, type.name)), chip('data-panel="kind" data-type-id=""', draft.typeId === null, t('schedule.day.freeShort'))].join('');
  const [year, month] = draft.month.split('-').map(Number);
  const head = weekdayOrder(weekStart()).map((index) => `<span class="sv-pick__weekday" aria-hidden="true">${esc(weekdayShortByIndex(index))}</span>`).join('');
  const days = monthGridOf(`${draft.month}-01`).map((dateKey) => {
    const day = dayOf(draft, dateKey);
    const type = daySummary(day).type;
    const inRange = !!draft.from && dateKey >= draft.from && dateKey <= (draft.to ?? draft.from);
    return `<button type="button" class="sv-pick__day${dateKey.slice(0, 7) === draft.month ? '' : ' is-outside'}${inRange ? ' is-picked' : ''}${dateKey === todayKey() ? ' is-today' : ''}" data-panel="day" data-date="${dateKey}" aria-pressed="${inRange}" aria-label="${esc(`${dateText(dateKey, { weekday: true })}: ${dayText(day)}`)}">`
      + `<span aria-hidden="true">${esc(dayNumberText(parseLocalDateKey(dateKey).getDate()))}</span>${type ? `<span class="sv-mark"${colorStyle(type)} aria-hidden="true"></span>` : '<span class="sv-mark sv-mark--none" aria-hidden="true"></span>'}</button>`;
  }).join('');
  const last = draft.to ?? draft.from;
  const dates = draft.from ? rangeDates(draft.from, last!) : [];
  const tooLong = dates.length > MAX_BULK_DAYS;
  const replaced = replacedCount(draft, dates);
  const summary = !draft.from ? t('schedule.views.pickDays')
    : tooLong ? t('schedule.views.rangeTooLong', { count: MAX_BULK_DAYS })
      : `${draft.from === last ? dateText(draft.from, { weekday: true }) : dateRangeText(draft.from, last!)} \u00b7 ${t('schedule.views.daysCount', { count: dates.length })} \u00b7 ${replaced ? t('schedule.views.replaces', { count: replaced }) : t('schedule.views.replacesNone')}`;
  return `<div class="sv-absence">${who}<div class="day-sheet__chips" role="group" aria-label="${esc(t('schedule.shiftType'))}">${kinds}</div>`
    + `<div class="day-sheet__date"><button type="button" class="btn btn--icon btn--ghost" data-panel="month-prev" aria-label="${esc(t('calendar.prevMonth'))}"><i data-lucide="chevron-left" class="sv-flip" aria-hidden="true"></i></button>`
    + `<span aria-live="polite">${esc(formatMonthYear(year, month))}</span>`
    + `<button type="button" class="btn btn--icon btn--ghost" data-panel="month-next" aria-label="${esc(t('calendar.nextMonth'))}"><i data-lucide="chevron-right" class="sv-flip" aria-hidden="true"></i></button></div>`
    + `<div class="sv-pick">${head}${days}</div>`
    + `<p class="sv-absence__summary" role="status">${esc(summary)}</p>`
    + `<button type="button" class="btn btn--primary" data-panel="submit"${draft.from && !tooLong ? '' : ' disabled'}>${esc(t('schedule.views.enterAs', { type: kindName(draft.typeId) }))}</button></div>`;
}

let writing = false;

async function submit(draft: AbsenceDraft, control: PanelControl) {
  if (writing || !draft.from || !canWrite(draft.userId)) return;
  const dates = rangeDates(draft.from, draft.to ?? draft.from);
  if (dates.length > MAX_BULK_DAYS) return;
  writing = true;
  const context = captureModalContext();
  try {
    await freshOverrides(draft.userId, dates);
    const lost = lossCount(draft.userId, dates, draft.typeId);
    if (lost && !(await control.confirm(t('schedule.editor.loseDetails', { count: lost }), { confirmLabel: t('schedule.save') }))) return;
    const range = dates.length === 1 ? dateText(dates[0]) : dateRangeText(dates[0], dates[dates.length - 1]);
    await changeRange({
      userId: draft.userId,
      dates,
      typeId: draft.typeId,
      message: t('schedule.views.absenceSaved', { name: userName(draft.userId), type: kindName(draft.typeId), range }),
      refresh: async () => {
        if (control.inSheet) void closeModal({ force: true, context });
        else control.close();
        await requestReload();
        renderSchedulePage();
        refocusAfterRender();
      },
    });
  } catch (error) {
    showToast(scheduleErrorMessage(error), 'danger');
  } finally {
    writing = false;
  }
}

export function absencePanel(draft: AbsenceDraft): Panel {
  return {
    title: t('schedule.views.absenceTitle'),
    body: () => absenceHtml(draft),
    onClick: async (button, control) => {
      const action = button.dataset.panel;
      const reload = async (patch: Partial<AbsenceDraft>) => {
        const next = { ...draft, ...patch };
        try { await loadEntries(next); } catch (error) { showToast(scheduleErrorMessage(error), 'danger'); return; }
        Object.assign(draft, next);
        control.refresh();
      };
      if (action === 'submit') await submit(draft, control);
      else if (action === 'kind') { draft.typeId = button.dataset.typeId ? Number(button.dataset.typeId) : null; control.refresh(); }
      else if (action === 'person') await reload({ userId: Number(button.dataset.user) });
      else if (action === 'month-prev' || action === 'month-next') await reload({ month: shiftMonth(draft.month, action === 'month-prev' ? -1 : 1) });
      else if (action === 'day') await reload(pickDay(draft, button.dataset.date!));
    },
  };
}

export async function openAbsence({ userId, from = null }: { userId: number; from?: string | null }) {
  const writable = people().filter((person) => canWrite(person.id));
  const chosen = writable.find((person) => Number(person.id) === Number(userId)) ?? writable[0];
  if (!chosen) return;
  const draft: AbsenceDraft = { userId: Number(chosen.id), typeId: absenceTypes()[0]?.id ?? null, month: (from ?? todayKey()).slice(0, 7), from, to: null, entries: [] };
  try { await loadEntries(draft); } catch (error) { showToast(scheduleErrorMessage(error), 'danger'); return; }
  showPanel(absencePanel(draft));
}
