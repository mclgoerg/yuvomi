/**
 * The lessons of one plan on one day are one entry of the calendar ("Schule · Mia 08:00 - 13:20"): every view, the
 * month marks and the legend read the entries as they come out of here. Its detail lists the lessons.
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { dateText, shiftTimeText } from '/utils/date-format.ts';
import { CATEGORY_COLORS, changeWords, isLessonPlan, planBlockName } from '/utils/schedule-plan.ts';
import type { ScheduleEntry } from '/utils/schedule-types.ts';
import type { CalendarScheduleEntry } from './state.ts';

/** From the first to the last of the lessons that take place; none of them: no times. */
function span(lessons: CalendarScheduleEntry[]) {
  const times = lessons.map((entry) => entry.shift_type!).filter((type) => type.start_time && type.end_time);
  return {
    start_time: times.map((type) => type.start_time!).sort()[0] ?? null,
    end_time: times.map((type) => type.end_time!).sort().at(-1) ?? null,
  };
}

function lessonDay(lessons: CalendarScheduleEntry[]): CalendarScheduleEntry {
  lessons.sort((a, b) => String(a.shift_type!.start_time ?? '').localeCompare(String(b.shift_type!.start_time ?? '')));
  const active = lessons.filter((entry) => !entry.cancelled);
  const lead = active[0] ?? lessons[0];
  return {
    ...lead,
    lessons,
    cancelled: !active.length,
    lesson: undefined,
    note: null,
    field_values: {},
    shift_type: {
      ...lead.shift_type!,
      name: planBlockName(lead as unknown as ScheduleEntry),
      short_code: null,
      fields: [],
      color: CATEGORY_COLORS[lead.plan?.category ?? 'other'] ?? lead.shift_type!.color,
      ...span(active),
    },
  };
}

/**
 * A day of school (or of a timetable) becomes one entry where its first lesson stood. Everything else stays as it
 * came, several appointments of a club included; what is cancelled outside a school day is not drawn.
 */
export function mergeLessonDays(entries: CalendarScheduleEntry[]): CalendarScheduleEntry[] {
  const days = new Map<string, CalendarScheduleEntry[]>();
  const merged: (CalendarScheduleEntry | CalendarScheduleEntry[])[] = [];
  for (const entry of entries) {
    if (entry.source !== 'plan' || !entry.shift_type || !isLessonPlan(entry.plan)) {
      if (!entry.cancelled) merged.push(entry);
      continue;
    }
    const key = `${entry.date_key}:${entry.user_id}:${entry.plan_id}`;
    const day = days.get(key);
    if (day) { day.push(entry); continue; }
    days.set(key, [entry]);
    merged.push(days.get(key)!);
  }
  return merged.map((item) => (Array.isArray(item) ? lessonDay(item) : item));
}

/** "08:00 - 13:20", or that nothing of the day takes place. */
export const lessonDayTime = (entry: CalendarScheduleEntry, { suffix = true }: { suffix?: boolean } = {}) =>
  (entry.cancelled ? t('schedule.lesson.allCancelled') : shiftTimeText(entry.shift_type!, { suffix }));

function lessonRowHtml(entry: CalendarScheduleEntry) {
  const words = changeWords(entry as unknown as ScheduleEntry);
  // A substitute is named: the subject stands as the lesson's name, the teacher beside the word.
  const note = entry.cancelled ? words : [...words, ...(words.length && entry.lesson?.teacher ? [entry.lesson.teacher] : [])];
  return `<li class="lesson-day__row${entry.cancelled ? ' is-cancelled' : ''}">`
    + `<span class="lesson-day__time">${esc(shiftTimeText(entry.shift_type!, { suffix: false }))}</span>`
    + `<span class="lesson-day__name">${esc(entry.shift_type!.name)}</span>`
    + `<span class="lesson-day__room">${esc(entry.lesson?.room ?? '')}</span>`
    + (note.length ? `<span class="lesson-day__note">${esc(note.join(' \u00b7 '))}</span>` : '')
    + '</li>';
}

export function lessonDayDetailHtml(entry: CalendarScheduleEntry, owner: string): string {
  const type = entry.shift_type!;
  return '<div class="schedule-entry-detail">'
    + `<div class="schedule-entry-detail__head"><span class="agenda-holiday__dot" style="--holi-color:${esc(type.color)}"></span><span class="u-card-title u-compact">${esc(type.name)}</span><small>${esc(lessonDayTime(entry))}</small></div>`
    + `<p class="lesson-day__who">${esc([owner, dateText(entry.date_key, { weekday: true }), entry.plan?.name].filter(Boolean).join(' \u00b7 '))}</p>`
    + `<ul class="lesson-day">${entry.lessons!.map(lessonRowHtml).join('')}</ul>`
    + `<button type="button" class="btn btn--secondary lesson-day__open" data-action="open-schedule-day">${esc(t('schedule.openInSchedule'))}</button>`
    + '</div>';
}

/** The address of one day of the schedule: shown for this visit, the remembered view stays. */
export const scheduleDayPath = (dateKey: string) => `/schedule/day?date=${dateKey}&visit=1`;
