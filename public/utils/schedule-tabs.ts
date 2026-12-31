// Schedule is ONE page module with a root (/schedule) and one exact route per address (S-10). All routes load the
// same module; moving between them runs through its update() (shell/router/routes.ts, pages/schedule/index.ts).
export const SCHEDULE_ROUTES = Object.freeze([
  '/schedule',
  '/schedule/day',
  '/schedule/week',
  '/schedule/month',
  // Behind the menu, as pages with a way back.
  '/schedule/statistics',
  '/schedule/setup',
  '/schedule/plans',
  '/schedule/plan',
  '/schedule/subjects',
  // Old addresses (bookmarks, reminders, tiles): they stay routes and show the view that took their place.
  '/schedule/mine',
  '/schedule/household',
  '/schedule/overview',
  '/schedule/shifts',
  '/schedule/patterns',
]);

const PAGE_IDS = new Set(['day', 'week', 'month', 'statistics', 'setup', 'plans', 'plan', 'subjects']);

// Old address -> what shows it now. pages/schedule/index.ts rewrites the address (history.replaceState), so no
// further history entry appears.
const LEGACY = new Map([['mine', 'month'], ['household', 'week'], ['overview', 'week'], ['shifts', 'setup'], ['patterns', 'month']]);

/**
 * The view of a path (an old address gives its successor), or null for the bare root and unknown paths - both are
 * the caller's to decide. `/schedule/household?view=today` was "today at a glance": the day.
 */
export function scheduleViewFromPath(path: string, search = '') {
  if (typeof path !== 'string') return null;
  const [clean, query = ''] = path.split('?');
  const tab = clean.slice('/schedule'.length).replace(/^\/+/, '');
  if (PAGE_IDS.has(tab)) return tab;
  if (tab === 'household' && new URLSearchParams(query || search).get('view') === 'today') return 'day';
  return LEGACY.get(tab) ?? null;
}

export function scheduleRouteForView(view: string) {
  return `/schedule/${view}`;
}
