// The Schedule page is a shell (pages/schedule.js) plus view files in
// pages/schedule/. Source-text assertions about "the schedule page" read all of
// them as one text, so a rule holds wherever the code lives.
import { readFileSync, readdirSync } from 'node:fs';

const PAGES = new URL('../public/pages/', import.meta.url);

export function scheduleSourceFiles() {
  const views = readdirSync(new URL('schedule/', PAGES)).filter((name) => name.endsWith('.js') && name !== 'shared.js').sort();
  return ['schedule.js', 'schedule/shared.js', ...views.map((name) => `schedule/${name}`)];
}

// `scheduleSource()` is every file as one text; `scheduleSource('setup')` is one
// view (`'shell'` is pages/schedule.js), for assertions that slice between two
// markers and therefore must stay inside one file.
export function scheduleSource(part) {
  const files = part ? [part === 'shell' ? 'schedule.js' : `schedule/${part}.js`] : scheduleSourceFiles();
  return files.map((file) => readFileSync(new URL(file, PAGES), 'utf8')).join('\n');
}
