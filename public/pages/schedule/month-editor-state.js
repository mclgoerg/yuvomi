// Der Zustand des Monats-Editors, ohne DOM: was gespeichert ist (Grundlage), was
// ungespeichert dazukam (je Person Tag -> Wert), die Strich-Chronik fuer
// "Rueckgaengig" und der Aufbau der Speicheranfragen. month-editor.js zeichnet
// nur, was hier steht - alles, was falsch sein koennte, laesst sich hier testen.
//
// Ein Wert ist 'type:<id>' (Schichtart), FREE (freier Tag, Override ohne
// Schichtart) oder CLEAR (Override loeschen, zurueck zum Rhythmus).
import { addLocalDays, startOfLocalWeekKey } from '/utils/date.js';

export const FREE = 'free';
export const CLEAR = 'clear';
/** Obergrenze der Tage je Anfrage, wie PUT /schedule/overrides/bulk sie setzt. */
export const MAX_BULK_DAYS = 366;

export const typeValue = (id) => `type:${id}`;
export const typeIdOf = (value) => (typeof value === 'string' && value.startsWith('type:') ? Number(value.slice(5)) : null);

export const monthOf = (dateKey) => dateKey.slice(0, 7);
export const monthStart = (month) => `${month}-01`;

export function monthEnd(month) {
  const [year, number] = month.split('-').map(Number);
  return `${month}-${String(new Date(year, number, 0).getDate()).padStart(2, '0')}`;
}

