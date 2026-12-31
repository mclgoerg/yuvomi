// Woche: on a phone the days run down and the people across, on a wide page the people run down and the days across.
// A cell carries the word and the time; a tap opens the day of this person.
import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { dateRangeText, dateText, dayNumberText } from '/utils/date-format.ts';
import { addLocalDays, todayKey, parseLocalDateKey, isWeekendKey } from '/shared/date.ts';
import { rowMeta } from '/utils/schedule-today.ts';
import { isCancelled } from '/utils/schedule-plan.ts';
import { formatHours, tally, weekdayShortByIndex } from './shared.ts';
import { personDay, type PersonDay } from './model.ts';
import { colorStyle, dayText, daySummary, disc, entryWord, holidayChips, personName, shortWord, timeText, untilShort, wordHtml, breakable } from './parts.ts';
import { ui, shownIds, weekDaysOf } from './view-state.ts';

export function weekCellHtml(day: PersonDay, { wide = false, tabbable = false, row = 0, col = 0 }: { wide?: boolean; tabbable?: boolean; row?: number; col?: number } = {}) {
  const info = daySummary(day);
  const lines: string[] = [];
  // Changes of the day in words; a day with everything cancelled already says so as its time.
  const { cancelled, changed } = info.changes;
  if (cancelled && !info.cancelled) lines.push(`<span class="sv-cell__change">${esc(t('schedule.plans.cancelledCount', { count: cancelled }))}</span>`);
  if (changed) lines.push(`<span class="sv-cell__change">${esc(t('schedule.lesson.changedCount', { count: changed }))}</span>`);
  for (const entry of info.more) lines.push(`<span class="sv-cell__more${isCancelled(entry) ? ' is-cancelled' : ''}">+ ${wordHtml(breakable(entryWord(entry)), shortWord(entry))}${wide ? ` ${esc(timeText(entry))}` : ''}</span>`);
  // After a night, a free day says until when; on a day with an own entry the wide cell has the room.
  if (!info.first || wide) for (const entry of info.cont) lines.push(`<span class="sv-cell__cont">${wide ? `${esc(entry.shift_type!.name)} ` : ''}${esc(untilShort(entry))}</span>`);
  const label = `${personName(day.userId)}, ${dateText(day.dateKey, { weekday: true })}: ${dayText(day)}`;
  // The lessons of a block by their subjects, a cancelled one struck through.
  const meta = !wide || !info.first ? '' : info.lines
    ? info.lines.map((entry) => (isCancelled(entry) ? `<s>${esc(entryWord(entry, true))}</s>` : esc(entryWord(entry, true)))).join(', ')
    : esc([rowMeta(info.first, false), info.first.note].filter(Boolean).join(' \u00b7 '));
  const body = info.first
    ? wordHtml(breakable(info.word), info.short, 'sv-cell__word')
      + (info.time ? `<span class="sv-cell__time">${esc(info.time)}</span>` : '')
      + (meta ? `<span class="sv-cell__meta">${meta}</span>` : '')
    : `<span class="sv-cell__free">${esc(t('schedule.views.free'))}</span>`;
  const classes = info.first ? `sv-cell sv-shift${info.plan ? ' sv-shift--plan' : ''}${info.cancelled ? ' is-cancelled' : ''}` : 'sv-cell sv-cell--free';
  return `<button type="button" class="${classes}"${info.first ? colorStyle(info.type) : ''} data-action="sv-open" data-user="${day.userId}" data-date="${day.dateKey}" data-row="${row}" data-col="${col}" tabindex="${tabbable ? '0' : '-1'}" aria-label="${esc(label)}">${body}${lines.join('')}</button>`;
}

