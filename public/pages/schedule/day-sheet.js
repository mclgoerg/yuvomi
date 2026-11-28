// PLATZHALTER fuer den Tag-Detail-Dialog (WP-C "Mein Plan" ersetzt diese Datei).
// Der Vertrag steht fest (Brief, Entscheidung 5): openDaySheet({ userId: _userId, dateKey: _dateKey }) -> Promise,
// aufgeloest nach Schliessen. Bis dahin oeffnet er den vorhandenen Anlegen-Dialog
// (Ersetzen-Modus) - noch ohne Person und Tag vorzubelegen.
import { openDialog } from '/pages/schedule/shared.js';

export function openDaySheet({ userId: _userId, dateKey: _dateKey }) {
  return Promise.resolve(openDialog('create', 'mine', { mode: 'replace' }));
}
