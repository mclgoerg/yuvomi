/**
 * Types of the schedule page: the rows the schedule API answers with and the page state.
 * Rows follow the answers of server/routes/schedule.js and schedule-extras.js (tables in
 * server/migrations/baseline.sql, entries from server/services/schedule.js#scheduleData);
 * the fields the page reads are named, the rest stays open.
 * Part of the schedule page; the entry is schedule/index.ts.
 */

/** A household member as GET /auth/users and GET /schedule/household-members answer. */
export interface SchedulePerson {
  id: number;
  display_name: string;
  avatar_color?: string | null;
  avatar_data?: string | null;
  [key: string]: any;
}

/** A custom field attached to a shift type (GET /schedule/shift-types, `fields`). */
export interface ShiftTypeField {
  id: number;
  name: string;
  position?: number;
  show_in_overlay?: number | boolean;
  [key: string]: any;
}

/** A shift type (GET /schedule/shift-types). */
export interface ShiftType {
  id: number;
  name: string;
  short_code?: string | null;
  start_time?: string | null;
  end_time?: string | null;
  color?: string | null;
  icon?: string | null;
  created_by?: number | null;
  fields?: ShiftTypeField[];
  [key: string]: any;
}

/** A household-wide custom field (GET /schedule/custom-fields). */
export interface CustomField {
  id: number;
  name: string;
  created_by?: number | null;
  [key: string]: any;
}

/** One day of a pattern cycle (GET /schedule/patterns/:id/days). */
export interface PatternDay {
  id?: number;
  position: number;
  shift_type_id: number | null;
  field_values?: Record<string, string>;
  [key: string]: any;
}

/** A rotation pattern (GET /schedule/patterns), with its days as load() joins them. */
export interface SchedulePattern {
  id: number;
  user_id: number;
  name: string;
  anchor_date: string;
  cycle_length: number;
  valid_from?: string | null;
  valid_until?: string | null;
  is_active?: number | boolean;
  days?: PatternDay[];
  [key: string]: any;
}

/** A one-day replacement (GET /schedule/overrides). */
export interface ScheduleOverride {
  id: number;
  user_id: number;
  date_key: string;
  shift_type_id: number | null;
  note?: string | null;
  field_values?: Record<string, string>;
  [key: string]: any;
}

/** An extra shift next to the plan (GET /schedule/extras). */
export interface ScheduleExtra {
  id: number;
  user_id: number;
  date_key: string;
  shift_type_id: number;
  note?: string | null;
  reminder_offset_minutes?: number | null;
  field_values?: Record<string, string>;
  [key: string]: any;
}

/** A resolved entry of a day (GET /schedule/entries, `entries`). */
export interface ScheduleEntry {
  date_key: string;
  user_id: number;
  source: 'pattern' | 'override' | 'extra' | string;
  shift_type?: ShiftType | null;
  shift_type_id?: number | null;
  pattern_id?: number | null;
  pattern_day_id?: number | null;
  override_id?: number | null;
  extra_id?: number | null;
  note?: string | null;
  field_values?: Record<string, string>;
  [key: string]: any;
}

/** The data of the page as load() sets it. */
export interface SchedulePageState {
  users: SchedulePerson[];
  types: ShiftType[];
  customFields: CustomField[];
  patterns: SchedulePattern[];
  overrides: ScheduleOverride[];
  extras: ScheduleExtra[];
  entries: ScheduleEntry[];
  warnings: any[];
  reminderOffsetMinutes: number | null;
  weeklyHours: number | null;
  overtimeEnabled: boolean;
  hiddenTemplates: string[];
  weekStartPref?: string | null;
}

/** The statistics tab: owner, range and the entries it last fetched. */
export interface ScheduleStatistics {
  userId: number | 'all' | null;
  range: string;
  monthFrom: string;
  monthTo: string;
  from: string;
  to: string;
  entries: ScheduleEntry[];
  previous: ScheduleEntry[];
  bounds: DayBounds | null;
  loading: boolean;
  error: any;
  [key: string]: any;
}

/** The household tab: who is shown, which week, and what it fetched. */
export interface ScheduleOverview {
  people: SchedulePerson[];
  selectedIds: number[];
  weekCursor: string;
  entries: ScheduleEntry[];
  holidays: any[];
  loading: boolean;
  error: any;
  [key: string]: any;
}

/**
 * A DOM event as the page's handlers read it. `Event` is assignable to it (so it fits
 * `addEventListener`); the targets stay loose, each handler narrows with `closest()`.
 */
export interface UiEvent {
  target: any;
  currentTarget: any;
  preventDefault: () => void;
  stopPropagation: () => void;
  key?: string;
  shiftKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  button?: number;
  buttons?: number;
  detail?: any;
  clientX?: number;
  clientY?: number;
  pointerType?: string;
  pointerId?: number;
  isPrimary?: boolean;
}