function dayHead(dateKey: string, tag: 'th', scope: 'row' | 'col', chips = true) {
  const date = parseLocalDateKey(dateKey);
  const today = dateKey === todayKey();
  return `<${tag} scope="${scope}" class="sv-daycell${isWeekendKey(dateKey) ? ' is-weekend' : ''}${today ? ' is-today' : ''}${dateKey === ui.date ? ' is-selected' : ''}">`
    + `<button type="button" class="sv-dayhead" data-action="sv-day-head" data-date="${dateKey}" aria-label="${esc(dateText(dateKey, { weekday: true }))}">`
    + `<span class="sv-dayhead__name">${esc(weekdayShortByIndex(date.getDay()))}</span><span class="sv-dayhead__num">${esc(dayNumberText(date.getDate()))}</span></button>`
    + `${chips ? holidayChips(dateKey, ui.holidays) : ''}</${tag}>`;
}

/** The planned hours of the shown week, extra shifts included; nothing without a timed shift. */
function weekHours(userId: number) {
  const days = weekDaysOf(ui.date);
  const entries = days.flatMap((dateKey) => personDay(ui.index, dateKey, userId).rows.filter((item) => !item.cont).map((item) => item.entry));
  const { minutes } = tally(entries);
  if (!minutes) return '';
  const hours = formatHours(minutes);
  const label = t('schedule.views.weekHours', { range: dateRangeText(days[0], days[days.length - 1]), hours });
  return `<span class="sv-person__hours" title="${esc(label)}"><span aria-hidden="true">${esc(hours)}</span><span class="sr-only">${esc(label)}</span></span>`;
}

const personHead = (id: number, scope: 'row' | 'col') =>
  `<th scope="${scope}" class="sv-person"><span class="sv-person__in">${disc(id, 24)}<span class="sv-person__text"><span class="sv-person__name">${esc(personName(id))}</span>${weekHours(id)}</span></span></th>`;

export function renderWeek(wide: boolean) {
  const days = weekDaysOf(ui.date);
  const ids = shownIds('week');
  const rows = wide ? ids : days;
  const cols = wide ? days : ids;
  // One cell is in the tab order, the arrow keys move between the others: today's first cell, else the first.
  const start = days.includes(todayKey()) ? days.indexOf(todayKey()) : 0;
  const head = cols.map((col) => (typeof col === 'string' ? dayHead(col, 'th', 'col') : personHead(col, 'col'))).join('');
  // A phone's day column is too narrow for a holiday's name: it gets a row of its own above the day.
  // It stands once above the first of its days, not above each, so the days stay on the screen.
  const holidayRow = (dateKey: string) => {
    const before = weekDaysOf(ui.date).includes(addLocalDays(dateKey, -1)) ? addLocalDays(dateKey, -1) : '';
    const chips = holidayChips(dateKey, ui.holidays.filter((holiday: any) => !(before && holiday.start_date <= before && holiday.end_date >= before)));
    return chips ? `<tr class="sv-week__holiday"><td colspan="${cols.length + 1}">${chips}</td></tr>` : '';
  };
  const body = rows.map((row, r) => {
    const cells = cols.map((col, c) => {
      const dateKey = typeof row === 'string' ? row : String(col);
      const userId = typeof row === 'string' ? Number(col) : row;
      const tabbable = wide ? r === 0 && c === start : r === start && c === 0;
      return `<td${isWeekendKey(dateKey) ? ' class="is-weekend"' : ''}>${weekCellHtml(personDay(ui.index, dateKey, userId), { wide, tabbable, row: r, col: c })}</td>`;
    }).join('');
    if (typeof row !== 'string') return `<tr>${personHead(row, 'row')}${cells}</tr>`;
    return `${holidayRow(row)}<tr>${dayHead(row, 'th', 'row', false)}${cells}</tr>`;
  }).join('');
  return `<div class="sv-weekwrap" tabindex="-1"><table class="sv-week sv-week--${wide ? 'people' : 'days'}" style="--sv-cols:${cols.length}" data-grid>`
    + `<caption class="sr-only">${esc(t('schedule.views.week'))}</caption>`
    + `<thead><tr><td class="sv-week__corner"></td>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}
