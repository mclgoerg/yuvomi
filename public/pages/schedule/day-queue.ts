// Every change of one person's day goes through one queue per person and day. A change is a list of small intents
// (set the shift, set this field, set the note). When its turn comes, the intents are applied on top of the day as
// the server holds it then, and written in one call (PUT /schedule/days/:dateKey), which also answers how to undo
// it. Intents that change nothing write nothing.
//
// A further kind of change (a single entry: cancelled, substitute, other room or time) is one more member of
// DayIntent and one more branch in planDay(); the body of the endpoint already carries `extras`.
import { api } from '/api.js';
import type { ScheduleEntry } from './types.ts';
import { attachedFieldValues, state } from './shared.ts';

export type DayIntent =
  /** null = a day off. */
  | { kind: 'shift'; typeId: number | null }
  /** A field value of the shift type the person saw (`typeId`); '' empties it. */
  | { kind: 'field'; fieldId: string; value: string; typeId: number | null; typed?: boolean }
  | { kind: 'note'; text: string }
  /** Remove the day's own entry. */
  | { kind: 'revert' }
  /** Write what an earlier call answered as `previous` (undo). Stands alone in its list. */
  | { kind: 'restore'; body: DayBody };

interface MainBody {
  shift_type_id: number | null;
  note?: string | null;
  field_values?: Record<string, string>;
  start_time?: string | null;
  end_time?: string | null;
  keep_lessons?: boolean;
}

interface DayBody { main?: MainBody | null; extras?: unknown }

/** The day as the server holds it: its own entry, and what applies (without further shifts). */
interface FreshDay { row: any; entries: ScheduleEntry[] }

interface DayPlan {
  /** null = nothing differs. */
  body: DayBody | null;
  changed: { shift: boolean; note: boolean; fields: { id: string; value: string }[] };
  /** Values that have no place any more: the shift type has no such field. `tapped` = asked for in this change. */
  dropped: { id: string; value: string; tapped: boolean }[];
}

export interface DayResult extends DayPlan {
  /** All entries of the day after the change. */
  entries: ScheduleEntry[];
  /** The body that undoes the write; null when nothing was written. */
  previous: DayBody | null;
}

const cleared = (): DayPlan => ({ body: null, changed: { shift: false, note: false, fields: [] }, dropped: [] });

const filled = (values: Record<string, string>) => Object.fromEntries(Object.entries(values).filter(([, value]) => value !== ''));

const differing = (a: Record<string, string>, b: Record<string, string>) =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((id) => (a[id] ?? '') !== (b[id] ?? ''));

/** Applies the intents to the fresh day. Pure apart from the shift types' fields. */
function planDay({ row, entries }: FreshDay, intents: DayIntent[]): DayPlan {
  const plan = cleared();
  const [head] = intents;
  if (head?.kind === 'restore') {
    const main = head.body.main;
    plan.body = main ? { ...head.body, main: { ...main, field_values: attachedFieldValues(main.shift_type_id, main.field_values) } } : head.body;
    return plan;
  }
  if (head?.kind === 'revert') {
    if (row) plan.body = { main: null };
    return plan;
  }
  const primary = entries.filter((entry) => entry.source !== 'extra');
  const only = !row && primary.length === 1 ? primary[0] : null;
  // Several entries and no own entry of the day: there is no one note or value to keep.
  const several = !row && primary.length > 1;
  const source: any = row ?? only;
  const base = {
    typeId: (row ? row.shift_type_id : only?.shift_type?.id) ?? null,
    note: String(source?.note ?? ''),
    values: filled(source?.field_values ?? {}),
  };
  if (base.typeId != null) base.typeId = Number(base.typeId);
  let typeId: number | null = base.typeId;
  let note = base.note;
  const values: Record<string, string> = { ...base.values };
  const tapped = new Set<string>();
  let shifted = false;
  for (const intent of intents) {
    if (intent.kind === 'shift') {
      typeId = intent.typeId;
      shifted = true;
    } else if (intent.kind === 'field') {
      // Meant for another shift than the day has now (the tap before it failed, or another device changed it).
      const fits = typeId === intent.typeId && Object.keys(attachedFieldValues(typeId, { [intent.fieldId]: intent.value || '-' })).length > 0;
      if (!fits) { plan.dropped.push({ id: intent.fieldId, value: intent.value, tapped: true }); continue; }
      tapped.add(intent.fieldId);
      values[intent.fieldId] = intent.value;
    } else if (intent.kind === 'note') {
      if (several && !shifted) throw new Error('several_entries');
      note = intent.text.trim();
    }
  }
  const wanted = filled(values);
  const kept = attachedFieldValues(typeId, wanted);
  for (const [id, value] of Object.entries(wanted)) if (!(id in kept)) plan.dropped.push({ id, value, tapped: tapped.has(id) });
  const exists = Boolean(row || only);
  const fields = differing(kept, base.values).map((id) => ({ id, value: kept[id] ?? '' }));
  plan.changed = {
    shift: shifted && (!exists || typeId !== base.typeId),
    note: note !== base.note,
    fields: fields.filter((field) => tapped.has(field.id)),
  };
  const writes = several ? shifted : plan.changed.shift || plan.changed.note || fields.length > 0;
  if (!writes) return plan;
  // Own times and kept lessons stay while the shift type does.
  const own = row && typeId === base.typeId
    ? { start_time: row.start_time ?? null, end_time: row.end_time ?? null, keep_lessons: Boolean(row.keep_lessons) } : {};
  plan.body = { main: { shift_type_id: typeId, note: note || null, field_values: kept, ...own } };
  return plan;
}

