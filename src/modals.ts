import { icon } from './icons';

export interface ModalHandle {
  el: HTMLElement;
  overlay: HTMLElement;
  close: () => void;
  setContent: (html: string) => void;
  setTitle: (title: string) => void;
}

interface ModalOptions {
  title?: string;
  className?: string;
  content: string;
  dismissible?: boolean;
  onMount?: (handle: ModalHandle) => void;
  onClose?: () => void;
}

interface StackEntry {
  handle: ModalHandle;
  dismissible: boolean;
  onClose?: () => void;
}

const stack: StackEntry[] = [];
let keyHandlerAttached = false;

function ensureGlobalKeys(): void {
  if (keyHandlerAttached) return;
  keyHandlerAttached = true;
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && stack.length > 0) {
      const top = stack[stack.length - 1];
      if (top.dismissible) {
        e.preventDefault();
        e.stopPropagation();
        top.handle.close();
      }
    }
  });
}

export function hasOpenModal(): boolean {
  return stack.length > 0;
}

export function openModal(opts: ModalOptions): ModalHandle {
  ensureGlobalKeys();
  const root = document.getElementById('modals');
  if (!root) throw new Error('Modal root is missing.');
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  const sheet = document.createElement('div');
  sheet.className = `modal ${opts.className ?? ''}`;
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-modal', 'true');
  const dismissible = opts.dismissible !== false;
  sheet.innerHTML = `
    <div class="modal-head">
      <h2 class="modal-title"></h2>
      ${dismissible ? `<button type="button" class="modal-close icon-btn" aria-label="Close">${icon('x', 20)}</button>` : ''}
    </div>
    <div class="modal-body"></div>
  `;
  const titleEl = sheet.querySelector<HTMLElement>('.modal-title')!;
  const body = sheet.querySelector<HTMLElement>('.modal-body')!;
  if (opts.title) titleEl.textContent = opts.title;
  else titleEl.style.display = 'none';
  body.innerHTML = opts.content;
  overlay.appendChild(sheet);
  root.appendChild(overlay);

  let closed = false;
  const handle: ModalHandle = {
    el: sheet,
    overlay,
    close: () => {
      if (closed) return;
      closed = true;
      const idx = stack.findIndex((s) => s.handle === handle);
      if (idx >= 0) stack.splice(idx, 1);
      overlay.remove();
      entry.onClose?.();
    },
    setContent: (html: string) => {
      body.innerHTML = html;
    },
    setTitle: (title: string) => {
      titleEl.textContent = title;
      titleEl.style.display = title ? '' : 'none';
    },
  };
  const entry: StackEntry = { handle, dismissible, onClose: opts.onClose };
  stack.push(entry);

  overlay.addEventListener('pointerdown', (e) => {
    if (e.target === overlay && dismissible) {
      // Only dismiss when the press also ends on the backdrop.
      const up = (ev: PointerEvent) => {
        overlay.removeEventListener('pointerup', up);
        if (ev.target === overlay) handle.close();
      };
      overlay.addEventListener('pointerup', up);
    }
  });
  const closeBtn = sheet.querySelector<HTMLButtonElement>('.modal-close');
  closeBtn?.addEventListener('click', () => handle.close());

  requestAnimationFrame(() => {
    const focusable = sheet.querySelector<HTMLElement>('[autofocus], input, button, select, textarea');
    focusable?.focus({ preventScroll: true });
  });
  opts.onMount?.(handle);
  return handle;
}

export function closeAllModals(): void {
  while (stack.length > 0) stack[stack.length - 1].handle.close();
}

// ------------------------------------------------------------------ toasts

export type ToastKind = 'info' | 'success' | 'error' | 'warn';

export function toast(message: string, kind: ToastKind = 'info', duration?: number): void {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const el = document.createElement('div');
  el.className = `toast toast-${kind}`;
  el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  const ico = kind === 'error' || kind === 'warn' ? 'alert' : kind === 'success' ? 'check' : 'info';
  el.innerHTML = `${icon(ico, 18)}<span class="toast-text"></span><button type="button" class="toast-close" aria-label="Dismiss">${icon('x', 14)}</button>`;
  el.querySelector<HTMLElement>('.toast-text')!.textContent = message;
  let timer = 0;
  const remove = () => {
    window.clearTimeout(timer);
    if (!el.isConnected) return;
    el.classList.add('out');
    window.setTimeout(() => el.remove(), 220);
  };
  const ms = duration ?? (kind === 'error' ? 7500 : kind === 'warn' ? 6000 : 3600);
  el.querySelector<HTMLButtonElement>('.toast-close')!.addEventListener('click', remove);

  // While a dialog is open, show the message inside the dialog body so it
  // never covers dialog content and never sits under the dark backdrop.
  const openEntry = stack[stack.length - 1];
  const modalBody = openEntry?.handle.el.querySelector<HTMLElement>('.modal-body');
  if (openEntry && modalBody) {
    openEntry.handle.el.querySelectorAll('.toast.modal-notice').forEach((old) => old.remove());
    el.classList.add('modal-notice');
    modalBody.parentElement?.insertBefore(el, modalBody);
    timer = window.setTimeout(remove, ms);
    return;
  }

  // Otherwise show one message at a time in the reserved strip above the
  // transport, so it never covers track controls or buttons.
  root.querySelectorAll('.toast').forEach((old) => old.remove());
  root.appendChild(el);
  timer = window.setTimeout(remove, ms);
}

