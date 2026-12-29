// The Schedule page is a shell (pages/schedule/index.ts) plus view files
// beside it in pages/schedule/. Source-text assertions about "the schedule page" read all of
// them as one text, so a rule holds wherever the code lives.
import { readFileSync, readdirSync } from 'node:fs';

const PAGES = new URL('../public/pages/', import.meta.url);

export function scheduleSourceFiles() {
  const views = readdirSync(new URL('schedule/', PAGES)).filter((name) => name.endsWith('.ts') && !['index.ts', 'shared.ts', 'types.ts'].includes(name)).sort();
  // utils/schedule-today.ts: die reinen Uhr- und Titelregeln, aus shared.ts ausgelagert (die Startseiten-Kachel laedt sie ohne die Seite).
  return ['schedule/index.ts', 'schedule/shared.ts', '../utils/schedule-today.ts', ...views.map((name) => `schedule/${name}`)];
}

// `scheduleSource()` is every file as one text; `scheduleSource('setup')` is one
// view (`'shell'` is pages/schedule/index.ts), for assertions that slice between two
// markers and therefore must stay inside one file.
export function scheduleSource(part) {
  const files = part ? [part === 'shell' ? 'schedule/index.ts' : `schedule/${part}.ts`] : scheduleSourceFiles();
  return files.map((file) => readFileSync(new URL(file, PAGES), 'utf8')).join('\n');
}

// schedule.css holds the shell and shared rules and @imports one sheet per tab.
// Rule assertions about "the schedule styles" read them all as one text.
const STYLES = new URL('../public/styles/', import.meta.url);
const SCHEDULE_SHEETS = ['schedule.css', 'schedule-mine.css', 'schedule-household.css', 'schedule-statistics.css', 'schedule-setup.css', 'schedule-editor.css', 'schedule-dialogs.css'];

// Reihenfolge der Quelldateien, nicht die der Kaskade: im Browser laden die
// @import-Blaetter VOR schedule.css. Fuer "erster Treffer"-Suchen egal; wer "die
// letzte Regel gewinnt" pruefen will, muss das beachten.
export function scheduleCss() {
  return SCHEDULE_SHEETS.map((file) => readFileSync(new URL(file, STYLES), 'utf8')).join('\n');
}
