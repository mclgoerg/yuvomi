// Plans (behind the menu): everything that repeats, per person, each with its switch; the templates a new plan
// starts from; taking a rotation over as a timetable.
import type { SchedulePattern, ScheduleView, UiEvent, ViewActivation } from './types.ts';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { dateText } from '/utils/date-format.ts';
import { todayKey } from '/shared/date.ts';
import { showToast } from '/utils/toast-show.ts';
import { offerUndo } from '/utils/undo-delete.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { renderSkeletonList } from '/utils/skeleton.ts';
import { loadErrorHTML } from '/utils/empty-state.ts';
import { toggleRowHtml } from '/components/toggle-row.ts';
import { categoryName } from '/utils/schedule-plan.ts';
import { navigate } from '/shell/navigation.ts';
import { scheduleRouteForView } from '/utils/schedule-tabs.ts';
import {
  canWrite, openDialog, readOnly, renderSchedulePage, requestReload,
  root, scheduleErrorMessage, state, userName,
} from './shared.ts';
import { showPanel, type Panel, type PanelControl } from './panel.ts';
import { TEMPLATES, templatePlan, type Plan, type TemplateId } from './plan-model.ts';
import { loadPlanData, planData, plansOf, resetPlanData, setPlanActive, subjectsOf, conflictOf } from './plan-store.ts';
import { openEditor } from './plan-editor.ts';
import { choosePlanPerson, personChipsHtml, planPeople, planPerson, repeatText } from './plan-people.ts';

let failed: unknown = null;

/** "Schule · jede Woche · 26 Stunden · bis 16.07.2027 · Ferien frei" */
function planSummary(plan: Plan, today = todayKey()) {
  const lessons = plan.kind === 'timetable';
  const period = plan.blocks.length ? t('schedule.plans.blockCount', { count: plan.blocks.length })
    : plan.valid_from && plan.valid_from > today ? t('schedule.plans.fromDate', { date: dateText(plan.valid_from) })
      : plan.valid_until ? t('schedule.plans.untilDate', { date: dateText(plan.valid_until) }) : '';
  return [
    categoryName(plan.category),
    repeatText(plan.weeks),
    t(lessons ? 'schedule.plans.lessons' : 'schedule.plans.appointments', { count: plan.items.length }),
    period,
    plan.pause_school_holidays ? t('schedule.plans.holidaysOff') : '',
  ].filter(Boolean).join(' \u00b7 ');
}

const switchHtml = (label: string, checked: boolean, attrs: Record<string, string>, disabled: boolean) =>
  toggleRowHtml({ label, checked, disabled, control: 'switch', labelVisible: false, className: 'sp-card__switch', attrs });

function cardHtml({ name, text, open, attrs, toggle }: { name: string; text: string; open: string; attrs: string; toggle: string }) {
  return `<div class="sp-card"><button type="button" class="sp-card__main" data-action="${open}" ${attrs}>`
    + `<span class="sp-card__name">${esc(name)}</span><span class="sp-card__text">${esc(text)}</span></button>${toggle}</div>`;
}

/** An ended part of a plan that was changed "from a date on": it is history, not a plan of its own to show. */
const isEnded = (plan: Plan, today: string) => Boolean(plan.valid_until && plan.valid_until < today);

const rotationsOf = (userId: number) => state.patterns.filter((pattern) => Number(pattern.user_id) === userId);

const rotationText = (pattern: SchedulePattern) => [
  t('schedule.plans.rotationKind'),
  pattern.cycle_length % 7 === 0 ? repeatText(pattern.cycle_length / 7) : t('schedule.plans.everyNDays', { count: pattern.cycle_length }),
].join(' \u00b7 ');

/** An active rotation used as a timetable: several entries on one day. */
function isTimetableRotation(pattern: SchedulePattern) {
  const days = (pattern.days ?? []).filter((day) => day.shift_type_id != null);
  return Boolean(pattern.is_active) && days.some((day) => days.some((other) => other !== day && other.position === day.position));
}

