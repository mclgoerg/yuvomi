import type { ScheduleView } from './types.ts';
import { planFabIntent } from './shared.ts';
import * as plan from './mine-plan.ts';

// ZWEISPALTIG: Teil der vollbreiten Schedule-Seite (pages/schedule/index.ts) - Modell und Markup
// des Reiters stehen in mine-plan.ts, diese Datei ist sein Deskriptor.

/** Der Reiter-Deskriptor: die Huelle (pages/schedule/index.ts) schlaegt ihn nur nach. */
export const view: ScheduleView = {
  id: 'mine',
  render: plan.renderMine,
  renderNav: plan.renderMineNav,
  activate: plan.activate,
  reload: plan.reload,
  reset: plan.reset,
  afterRender: plan.afterRender,
  fabIntent: planFabIntent,
  fabUserId: () => plan.mine.userId,
  fabMonth: () => plan.mine.month,
  actions: plan.actions,
  readSafeActions: plan.readSafeActions,
  testApi: {},
};
