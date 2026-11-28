import { planFabIntent } from '/pages/schedule/shared.js';
import * as plan from '/pages/schedule/mine-plan.js';

// ZWEISPALTIG: Teil der vollbreiten Schedule-Seite (pages/schedule.js) - Modell und Markup
// des Reiters stehen in mine-plan.js, diese Datei ist sein Deskriptor.

/** Der Reiter-Deskriptor: die Huelle (pages/schedule.js) schlaegt ihn nur nach. */
export const view = {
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