// ------------------------------------------------------------- busy overlay

let busyCount = 0;

export function showBusy(text: string): void {
  const el = document.getElementById('busy');
  if (!el) return;
  busyCount++;
  const label = el.querySelector<HTMLElement>('.busy-text');
  if (label) label.textContent = text;
  el.classList.remove('hidden');
}

export function setBusy(text: string): void {
  const el = document.getElementById('busy');
  if (!el) return;
  const label = el.querySelector<HTMLElement>('.busy-text');
  if (label) label.textContent = text;
  el.classList.remove('hidden');
}

export function hideBusy(): void {
  busyCount = Math.max(0, busyCount - 1);
  if (busyCount === 0) {
    document.getElementById('busy')?.classList.add('hidden');
  }
}

// ------------------------------------------------------------- prompt/confirm

function escapeAttr(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export interface PromptOptions {
  title: string;
  label?: string;
  initial?: string;
  placeholder?: string;
  confirmLabel?: string;
  maxLength?: number;
  hint?: string;
}

export function promptText(opts: PromptOptions): Promise<string | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const max = opts.maxLength ?? 40;
    const handle = openModal({
      title: opts.title,
      className: 'modal-small',
      content: `
        <form class="form" novalidate>
          <label class="field">
            <span class="field-label">${opts.label ?? 'Name'}</span>
            <input class="text-input" type="text" name="value" maxlength="${max}" autocomplete="off" autocapitalize="sentences" value="${escapeAttr(opts.initial ?? '')}" placeholder="${escapeAttr(opts.placeholder ?? '')}" autofocus>
          </label>
          ${opts.hint ? `<p class="field-hint">${opts.hint}</p>` : ''}
          <div class="modal-actions">
            <button type="button" class="btn btn-ghost" data-act="cancel">Cancel</button>
            <button type="submit" class="btn btn-red">${opts.confirmLabel ?? 'Save'}</button>
          </div>
        </form>`,
      onMount: (h) => {
        const form = h.el.querySelector<HTMLFormElement>('form')!;
        const input = h.el.querySelector<HTMLInputElement>('input')!;
        form.addEventListener('submit', (e) => {
          e.preventDefault();
          const value = input.value.trim();
          if (!value) {
            input.classList.add('shake');
            window.setTimeout(() => input.classList.remove('shake'), 350);
            input.focus();
            return;
          }
          finish(value);
          h.close();
        });
        h.el.querySelector<HTMLButtonElement>('[data-act="cancel"]')?.addEventListener('click', () => h.close());
        requestAnimationFrame(() => {
          if (input.value) input.select();
          else input.focus();
        });
      },
      onClose: () => finish(null),
    });
    void handle;
  });
}

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: boolean) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    openModal({
      title: opts.title,
      className: 'modal-small',
      content: `
        <div class="confirm-body">
          <p class="confirm-msg">${escapeAttr(opts.message)}</p>
          <div class="modal-actions">
            <button type="button" class="btn btn-ghost" data-act="cancel">${opts.cancelLabel ?? 'Cancel'}</button>
            <button type="button" class="btn ${opts.danger === false ? 'btn-red' : 'btn-danger'}" data-act="ok">${opts.confirmLabel ?? 'Delete'}</button>
          </div>
        </div>`,
      onMount: (h) => {
        h.el.querySelector<HTMLButtonElement>('[data-act="cancel"]')?.addEventListener('click', () => h.close());
        const ok = h.el.querySelector<HTMLButtonElement>('[data-act="ok"]');
        ok?.addEventListener('click', () => {
          finish(true);
          h.close();
        });
        requestAnimationFrame(() => ok?.focus({ preventScroll: true }));
      },
      onClose: () => finish(false),
    });
  });
}
