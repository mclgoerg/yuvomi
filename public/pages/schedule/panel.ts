// An editor of Tag, Woche and Monat: a sheet on a narrow page, the right-hand column on a wide one. The same
// markup and the same handlers in both; only one panel is open at a time.
import type { UiEvent } from './types.ts';
import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { openModal, closeModal, confirmModal, confirmOverModal, captureModalContext } from '/components/modal/index.ts';

export interface PanelControl {
  /** Draws the panel again from its state, the focus stays on the same control. */
  refresh: () => void;
  close: () => void;
  /** Asks over the sheet without losing it, over the page in the column. */
  confirm: typeof confirmModal;
  inSheet: boolean;
  host: HTMLElement;
}

export interface Panel {
  title: string;
  body: () => string;
  onClick?: (button: HTMLElement, control: PanelControl) => unknown;
  onSubmit?: (event: UiEvent, control: PanelControl) => unknown;
  onChange?: (event: UiEvent, control: PanelControl) => unknown;
  onClose?: () => void;
  /** After the body is drawn: wires controls that need it. */
  onPaint?: (host: HTMLElement) => void;
  /** The day being edited, so the column's page can mark its cell. */
  target?: () => { userId: number; dateKey: string };
  /** Something was typed or chosen that closing would drop: every way out asks first. */
  hasInput?: () => boolean;
  /** Where the focus goes back to when the column is closed. */
  returnFocus?: () => string;
}

/** What the page gives: where the column is, and how to draw the page again. */
export const panelHost: { isWide: () => boolean; render: () => void } = { isWide: () => false, render: () => {} };

export let railPanel: Panel | null = null;
export const dropRailPanel = () => { railPanel?.onClose?.(); railPanel = null; };

export const panelHasInput = () => Boolean(railPanel?.hasInput?.());

/** Whether the column's panel may go: asks when it holds input. */
export async function mayDropPanel() {
  return !panelHasInput() || confirmModal(t('modal.unsavedChanges'), { detail: t('schedule.plans.sheetDiscardDetail'), confirmLabel: t('modal.discardChanges'), danger: true });
}

/** A selector that finds the focused control again after a redraw. */
export function focusKey(host: HTMLElement): string {
  const active = document.activeElement as HTMLElement | null;
  if (!active || !host.contains?.(active)) return '';
  const data = Object.entries(active.dataset ?? {}).map(([key, value]) => `[data-${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}="${CSS.escape(value ?? '')}"]`).join('');
  return data || (active.getAttribute('name') ? `[name="${active.getAttribute('name')}"]` : '');
}

function paint(host: HTMLElement, panel: Panel) {
  const key = focusKey(host);
  host.replaceChildren();
  host.insertAdjacentHTML('beforeend', panel.body());
  window.lucide?.createIcons({ el: host });
  panel.onPaint?.(host);
  if (key) host.querySelector<HTMLElement>(key)?.focus();
}

function wire(host: HTMLElement, panel: Panel, control: PanelControl) {
  host.addEventListener('click', (event: UiEvent) => {
    const button = event.target.closest?.('[data-panel]');
    if (button && !button.disabled) panel.onClick?.(button, control);
  });
  host.addEventListener('submit', (event: UiEvent) => { event.preventDefault(); panel.onSubmit?.(event, control); });
  host.addEventListener('change', (event: UiEvent) => panel.onChange?.(event, control));
  host.addEventListener('input', (event: UiEvent) => panel.onChange?.(event, control));
}

export function showPanel(panel: Panel) {
  if (panelHost.isWide()) {
    const open = () => {
      dropRailPanel();
      railPanel = panel;
      panelHost.render();
      document.querySelector<HTMLElement>('.sv-rail h2')?.focus({ preventScroll: true });
    };
    // Another panel would take the column with what was typed there.
    if (railPanel !== panel && panelHasInput()) void mayDropPanel().then((ok) => { if (ok) open(); });
    else open();
    return;
  }
  openModal({
    title: panel.title,
    size: 'sm',
    dirtyGuard: false,
    content: '<div class="sv-panel"></div>',
    onClose: () => panel.onClose?.(),
    // X, Escape, the backdrop, the swipe and the back button all come through here.
    ...(panel.hasInput ? { beforeClose: async () => !panel.hasInput!() || confirmOverModal(t('modal.unsavedChanges'), { detail: t('schedule.plans.sheetDiscardDetail'), confirmLabel: t('modal.discardChanges'), danger: true }) } : {}),
    onSave: (overlay: HTMLElement) => {
      const host = overlay.querySelector<HTMLElement>('.sv-panel')!;
      const context = captureModalContext();
      const control: PanelControl = {
        refresh: () => paint(host, panel),
        close: () => { void closeModal({ force: true, context }); },
        confirm: ((title: string, options: any) => confirmOverModal(title, { confirmLabel: options.confirmLabel, detail: options.detail, danger: options.danger, closeOnConfirm: false })) as typeof confirmModal,
        inSheet: true,
        host,
      };
      paint(host, panel);
      wire(host, panel, control);
    },
  });
}

/** The right-hand column: the open panel with its heading, else `fallback`. */
export function railHtml(fallback: string) {
  if (!railPanel) return fallback;
  return `<div class="sv-rail__head"><h2 class="sv-rail__title" tabindex="-1">${esc(railPanel.title)}</h2>`
    + `<button type="button" class="btn btn--icon btn--ghost" data-action="sv-rail-close" aria-label="${esc(t('common.close'))}"><i data-lucide="x" aria-hidden="true"></i></button></div>`
    + '<div class="sv-rail__panel sv-panel"></div>';
}

/** After a page draw: fills and wires the column's panel. */
export function mountRail(root: HTMLElement) {
  const host = root.querySelector<HTMLElement>('.sv-rail__panel');
  const panel = railPanel;
  if (!host || !panel) return;
  const control: PanelControl = {
    refresh: () => { if (railPanel === panel) panelHost.render(); },
    close: () => { if (railPanel === panel) { dropRailPanel(); panelHost.render(); } },
    confirm: confirmModal,
    inSheet: false,
    host,
  };
  paint(host, panel);
  wire(host, panel, control);
}
