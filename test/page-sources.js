// A page can be split into building blocks that live next to it
// (pages/schedule.js + pages/schedule/*.js). A guard that reads "every page" must see the
// blocks too, or the code that moves there silently leaves the rule. `readPage(name)` returns the page file
// plus every file in its pages/<stem>/ folder as one text.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';

const PAGES = new URL('../public/pages/', import.meta.url);

function folderFiles(dir) {
  return readdirSync(dir).sort().flatMap((entry) => {
    const url = new URL(entry, dir);
    if (statSync(url).isDirectory()) return folderFiles(new URL(`${entry}/`, dir));
    return entry.endsWith('.js') ? [url] : [];
  });
}

/** @param {string} name e.g. 'schedule.js' */
export function readPage(name) {
  const main = readFileSync(new URL(name, PAGES), 'utf8');
  const folder = new URL(`${name.replace(/\.js$/, '')}/`, PAGES);
  if (!existsSync(folder) || !statSync(folder).isDirectory()) return main;
  return [main, ...folderFiles(folder).map((url) => readFileSync(url, 'utf8'))].join('\n');
}

/** The pages themselves: pages/*.js, not their building blocks. */
export function pageNames() {
  return readdirSync(PAGES).filter((name) => name.endsWith('.js'));
}
