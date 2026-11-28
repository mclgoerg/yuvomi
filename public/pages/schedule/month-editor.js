// PLATZHALTER fuer den Monats-Editor (WP-D ersetzt diese Datei).
// Der Vertrag steht fest (Brief, Entscheidung 5): openMonthEditor({ userId, month, mode }) ->
// Promise, aufgeloest nach Speichern/Schliessen; mode 'paint' | 'sequence'. Bis dahin oeffnet er den
// vorhandenen Anlegen-Dialog im Ersetzen-Modus (Ausnahme) - noch ohne Person und Monat vorzubelegen.
import { openDialog } from '/pages/schedule/shared.js';

export function openMonthEditor({ userId: _userId, month: _month, mode: _mode = "paint" }) {
  return Promise.resolve(openDialog('create', 'mine', { mode: 'replace' }));
}