const mine = (userId: number, dates: Set<string>) => (row: any) => Number(row.user_id) === Number(userId) && dates.has(row.date_key);

/**
 * Reads these days' overrides anew into the page state and returns them. Another device may have written since
 * the page loaded: undo must restore what the day holds NOW, and a warning must count the values that exist now.
 */
export async function freshOverrides(userId: number, dates: string[]) {
  if (!dates.length) return [];
  const sorted = [...dates].sort();
  const result = await api.get(`/schedule/overrides?user_id=${Number(userId)}&from=${sorted[0]}&to=${sorted[sorted.length - 1]}`);
  const wanted = mine(userId, new Set(dates));
  const rows = ((result.data ?? []) as typeof state.overrides).filter(wanted).sort((a, b) => a.date_key.localeCompare(b.date_key));
  state.overrides = [...state.overrides.filter((row) => !wanted(row)), ...rows];
  return rows;
}

async function writeDay(userId: number, dateKey: string, intents: DayIntent[]): Promise<DayResult> {
  const restore = intents[0]?.kind === 'restore';
  const [rows, read] = restore ? [[], null] : await Promise.all([
    freshOverrides(userId, [dateKey]),
    api.get(`/schedule/entries?from=${dateKey}&to=${dateKey}&user_id=${Number(userId)}`),
  ]);
  const entries: ScheduleEntry[] = ((read?.data?.entries ?? []) as ScheduleEntry[]).filter((entry) => entry.date_key === dateKey);
  const plan = planDay({ row: rows[0] ?? null, entries }, intents);
  if (!plan.body) return { ...plan, entries, previous: null };
  const result = await api.put('/schedule/days/' + dateKey, { user_id: Number(userId), ...plan.body });
  const { main } = plan.body;
  if (main !== undefined) {
    const same = mine(userId, new Set([dateKey]));
    state.overrides = [...state.overrides.filter((row) => !same(row)),
      ...(main ? [{ ...main, user_id: Number(userId), date_key: dateKey, updated_at: new Date().toISOString() } as any] : [])];
  }
  const { user_id: _owner, ...previous } = result.data.previous;
  return { ...plan, entries: result.data.entries, previous };
}

const tails = new Map<string, Promise<unknown>>();
const waiting = new Map<string, DayIntent[][]>();
const keyOf = (userId: number, dateKey: string) => `${Number(userId)}:${dateKey}`;

/** What is queued or being written for this day, in order. The day is drawn with these already applied. */
export const pendingIntents = (userId: number, dateKey: string) => (waiting.get(keyOf(userId, dateKey)) ?? []).flat();

/** Resolves once everything queued for this day so far is through, failed or not. */
export const daySettled = (userId: number, dateKey: string) => tails.get(keyOf(userId, dateKey)) ?? Promise.resolve();

/** Appends one change to the day's queue. */
export function enqueueDay(userId: number, dateKey: string, intents: DayIntent[]): Promise<DayResult> {
  const key = keyOf(userId, dateKey);
  waiting.set(key, [...(waiting.get(key) ?? []), intents]);
  const done = () => {
    const left = (waiting.get(key) ?? []).filter((list) => list !== intents);
    if (left.length) waiting.set(key, left);
    else waiting.delete(key);
  };
  const run = daySettled(userId, dateKey).then(() => writeDay(userId, dateKey, intents)).finally(done);
  tails.set(key, run.catch(() => {}));
  return run;
}
