// Schedule ist - wie Settings und Gesundheit - EIN Seitenmodul mit einer
// Wurzel (/schedule) und je einer exakten Route pro Sub-Tab (S-10). Alle
// Routen laden dasselbe Seitenmodul; die Soft-Navigation zwischen den Tabs
// laeuft ueber dessen update()-Funktion (siehe router.js' Registrierung und
// schedule.js#update()). Anders als Gesundheit (renderSubTabs, alle Panels
// gleichzeitig im DOM) authort Schedule seine Tab-Leiste weiterhin selbst
// (wireTablist) - diese Datei traegt nur die Routen-Wahrheit, keinen
// gemeinsamen Leisten-Renderer.
export const SCHEDULE_ROUTES = Object.freeze([
  '/schedule',
  '/schedule/mine',
  '/schedule/household',
  '/schedule/statistics',
  '/schedule/setup',
  // Alte Adressen (Lesezeichen, Erinnerungen, Dashboard-Kachel vor dem Umbau):
  // sie bleiben Routen und leiten auf ihren neuen Reiter um (LEGACY_TABS).
  '/schedule/overview',
  '/schedule/shifts',
  '/schedule/patterns',
]);

const TAB_IDS = new Set(['mine', 'household', 'statistics', 'setup']);

// Alter Reiter -> neuer Reiter. schedule.js ersetzt die Adresse beim Aufruf
// (history.replaceState), es entsteht also kein zusaetzlicher Verlaufseintrag.
const LEGACY_TABS = new Map([['overview', 'household'], ['shifts', 'setup'], ['patterns', 'mine']]);

/**
 * Tab-Id aus einem Pfad (eine alte Adresse liefert ihren neuen Reiter), oder
 * null fuer die nackte Wurzel bzw. einen unbekannten Pfad - beide Faelle entscheidet der Aufrufer (schedule.js:
 * S-07s Datenlage-Vorgabe fuer den allerersten Besuch, sonst der aktuell
 * aktive Tab unveraendert).
 */
export function scheduleViewFromPath(path) {
  if (typeof path !== 'string') return null;
  const tab = path.slice('/schedule'.length).replace(/^\/+/, '');
  if (TAB_IDS.has(tab)) return tab;
  return LEGACY_TABS.get(tab) ?? null;
}

export function scheduleRouteForView(view) {
  return `/schedule/${view}`;
}
