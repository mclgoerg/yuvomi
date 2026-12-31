// A new plan on days that are already filled in shows nowhere: entries of single days win over plans. Says so,
// and offers to show the plan beside those entries, to empty the days of a chosen range (with a question first), or
// to leave them. Each way and its undo is ONE request (PUT /schedule/overrides/bulk), so leaving the page can never
// leave half of the days written.
import { api } from '/api.js';
import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { dateText } from '/utils/date-format.ts';
import { addLocalDays, todayKey } from '/shared/date.ts';
import { showToast } from '/utils/toast-show.ts';
import { offerUndo } from '/utils/undo-delete.ts';
import { attachedFieldValues, renderSchedulePage, requestReload, scheduleErrorMessage, userName } from './shared.ts';
import { showPanel, type PanelControl } from './panel.ts';
import type { Plan } from './plan-model.ts';

/** How far ahead a plan has to show up somewhere. */
const LOOK_AHEAD = 27;
/** The range offered at first: eight weeks. */
const OFFERED = 55;
/** What one bulk request takes (server: MAX_BULK_OVERRIDE_DAYS). */
const MAX_DAYS = 366;

interface Row {
  user_id: number; date_key: string; keep_lessons?: boolean; shift_type_id: number | null; note?: string | null;
  field_values?: Record<string, string>; start_time?: string | null; end_time?: string | null;
}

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
  const last = endOf(plan, from, OFFERED);
  openClear(plan, from, last, await filledDays(userId, from, last));
}

const bulk = (userId: number, days: Record<string, unknown>[], clear: string[] = []) =>
  api.put('/schedule/overrides/bulk', { user_id: userId, days, clear });

/** A removed row as the body that writes it again, with everything it held. */
const restored = (row: Row) => ({
  date_key: row.date_key,
  shift_type_id: row.shift_type_id ?? null,
  note: row.note ?? null,
  field_values: attachedFieldValues(row.shift_type_id, row.field_values),
  // Own times alone would switch "keep the lessons" on: these rows had it off.
  ...(row.start_time ? { start_time: row.start_time, end_time: row.end_time, keep_lessons: false } : {}),
});

async function written(message: string, undo: () => Promise<unknown>) {
  const refresh = async () => { await requestReload(); renderSchedulePage(); };
  offerUndo({
    message,
    undo: async () => { await undo(); await refresh(); },
    onError: (error) => { showToast(scheduleErrorMessage(error), 'danger'); void refresh(); },
  });
  await refresh();
}

function openClear(plan: Plan, first: string, last: string, initial: Row[]) {
  const userId = Number(plan.user_id);
  const range = { from: first, to: last };
  let rows = initial;
  let error = '';
  let busy = false;
  let asked = 0;
  const read = (host: HTMLElement) => {
    range.from = (host.querySelector('[name="clear-from"]') as HTMLInputElement | null)?.value || range.from;
    range.to = (host.querySelector('[name="clear-to"]') as HTMLInputElement | null)?.value || range.to;
  };
  const load = async () => (range.from <= range.to ? filledDays(userId, range.from, range.to) : []);
  const date = (name: string, label: string, value: string) =>
    `<label class="sp-field"><span class="form-label">${esc(label)}</span><yuvomi-datepicker name="${name}" type="date" label="${esc(label)}" value="${esc(value)}"></yuvomi-datepicker></label>`;
  const action = (name: string, style: string, label: string) => `<button type="button" class="btn ${style}" data-panel="${name}">${esc(label)}</button>`;
  // A plan that only fills empty days gives way to a shift anyway.
  const besides = () => (plan.only_without_others ? [] : rows.filter((row) => row.shift_type_id != null));
  const counts = () => {
    const shifts = rows.filter((row) => row.shift_type_id != null).length;
    const free = rows.length - shifts;
    return [shifts ? t('schedule.plans.clearShifts', { count: shifts }) : '', free ? t('schedule.plans.clearFree', { count: free }) : '']
      .filter(Boolean).join(' ') || t('schedule.plans.clearNothing');
  };

  const clearDays = async (control: PanelControl) => {
    rows = await load();
    if (!rows.length) { control.refresh(); return; }
    if (rows.length > MAX_DAYS) { error = t('schedule.plans.clearTooMany', { max: MAX_DAYS }); control.refresh(); return; }
    const sure = await control.confirm(t('schedule.plans.clearTitle', { count: rows.length }), { danger: true, confirmLabel: t('schedule.plans.clearDays'), detail: t('schedule.plans.clearDetail') });
    if (!sure) return;
    const before = rows;
    await bulk(userId, [], before.map((row) => row.date_key));
    control.close();
    await written(t('schedule.plans.cleared', { count: before.length }), () => bulk(userId, before.map(restored)));
  };
  const showBeside = async (control: PanelControl) => {
    rows = await load();
    const days = besides().slice(0, MAX_DAYS).map((row) => ({ date_key: row.date_key, shift_type_id: row.shift_type_id }));
    if (!days.length) { control.refresh(); return; }
    await bulk(userId, days.map((day) => ({ ...day, keep_lessons: true })));
    control.close();
    await written(t('schedule.plans.besideDone'), () => bulk(userId, days.map((day) => ({ ...day, keep_lessons: false }))));
  };

  showPanel({
    title: t('schedule.plans.hiddenTitle'),
    body: () => `<div class="sp-sheet"><p>${esc(t('schedule.plans.hiddenText', { name: userName(plan.user_id), plan: plan.name, date: dateText(first) }))}</p>`
      + `<div class="sp-two">${date('clear-from', t('schedule.rangeFrom'), range.from)}${date('clear-to', t('schedule.rangeTo'), range.to)}</div>`
      + `<p class="sp-hint" role="status">${esc(counts())}</p>`
      + (error ? `<p class="sp-warning" role="alert">${esc(error)}</p>` : '')
      + (besides().length ? action('beside', 'btn--primary', t('schedule.plans.clearBeside')) : '')
      + action('clear', 'btn--danger-outline', t('schedule.plans.clearDays'))
      + action('keep', 'btn--secondary', t('schedule.plans.clearKeep'))
      + '</div>',
    onChange: async (_event, control) => {
      read(control.host);
      const mine = ++asked;
      try {
        const next = await load();
        if (mine !== asked) return;
        rows = next;
        error = '';
        control.refresh();
      } catch (failure) { showToast(scheduleErrorMessage(failure), 'danger'); }
    },
    onClick: async (button, control) => {
      const chosen = button.dataset.panel;
      if (chosen === 'keep') { control.close(); return; }
      if ((chosen !== 'clear' && chosen !== 'beside') || busy) return;
      busy = true;
      read(control.host);
      error = '';
      try { await (chosen === 'clear' ? clearDays(control) : showBeside(control)); } catch (failure) { showToast(scheduleErrorMessage(failure), 'danger'); } finally { busy = false; }
    },
  });
}