/** A range of day keys, both ends included. */
export interface DayBounds {
  from: string;
  to: string;
}

/** One entry of a day in the rotation editor; `shiftTypeId` null is an explicit day off. */
export interface RotationCell {
  shiftTypeId: number | null;
  fieldValues: Record<string, string>;
}

/** The painted days of a rotation, by position in the cycle. */
export type RotationCells = Map<number, RotationCell[]>;

/** The model of an open rotation editor (rotation-editor.ts createContext()). */
export interface RotationContext {
  id: number | null;
  userId: number;
  cells: RotationCells;
  brush: number | null;
  painting: boolean;
  stack: boolean;
  selected: number;
  focus: number;
  length: number;
  writable: boolean;
  [key: string]: any;
}

/** A stored day in the month editor (month-editor-state.ts buildBaseline()). */
export interface EditorBase {
  value: string | null;
  source: string | null;
  rows: number;
  rowValues: string[];
  extras: number;
  extraValues: string[];
  hasNote: boolean;
  hasFields: boolean;
}

/** One change of a stroke: who, which day, and the unsaved value before it. */
export type EditorStrokeStep = [userId: number, dateKey: string, before: string | undefined];

/** The unsaved state of the month editor (month-editor-state.ts). */
export interface EditorState {
  baseline: Map<number, Map<string, EditorBase>>;
  pending: Map<number, Map<string, string>>;
  history: EditorStrokeStep[][];
  stroke: EditorStrokeStep[] | null;
  rotationOf: (userId: number, dateKey: string) => number[];
}

/** The entries of one day as the month grid of "My plan" draws it. */
export interface DayModel {
  primary: ScheduleEntry[];
  extras: ScheduleEntry[];
  cont: ScheduleEntry[];
  [key: string]: any;
}

/** A row of a person's day (utils/schedule-today.ts dayRows()). */
export interface DayRow {
  entry: ScheduleEntry;
  cont: boolean;
  state: string;
}

/** The counts of `tally()` (shared.ts). */
export interface Tally {
  minutes: number;
  hours: number;
  shifts: number;
  nights: number;
  full24: number;
  weekends: number;
  otherDays: number;
  freeDays: number;
  perType: { type: ShiftType; count: number; minutes: number; hours: number }[];
}

/** What the page hands the views (index.ts registerScheduleHost()). */
export interface ScheduleHost {
  renderPage: () => void;
  activateView: (view: string, options?: { step?: number | null }) => Promise<void>;
  reloadAfterWrite: () => Promise<void>;
  dialogs: Record<string, (...args: any[]) => unknown>;
}

/** Where the choices of the add dialog lead (add-dialog.ts); tests pass their own. */
export interface DialogOpeners {
  monthEditor: (options: { userId: number | null; month: string; mode: string }) => unknown;
  rotationEditor: (options: { userId: number | null }) => unknown;
  dialog: (name: string, ...args: any[]) => unknown;
}

/** The open month editor (month-editor.ts). */
export interface MonthEditorSession {
  st: EditorState;
  people: SchedulePerson[];
  types: ShiftType[];
  typeById: Map<number | null, ShiftType>;
  userId: number;
  month: string;
  cursor: string;
  mode: 'paint' | 'sequence' | string;
  brush: string;
  weekStart: number;
  loaded: Set<string>;
  sequenceDone: boolean;
  dragging: boolean;
  suppressClick: boolean;
  saving: boolean;
  segment: any;
}

/** How a view is (re)activated by the page (index.ts activateView()). */
export interface ViewActivation {
  step?: number | null;
  paint: () => void;
  bodyEl: () => HTMLElement | null;
}

/** A view descriptor: what each tab file exports as `view`; the page only looks things up. */
export interface ScheduleView {
  id: string;
  render: () => string;
  renderNav?: () => void;
  activate?: (activation: ViewActivation) => unknown;
  afterLoad?: (loaded: { householdMembers: SchedulePerson[] }) => void;
  afterRender?: (body: HTMLElement) => void;
  reload?: () => unknown;
  reset?: () => void;
  onChange?: (event: UiEvent) => unknown;
  onSubmit?: (event: UiEvent) => unknown;
  /** The dialog the action button opens (`setup`, `mine`), or null for a read-only view. */
  fabIntent: () => string | null;
  fabUserId?: () => number | null;
  fabMonth?: () => string;
  fabDate?: () => string;
  actions: Record<string, (button: HTMLElement) => any>;
  readSafeActions: readonly string[];
  testApi: Record<string, any>;
}
