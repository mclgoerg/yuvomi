// A new plan on days that are already filled in shows nowhere: entries of single days win over plans. Says so,
// and offers to empty those days for a chosen range, with a question first and undo afterwards.
import { api } from '/api.js';
import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { dateText } from '/utils/date-format.ts';
import { addLocalDays, todayKey } from '/shared/date.ts';
import { showToast } from '/utils/toast-show.ts';
import { renderSchedulePage, requestReload, scheduleErrorMessage, userName } from './shared.ts';
import { offerDaysUndo, writeOverrides } from './day-sheet.ts';
import { showPanel, type PanelControl } from './panel.ts';
import type { Plan } from './plan-model.ts';

/** How far ahead a plan has to show up somewhere. */
const LOOK_AHEAD = 27;
/** The range offered at first: eight weeks. */
const OFFERED = 55;

interface Row { user_id: number; date_key: string; keep_lessons?: boolean }

/** The single-day entries of a person that stand in front of plans. */
async function filledDays(userId: number, from: string, to: string) {
  const result = await api.get(`/schedule/overrides?user_id=${userId}&from=${from}&to=${to}`);
  return ((result.data ?? []) as Row[]).filter((row) => Number(row.user_id) === userId && !row.keep_lessons && row.date_key >= from && row.date_key <= to);
}

const startOf = (plan: Plan, today: string) => (plan.valid_from && plan.valid_from > today ? plan.valid_from : today);
const endOf = (plan: Plan, from: string, days: number) => {
  const far = addLocalDays(from, days);
  return plan.valid_until && plan.valid_until < far ? plan.valid_until : far;
};

export async function offerToClear(plan: Plan) {
  const userId = Number(plan.user_id);
  const today = todayKey();
  const from = startOf(plan, today);
  const to = endOf(plan, from, LOOK_AHEAD);
  if (!plan.active || from > to) return;
  const entries = (await api.get(`/schedule/entries?from=${from}&to=${to}&user_id=${userId}`)).data?.entries ?? [];
  if (entries.some((entry: { plan_id?: number }) => Number(entry.plan_id) === Number(plan.id))) return;
  if (!(await filledDays(userId, from, to)).length) return;
  openClear(plan, from, endOf(plan, from, OFFERED));
}

function openClear(plan: Plan, first: string, last: string) {
  const range = { from: first, to: last };
  let error = '';
  let busy = false;
  const read = (host: HTMLElement) => {
    range.from = (host.querySelector('[name="clear-from"]') as HTMLInputElement | null)?.value || range.from;
    range.to = (host.querySelector('[name="clear-to"]') as HTMLInputElement | null)?.value || range.to;
  };
  const date = (name: string, label: string, value: string) =>
    `<label class="sp-field"><span class="form-label">${esc(label)}</span><yuvomi-datepicker name="${name}" type="date" label="${esc(label)}" value="${esc(value)}"></yuvomi-datepicker></label>`;
  const run = async (control: PanelControl) => {
    const userId = Number(plan.user_id);
    const rows = range.from <= range.to ? await filledDays(userId, range.from, range.to) : [];
    if (!rows.length) { error = t('schedule.plans.clearNothing'); control.refresh(); return; }
    const sure = await control.confirm(t('schedule.plans.clearTitle', { count: rows.length }), { danger: true, confirmLabel: t('schedule.plans.clearDays'), detail: t('schedule.plans.clearDetail') });
    if (!sure) return;
    const dates = rows.map((row) => row.date_key);
    await writeOverrides({ userId, clear: dates });
    control.close();
    const refresh = async () => { await requestReload(); renderSchedulePage(); };
    offerDaysUndo(t('schedule.plans.cleared', { count: dates.length }), [{ userId, previous: rows }] as Parameters<typeof offerDaysUndo>[1], refresh);
    await refresh();
  };
  showPanel({
    title: t('schedule.plans.hiddenTitle'),
    body: () => `<div class="sp-sheet"><p>${esc(t('schedule.plans.hiddenText', { name: userName(plan.user_id), plan: plan.name, date: dateText(first) }))}</p>`
      + `<div class="sp-two">${date('clear-from', t('schedule.rangeFrom'), range.from)}${date('clear-to', t('schedule.rangeTo'), range.to)}</div>`
      + (error ? `<p class="sp-warning" role="alert">${esc(error)}</p>` : '')
      + `<button type="button" class="btn btn--primary" data-panel="clear">${esc(t('schedule.plans.clearDays'))}</button></div>`,
    onChange: (_event, control) => read(control.host),
    onClick: async (button, control) => {
      if (button.dataset.panel !== 'clear' || busy) return;
      busy = true;
      read(control.host);
      error = '';
      try { await run(control); } catch (failure) { showToast(scheduleErrorMessage(failure), 'danger'); } finally { busy = false; }
    },
  });
}