const convertible = (userId: number) => rotationsOf(userId)
  .filter((pattern) => isTimetableRotation(pattern) && !planData.plans.some((plan) => plan.source_pattern_id === pattern.id));

function plansHtml(today = todayKey()) {
  if (failed) return loadErrorHTML({ title: t('common.errorGeneric'), error: failed, attrs: { 'data-action': 'plan-retry' } });
  if (!planData.loaded) return `<div role="status"><span class="sr-only">${esc(t('common.loading'))}</span>${renderSkeletonList({ rows: 3, lines: 2 })}</div>`;
  const userId = planPerson();
  const writable = canWrite(userId);
  const all = plansOf(userId);
  const current = all.filter((plan) => !isEnded(plan, today));
  const planCards = current.map((plan) => cardHtml({
    name: plan.name, text: planSummary(plan, today), open: 'plan-open', attrs: `data-id="${plan.id}"`,
    toggle: switchHtml(t('schedule.plans.activeSwitch', { name: plan.name }), plan.active, { 'data-plan-active': String(plan.id) }, !writable),
  })).join('');
  const rotations = rotationsOf(userId).map((pattern) => cardHtml({
    name: pattern.name, text: rotationText(pattern), open: 'plan-rotation', attrs: `data-id="${pattern.id}"`,
    toggle: switchHtml(t('schedule.plans.activeSwitch', { name: pattern.name }), Boolean(pattern.is_active), { 'data-rotation-active': String(pattern.id) }, !writable),
  })).join('');
  const convert = writable ? convertible(userId).map((pattern) => `<div class="sp-offer"><p>${esc(t('schedule.plans.convertCard', { name: pattern.name }))}</p>`
    + `<button type="button" class="btn btn--secondary" data-action="plan-convert" data-id="${pattern.id}">${esc(t('schedule.plans.convert'))}</button></div>`).join('') : '';
  const empty = !planCards && !rotations
    ? `<div class="sp-empty"><b>${esc(t('schedule.plans.none'))}</b><p>${esc(t('schedule.plans.noneText', { name: userName(userId) }))}</p></div>` : '';
  const subjectCount = subjectsOf(userId).length;
  const subjects = subjectCount || all.some((plan) => plan.kind === 'timetable')
    ? `<div class="sp-rows"><button type="button" class="sp-row" data-action="plan-subjects"><span>${esc(t('schedule.plans.subjectsRooms'))}</span><span class="sp-row__end">${esc(t('schedule.plans.subjectCount', { count: subjectCount }))}<i data-lucide="chevron-right" class="sv-flip" aria-hidden="true"></i></span></button></div>` : '';
  return `<section class="sp-page">${personChipsHtml('plan-person', userId)}${convert}${empty}${planCards}${rotations}`
    + (writable ? `<button type="button" class="btn btn--primary sp-new" data-action="plan-new"><i data-lucide="plus" aria-hidden="true"></i>${esc(t('schedule.plans.new'))}</button>` : '')
    + subjects + `<p class="sp-note">${esc(t('schedule.plans.many'))}</p></section>`;
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

const TEMPLATE_WORDS: Record<TemplateId, { title: string; text: string; name: string; item?: string }> = {
  school: { title: 'schedule.plans.tpl.school', text: 'schedule.plans.tplText.school', name: 'schedule.plans.tplName.school' },
  university: { title: 'schedule.plans.tpl.university', text: 'schedule.plans.tplText.university', name: 'schedule.plans.tplName.university' },
  vocational: { title: 'schedule.plans.tpl.vocational', text: 'schedule.plans.tplText.vocational', name: 'schedule.plans.tpl.vocational', item: 'schedule.plans.tplItem.vocational' },
  work: { title: 'schedule.plans.tpl.work', text: 'schedule.plans.tplText.work', name: 'schedule.plans.category.work', item: 'schedule.plans.tplItem.office' },
  shifts: { title: 'schedule.plans.tpl.shifts', text: 'schedule.plans.tplText.shifts', name: 'schedule.plans.rotationKind' },
  self_employed: { title: 'schedule.plans.tpl.selfEmployed', text: 'schedule.plans.tplText.selfEmployed', name: 'schedule.plans.tplName.selfEmployed', item: 'schedule.plans.tplItem.office' },
  club: { title: 'schedule.plans.tpl.club', text: 'schedule.plans.tplText.club', name: 'schedule.plans.category.club', item: 'schedule.plans.tplItem.club' },
  empty: { title: 'schedule.plans.tpl.empty', text: 'schedule.plans.tplText.empty', name: 'schedule.plans.tplName.empty' },
};

function templatesHtml(userId: number) {
  const people = planPeople().filter((person) => canWrite(Number(person.id)));
  const chips = people.length > 1 ? `<div class="day-sheet__chips" role="group" aria-label="${esc(t('schedule.owner'))}">${people.map((person) => `<button type="button" class="filter-chip${Number(person.id) === userId ? ' filter-chip--active' : ''}" data-panel="person" data-id="${person.id}" aria-pressed="${Number(person.id) === userId}">${esc(person.display_name)}</button>`).join('')}</div>` : '';
  return `<div class="sp-sheet">${chips}<p class="sp-hint">${esc(t('schedule.plans.chooseTypeFor', { name: userName(userId) }))}</p><div class="sp-templates">`
    + TEMPLATES.map((id) => `<button type="button" class="sp-template" data-panel="template" data-template="${id}"><b>${esc(t(TEMPLATE_WORDS[id].title))}</b><span>${esc(t(TEMPLATE_WORDS[id].text))}</span></button>`).join('')
    + `</div><button type="button" class="sp-row sp-row--plain" data-panel="month"><span>${esc(t('schedule.plans.noPattern'))}</span><span class="sp-row__end">${esc(t('schedule.mine.fillMonth'))}<i data-lucide="chevron-right" class="sv-flip" aria-hidden="true"></i></span></button></div>`;
}

function templatePanel(start: number): Panel {
  let userId = start;
  return {
    title: t('schedule.plans.chooseType'),
    body: () => templatesHtml(userId),
    onClick: async (button, control) => {
      const action = button.dataset.panel;
      if (action === 'person') { userId = Number(button.dataset.id); control.refresh(); return; }
      control.close();
      choosePlanPerson(userId);
      if (action === 'month') { openDialog('fill', { userId }); return; }
      const id = button.dataset.template as TemplateId;
      if (id === 'shifts') { openDialog('create', 'mine', { mode: 'pattern', userId }); return; }
      const words = TEMPLATE_WORDS[id];
      openEditor(templatePlan(id, { userId, name: t(words.name), today: todayKey(), title: words.item ? t(words.item) : '' }), { isNew: true });
    },
  };
}

/** "What kind of plan?" for the person shown, else me. */
export function openTemplates({ userId = null }: { userId?: number | null } = {}) {
  if (readOnly()) return;
  const wanted = userId ?? planPerson();
  const writable = planPeople().map((person) => Number(person.id)).filter((id) => canWrite(id));
  if (!writable.length) return;
  showPanel(templatePanel(writable.includes(wanted) ? wanted : writable[0]));
}

// ---------------------------------------------------------------------------
// A rotation used as a timetable
// ---------------------------------------------------------------------------

interface ConvertPreview {
  plan: Plan & { items: { subject_name?: string | null; title: string | null }[] };
  fields: { id: number; name: string }[];
  mapping: { subject_field_id: number | null; room_field_id: number | null; teacher_field_id: number | null };
  subjects: string[];
  skipped: number;
  revealed_pattern_ids: number[];
  overlapping_pattern_ids: number[];
}

function convertHtml(preview: ConvertPreview, choice: { name: string; category: string }) {
  const select = (key: keyof ConvertPreview['mapping'], label: string) => `<label class="sp-field"><span class="form-label">${esc(label)}</span><select class="form-input" name="${key}">`
    + `<option value="">${esc(t('schedule.plans.noField'))}</option>`
    + preview.fields.map((field) => `<option value="${field.id}"${preview.mapping[key] === field.id ? ' selected' : ''}>${esc(field.name)}</option>`).join('') + '</select></label>';
  const warnings = [
    preview.skipped ? t('schedule.plans.convertSkipped', { count: preview.skipped }) : '',
    preview.revealed_pattern_ids.length ? t('schedule.plans.convertRevealed') : '',
    preview.overlapping_pattern_ids?.length ? t('schedule.plans.convertOverlap') : '',
  ].filter(Boolean);
  return `<div class="sp-sheet"><label class="sp-field"><span class="form-label">${esc(t('schedule.name'))}</span><input class="form-input" name="name" maxlength="100" value="${esc(choice.name)}"></label>`
    + `<label class="sp-field"><span class="form-label">${esc(t('schedule.plans.kindOfPlan'))}</span><select class="form-input" name="category">${['school', 'university', 'vocational'].map((id) => `<option value="${id}"${choice.category === id ? ' selected' : ''}>${esc(categoryName(id))}</option>`).join('')}</select></label>`
    + select('subject_field_id', t('schedule.plans.subjectField')) + select('room_field_id', t('schedule.plans.roomField')) + select('teacher_field_id', t('schedule.plans.teacherField'))
    + `<p class="sp-hint">${esc(t('schedule.plans.convertSummary', { lessons: preview.plan.items.length, subjects: preview.subjects.join(', ') || '\u2013' }))}</p>`
    + warnings.map((warning) => `<p class="sp-warning">${esc(warning)}</p>`).join('')
    + `<p class="sp-hint">${esc(t('schedule.plans.convertOff'))}</p>`
    + `<button type="button" class="btn btn--primary" data-panel="convert">${esc(t('schedule.plans.convert'))}</button></div>`;
}

async function reloadPlans() {
  await requestReload();
  renderSchedulePage();
}

async function convert(pattern: SchedulePattern, body: Record<string, unknown>) {
  const response = await api.post(`/schedule/patterns/${pattern.id}/convert`, body);
  const plan: Plan = response.data.plan;
  const offer = offerUndo({
    message: t('schedule.plans.converted'),
    undo: async () => {
      await api.delete(`/schedule/plans/${plan.id}?revision=${plan.revision}`);
      await api.put(`/schedule/patterns/${pattern.id}`, { is_active: true });
      await reloadPlans();
    },
    onError: (error) => { showToast(scheduleErrorMessage(error), 'danger'); void reloadPlans(); },
  });
  await reloadAfterSave(reloadPlans);
  return offer;
}

async function openConvert(pattern: SchedulePattern) {
  const ask = async (body: Record<string, unknown>): Promise<ConvertPreview> => (await api.post(`/schedule/patterns/${pattern.id}/convert`, { ...body, dry_run: true })).data;
  let preview = await ask({});
  const choice = { name: pattern.name, category: 'school' };
  // Room and teacher are only taken over when named: a field that says so by its name is suggested.
  const guess = (words: RegExp) => preview.fields.find((field) => words.test(field.name) && field.id !== preview.mapping.subject_field_id)?.id ?? null;
  const room = preview.mapping.room_field_id ?? guess(/raum|room|salle|aula|sala/i);
  const teacher = preview.mapping.teacher_field_id ?? guess(/lehr|teach|prof|docent/i);
  if (room || teacher) preview = await ask({ room_field_id: room, teacher_field_id: teacher });
  let busy = false;
  const read = (control: PanelControl) => {
    const field = (name: string) => control.host.querySelector<HTMLInputElement>(`[name="${name}"]`)?.value ?? '';
    choice.name = field('name').trim() || pattern.name;
    choice.category = field('category');
    const id = (name: string) => (field(name) ? Number(field(name)) : null);
    return { subject_field_id: id('subject_field_id'), room_field_id: id('room_field_id'), teacher_field_id: id('teacher_field_id') };
  };
  showPanel({
    title: t('schedule.plans.convertTitle'),
    body: () => convertHtml(preview, choice),
    onChange: async (event: UiEvent, control) => {
      if (event.type !== 'change' || !String(event.target?.name ?? '').endsWith('_field_id')) return;
      try { preview = await ask(read(control)); control.refresh(); } catch (error) { showToast(scheduleErrorMessage(error), 'danger'); }
    },
    onClick: async (button, control) => {
      if (button.dataset.panel !== 'convert' || busy) return;
      busy = true;
      (button as HTMLButtonElement).disabled = true;
      try {
        const mapping = read(control);
        control.close();
        await convert(pattern, { ...mapping, ...choice });
      } catch (error) {
        showToast(scheduleErrorMessage(error), 'danger');
        await reloadPlans().catch(() => {});
      } finally { busy = false; }
    },
  });
}

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

async function fetchPlans() {
  failed = null;
  try { await loadPlanData(); } catch (error) { failed = error; }
}

async function activate({ paint }: ViewActivation) {
  paint();
  await fetchPlans();
  renderSchedulePage();
}

// One switch at a time: the second tap on it waits for the answer to the first.
const switching = new Set<string>();

async function onChange(event: UiEvent) {
  const input = event.target as HTMLInputElement;
  const planId = input?.dataset?.planActive;
  const rotationId = input?.dataset?.rotationActive;
  if (!planId && !rotationId) return;
  const key = planId ? `plan:${planId}` : `rotation:${rotationId}`;
  if (switching.has(key)) return;
  switching.add(key);
  input.disabled = true;
  try {
    if (planId) await setPlanActive(planData.plans.find((plan) => plan.id === Number(planId))!, input.checked);
    else await api.put(`/schedule/patterns/${rotationId}`, { is_active: input.checked });
  } catch (error) {
    showToast(conflictOf(error) ? t('schedule.plans.conflictReloaded') : scheduleErrorMessage(error), 'danger');
  } finally {
    switching.delete(key);
    await reloadPlans().catch((error) => showToast(scheduleErrorMessage(error), 'danger'));
    root?.querySelector<HTMLElement>(planId ? `[data-plan-active="${planId}"]` : `[data-rotation-active="${rotationId}"]`)?.focus({ preventScroll: true });
  }
}

const actions = {
  'plan-person': (button: HTMLElement) => { choosePlanPerson(Number(button.dataset.id)); renderSchedulePage(); },
  'plan-open': (button: HTMLElement) => {
    const plan = planData.plans.find((item) => item.id === Number(button.dataset.id));
    if (plan) openEditor(plan);
  },
  'plan-new': () => openTemplates(),
  'plan-rotation': (button: HTMLElement) => {
    const pattern = state.patterns.find((item) => Number(item.id) === Number(button.dataset.id));
    if (pattern && canWrite(pattern.user_id)) openDialog('pattern-edit', pattern);
  },
  'plan-subjects': async () => { choosePlanPerson(planPerson()); await navigate(scheduleRouteForView('subjects')); },
  'plan-convert': async (button: HTMLElement) => {
    const pattern = state.patterns.find((item) => Number(item.id) === Number(button.dataset.id));
    if (pattern) await openConvert(pattern);
  },
  'plan-retry': async () => { resetPlanData(); renderSchedulePage(); await fetchPlans(); renderSchedulePage(); },
};

export const view: ScheduleView = {
  id: 'plans',
  render: () => plansHtml(),
  activate,
  reload: fetchPlans,
  reset: () => { choosePlanPerson(null); failed = null; resetPlanData(); },
  onChange,
  fabIntent: () => (canWrite(planPerson()) ? 'plans' : null),
  actions,
  readSafeActions: ['plan-person', 'plan-open', 'plan-subjects', 'plan-retry'],
  testApi: { plansHtml, templatesHtml, convertHtml, planSummary, isTimetableRotation },
};
