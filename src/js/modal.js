/**
 * modal.js — единый стеклянный Aero-модальный слой.
 * Используется календарём, погодой и будильниками:
 * бэкдроп с blur, фокус-трап, Esc/клик по фону, блокировка скролла.
 */

const CLOSE_ICON = `
  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M18 6 6 18M6 6l12 12" />
  </svg>`;

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

let activeModal = null;
let lastFocusedElement = null;

function ensureRoot() {
  let root = document.getElementById('modal-root');
  if (!root) {
    root = document.createElement('div');
    root.id = 'modal-root';
    document.body.append(root);
  }
  return root;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[character]));
}

function getFocusable(container) {
  return Array.from(container.querySelectorAll(FOCUSABLE))
    .filter((element) => element.offsetParent !== null || element === document.activeElement);
}

/**
 * Открывает модалку. Возвращает { overlay, body, close }.
 * content/footer — доверенный HTML, собраный модулями приложения.
 */
export function openModal({
  kicker = '',
  title = '',
  content = '',
  footer = '',
  size = 'normal',
  onMount,
  onClose,
} = {}) {
  closeModal({ restoreFocus: false });

  const root = ensureRoot();
  const overlay = document.createElement('div');
  overlay.className = 'aero-modal';
  overlay.innerHTML = `
    <div class="aero-modal__backdrop" data-modal-close></div>
    <div class="aero-modal__window aero-panel${size === 'wide' ? ' aero-modal__window--wide' : ''}" role="dialog" aria-modal="true" aria-labelledby="aero-modal-title">
      <header class="aero-modal__head">
        <div class="aero-modal__heading">
          ${kicker ? `<p class="aero-modal__kicker">${escapeHtml(kicker)}</p>` : ''}
          <h2 class="aero-modal__title" id="aero-modal-title">${escapeHtml(title)}</h2>
        </div>
        <button type="button" class="aero-btn aero-btn--icon aero-btn--ghost aero-modal__close" data-modal-close aria-label="Закрыть окно">${CLOSE_ICON}</button>
      </header>
      <div class="aero-modal__body"></div>
      ${footer ? `<footer class="aero-modal__footer">${footer}</footer>` : ''}
    </div>`;

  const body = overlay.querySelector('.aero-modal__body');
  body.innerHTML = content;
  root.append(overlay);

  lastFocusedElement = document.activeElement;
  document.body.classList.add('has-modal');

  let closed = false;
  const close = ({ restoreFocus = true } = {}) => {
    if (closed) return;
    closed = true;

    document.removeEventListener('keydown', onKeydown, true);
    overlay.classList.add('is-closing');
    window.setTimeout(() => overlay.remove(), 160);
    document.body.classList.remove('has-modal');
    if (activeModal?.overlay === overlay) activeModal = null;

    if (typeof onClose === 'function') {
      try {
        onClose();
      } catch (error) {
        console.error('[modal] Ошибка onClose:', error);
      }
    }

    if (restoreFocus) {
      const target = lastFocusedElement;
      if (target && typeof target.focus === 'function' && document.contains(target)) {
        window.setTimeout(() => target.focus({ preventScroll: true }), 0);
      }
    }
  };

  const onKeydown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      return;
    }
    if (event.key !== 'Tab') return;

    const items = getFocusable(overlay);
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];

    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  overlay.addEventListener('click', (event) => {
    if (event.target.closest('[data-modal-close]')) close();
  });

  document.addEventListener('keydown', onKeydown, true);

  activeModal = { overlay, body, close };

  if (typeof onMount === 'function') {
    try {
      onMount(body, close);
    } catch (error) {
      console.error('[modal] Ошибка onMount:', error);
    }
  }

  window.requestAnimationFrame(() => {
    const target = overlay.querySelector('[data-autofocus]') || getFocusable(overlay)[0];
    if (target) target.focus({ preventScroll: true });
  });

  return { overlay, body, close };
}

export function closeModal({ restoreFocus = true } = {}) {
  if (!activeModal) return;
  const { close } = activeModal;
  if (!restoreFocus) {
    // Не возвращаем фокус при каскадной замене модалки.
    lastFocusedElement = null;
  }
  close({ restoreFocus });
}

export function isModalOpen() {
  return Boolean(activeModal);
}
