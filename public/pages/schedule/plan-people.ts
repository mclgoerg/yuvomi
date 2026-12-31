// What the plan pages share: whose plans are shown, the chips to change that, and how often a plan repeats.
import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { currentUserId, members, personDiscHtml, state } from './shared.ts';

// The person whose plans and subjects are shown.
let chosen: number | null = null;

export const planPeople = () => (members.length ? members : state.users).filter((person) => Number.isFinite(Number(person.id)));

export function planPerson() {
  const people = planPeople();
  const found = people.find((person) => Number(person.id) === chosen) ?? people.find((person) => Number(person.id) === Number(currentUserId)) ?? people[0];
  return Number(found?.id ?? currentUserId);
}

export const choosePlanPerson = (id: number | null) => { chosen = id; };

export function personChipsHtml(action: string, selected: number) {
  const people = planPeople();
  if (people.length < 2) return '';
  return `<div class="sp-people" role="group" aria-label="${esc(t('schedule.owner'))}">${people.map((person) => {
    const on = Number(person.id) === selected;
    return `<button type="button" class="filter-chip${on ? ' filter-chip--active' : ''}" data-action="${action}" data-id="${person.id}" aria-pressed="${on}">${personDiscHtml(person, { size: 24 })}${esc(person.display_name)}</button>`;
  }).join('')}</div>`;
}

export const repeatText = (weeks: number) => (weeks === 1 ? t('schedule.plans.everyWeek') : t('schedule.plans.everyNWeeks', { count: weeks }));