export function shiftMonth(month, delta) {
  const [year, number] = month.split('-').map(Number);
  const date = new Date(year, number - 1 + delta, 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

/** Alle Tage des Rasters: volle Wochen um den Monat, ab `weekStartsOn` (getDay-Index). */
export function gridDays(month, weekStartsOn = 1) {
  const first = startOfLocalWeekKey(monthStart(month), weekStartsOn);
  const lastWeek = startOfLocalWeekKey(monthEnd(month), weekStartsOn);
  const days = [];
  for (let day = first; day <= addLocalDays(lastWeek, 6); day = addLocalDays(day, 1)) days.push(day);
  return days;
}

export function daysOfMonth(month) {
  const days = [];
  for (let day = monthStart(month); day <= monthEnd(month); day = addLocalDays(day, 1)) days.push(day);
  return days;
}

/** Der Tag nach `dateKey`, solange er im Monat liegt - sonst null. */
export function nextDayInMonth(dateKey, month) {
  const next = addLocalDays(dateKey, 1);
  return monthOf(next) === month ? next : null;
}

export const blankBase = () => ({ value: null, source: null, extras: 0 });

/**
 * Was gespeichert ist: je Tag { value, source: 'override'|'pattern'|null, extras }.
 * Ein Stundenplan-Tag kann mehrere Zeilen tragen - die erste steht fuer den Tag.
 * Zusatzschichten zaehlen nur mit (ein Override ersetzt sie nicht).
 */
export function buildBaseline(entries, days) {
  const map = new Map(days.map((day) => [day, blankBase()]));
  for (const entry of entries ?? []) {
    const cell = map.get(entry.date_key);
    if (!cell) continue;
    if (entry.source === 'extra') { cell.extras += 1; continue; }
    if (cell.source) continue;
    cell.source = entry.source;
    cell.value = entry.shift_type_id == null ? FREE : typeValue(entry.shift_type_id);
  }
  return map;
}

export function createEditorState() {
  return { baseline: new Map(), pending: new Map(), history: [], stroke: null };
}

export function setBaseline(st, userId, days) {
  const known = st.baseline.get(Number(userId)) ?? new Map();
  for (const [day, base] of days) known.set(day, base);
  st.baseline.set(Number(userId), known);
}

export const baseOf = (st, userId, dateKey) => st.baseline.get(Number(userId))?.get(dateKey) ?? blankBase();

function pendingMap(st, userId) {
  const key = Number(userId);
  if (!st.pending.has(key)) st.pending.set(key, new Map());
  return st.pending.get(key);
}

/** Was die Zelle zeigt: der gespeicherte Wert, mit einer ungespeicherten Aenderung darueber. */
export function viewOf(st, userId, dateKey) {
  const base = baseOf(st, userId, dateKey);
  const value = st.pending.get(Number(userId))?.get(dateKey);
  if (value === undefined) return { value: base.value, source: base.source, extras: base.extras, pending: false };
  if (value === CLEAR) return { value: null, source: 'cleared', extras: base.extras, pending: true };
  return { value, source: 'override', extras: base.extras, pending: true };
}

export function beginStroke(st) { st.stroke = []; }

/** Schliesst den Strich ab; nur ein Strich, der etwas aenderte, wird rueckgaengig machbar. */
export function endStroke(st) {
  const changed = Boolean(st.stroke?.length);
  if (changed) st.history.push(st.stroke);
  st.stroke = null;
  return changed;
}

/**
 * Setzt einen Wert fuer einen Tag. Kein Eintrag entsteht, wenn der Wert schon
 * dem entspricht, was gespeichert oder im Rhythmus geplant ist, und CLEAR ohne
 * gespeicherten Override nichts zu leeren hat. Liefert, ob sich etwas aenderte.
 */
export function applyValue(st, userId, dateKey, value) {
  const base = baseOf(st, userId, dateKey);
  const map = pendingMap(st, userId);
  const before = map.get(dateKey);
  let next = value;
  if (value === CLEAR) { if (base.source !== 'override') next = undefined; }
  else if (base.value === value) next = undefined;
  if (next === before) return false;
  if (st.stroke) st.stroke.push([Number(userId), dateKey, before]);
  if (next === undefined) map.delete(dateKey); else map.set(dateKey, next);
  return true;
}

/** Nimmt den letzten Strich zurueck. Liefert die beruehrten { userId, dateKey } oder null. */
export function undoStroke(st) {
  const stroke = st.history.pop();
  if (!stroke) return null;
  const touched = [];
  for (const [userId, dateKey, before] of [...stroke].reverse()) {
    const map = pendingMap(st, userId);
    if (before === undefined) map.delete(dateKey); else map.set(dateKey, before);
    touched.push({ userId, dateKey });
  }
  return touched;
}

export function pendingCount(st) {
  let count = 0;
  for (const map of st.pending.values()) count += map.size;
  return count;
}

/** [{ userId, count }] fuer jede Person mit ungespeicherten Tagen. */
export function pendingByUser(st) {
  return [...st.pending].filter(([, map]) => map.size).map(([userId, map]) => ({ userId, count: map.size }));
}

/** Eine stabile Zeichenkette des Ungespeicherten - das Feld, an dem der Dirty-Wachter des Modals haengt. */
export function pendingSignature(st) {
  return JSON.stringify([...st.pending].filter(([, map]) => map.size).map(([userId, map]) => [userId, [...map]]));
}

/** Je Wert die Zahl der Tage im Monat (so, wie die Zellen sie jetzt zeigen). */
export function valueCounts(st, userId, month) {
  const counts = new Map();
  for (const day of daysOfMonth(month)) {
    const { value } = viewOf(st, userId, day);
    if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return counts;
}

/** Die Tage des Monats als Eintraege fuer tally() (shared.js): freie Tage mit shift_type null. */
export function monthEntries(st, userId, month, typeById) {
  const entries = [];
  for (const day of daysOfMonth(month)) {
    const { value } = viewOf(st, userId, day);
    if (!value) continue;
    entries.push({ date_key: day, shift_type: value === FREE ? null : (typeById.get(typeIdOf(value)) ?? null) });
  }
  return entries;
}

/**
 * Die Anfragen von PUT /schedule/overrides/bulk: EINE je Person (mehr nur, wenn
 * eine Person mehr als MAX_BULK_DAYS Tage hat). `days` setzt (FREE -> null),
 * `clear` loescht - ein freier Tag ist ein Override, "Leeren" nicht.
 */
export function buildPayloads(st) {
  const payloads = [];
  for (const [userId, map] of st.pending) {
    const entries = [...map].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    for (let index = 0; index < entries.length; index += MAX_BULK_DAYS) {
      const days = [];
      const clear = [];
      for (const [dateKey, value] of entries.slice(index, index + MAX_BULK_DAYS)) {
        if (value === CLEAR) clear.push(dateKey);
        else days.push({ date_key: dateKey, shift_type_id: value === FREE ? null : typeIdOf(value) });
      }
      payloads.push({ user_id: userId, days, clear });
    }
  }
  return payloads;
}

/**
 * Speichert alles Ungespeicherte, Person fuer Person. Was eine Person
 * geschrieben bekam, verlaesst den Ungespeichert-Stand sofort - schlaegt eine
 * spaetere Anfrage fehl, bleibt nur ihr Rest stehen und ein erneutes Speichern
 * schickt nichts doppelt. Der Fehler traegt `savedUserIds` und `savedCount`.
 * @returns {Promise<number>} die Zahl der geschriebenen und geleerten Tage
 */
export async function savePending(st, write) {
  let total = 0;
  const savedUserIds = [];
  for (const payload of buildPayloads(st)) {
    try {
      const response = await write('/schedule/overrides/bulk', payload);
      total += (response?.data?.written ?? payload.days.length) + (response?.data?.cleared ?? payload.clear.length);
    } catch (error) {
      error.savedUserIds = savedUserIds;
      error.savedCount = total;
      throw error;
    }
    const map = st.pending.get(payload.user_id);
    for (const day of payload.days) map?.delete(day.date_key);
    for (const day of payload.clear) map?.delete(day);
    if (!savedUserIds.includes(payload.user_id)) savedUserIds.push(payload.user_id);
  }
  st.history = [];
  return total;
}

/** Die Taste -> Wert: 1-9 die N-te Schichtart, 0 frei, Rueck/Entf leeren. */
export function valueForKey(key, types) {
  if (/^[1-9]$/.test(key)) {
    const type = types[Number(key) - 1];
    return type ? typeValue(type.id) : null;
  }
  if (key === '0') return FREE;
  if (key === 'Backspace' || key === 'Delete') return CLEAR;
  return null;
}
