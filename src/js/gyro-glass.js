/**
 * gyro-glass.js — «живое стекло»: мягкий сдвиг белого блика на панелях.
 *
 * Источники наклона:
 *  - deviceorientation (телефон/планшет): beta/gamma бережно сглаживаются через
 *    requestAnimationFrame и линейную интерполяцию, значения clamp в −1..1;
 *  - pointermove по окну (десктоп без гироскопа): тот же rAF-throttle;
 *  - если нет ни того, ни другого — статичные дефолтные углы из aero.css.
 *
 * Пишет в :root CSS-переменные:
 *   --glass-tilt-x, --glass-tilt-y  (−1..1)
 *   --glass-glare-x, --glass-glare-y (%)
 *   --glass-angle (135deg ± 24deg)
 *
 * Уважает настройку state.liveGlassEnabled и prefers-reduced-motion: reduce,
 * на скрытой вкладке (visibilitychange) цикл полностью останавливается.
 * Модуль безопасен в Node-тестах: без DOM initGyroGlass() просто вернёт false.
 */

import { getState, subscribe } from './state.js';

/** Базовые значения блика: верхняя треть панели, чуть левее центра. */
const GLARE_BASE_X = 30;
const GLARE_BASE_Y = 15;
const GLARE_AMPLITUDE_X = 26;
const GLARE_AMPLITUDE_Y = 22;
const ANGLE_BASE = 135;
const ANGLE_AMPLITUDE = 24;
/** Скорость догоняния цели: 0..1 за кадр. 0.08 — мягко и без «желе». */
const SMOOTHING = 0.08;
/** Ниже этого порога кадры больше не нужны — экономим батарею. */
const EPSILON = 0.0015;
/** Десктоп: наклон от указателя, доля половины окна. */
const POINTER_RANGE = 0.5;

const glass = {
  started: false,
  enabled: true,
  reduced: false,
  paused: false,
  hasOrientation: false,
  rafId: 0,
  targetX: 0,
  targetY: 0,
  currentX: 0,
  currentY: 0,
  pointerBound: false,
  orientationBound: false,
};

function clampUnit(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  if (number < -1) return -1;
  if (number > 1) return 1;
  return number;
}

const lerp = (from, to, ratio) => from + (to - from) * ratio;

function hasDom() {
  return typeof document !== 'undefined' && Boolean(document.documentElement);
}

function isEnabled() {
  try {
    return getState().liveGlassEnabled !== false;
  } catch (error) {
    return true;
  }
}

function prefersReducedMotion() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch (error) {
    return false;
  }
}

/** Пишет переменные в :root: блик двигается, но остаётся едва заметным. */
export function applyGlassVars(tiltX = 0, tiltY = 0) {
  if (!hasDom()) return false;

  const x = clampUnit(tiltX);
  const y = clampUnit(tiltY);
  const glareX = Math.round((GLARE_BASE_X + x * GLARE_AMPLITUDE_X) * 10) / 10;
  const glareY = Math.round((GLARE_BASE_Y + y * GLARE_AMPLITUDE_Y) * 10) / 10;
  const angle = Math.round((ANGLE_BASE + x * ANGLE_AMPLITUDE) * 10) / 10;

  const style = document.documentElement.style;
  style.setProperty('--glass-tilt-x', x.toFixed(3));
  style.setProperty('--glass-tilt-y', y.toFixed(3));
  style.setProperty('--glass-glare-x', `${glareX}%`);
  style.setProperty('--glass-glare-y', `${glareY}%`);
  style.setProperty('--glass-angle', `${angle}deg`);

  return true;
}

/** Мягко возвращает стекло к статичным дефолтным углам. */
export function resetGlassVars() {
  glass.targetX = 0;
  glass.targetY = 0;
  glass.currentX = 0;
  glass.currentY = 0;
  cancelFrame();
  return applyGlassVars(0, 0);
}

function cancelFrame() {
  if (!glass.rafId) return;
  if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
    window.cancelAnimationFrame(glass.rafId);
  }
  glass.rafId = 0;
}

function tick() {
  glass.rafId = 0;
  if (!glass.started || glass.paused) return;

  glass.currentX = lerp(glass.currentX, glass.targetX, SMOOTHING);
  glass.currentY = lerp(glass.currentY, glass.targetY, SMOOTHING);
  applyGlassVars(glass.currentX, glass.currentY);

  const settled = Math.abs(glass.targetX - glass.currentX) < EPSILON
    && Math.abs(glass.targetY - glass.currentY) < EPSILON;

  if (!settled) requestUpdate();
}

function requestUpdate() {
  if (!glass.started || glass.paused) return;

  if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
    if (!glass.rafId) glass.rafId = window.requestAnimationFrame(tick);
    return;
  }

  // Совсем старый WebView: без rAF просто фиксируем позицию блика
  glass.currentX = glass.targetX;
  glass.currentY = glass.targetY;
  applyGlassVars(glass.currentX, glass.currentY);
}

/** Наклон телефона: beta — вперёд/назад, gamma — влево/вправо. */
function onDeviceOrientation(event) {
  if (glass.paused) return;

  const beta = Number(event?.beta);
  const gamma = Number(event?.gamma);
  if (!Number.isFinite(beta) && !Number.isFinite(gamma)) return;

  glass.hasOrientation = true;

  // Комфортный хват телефона: beta ≈ 50°, дальше — плавный clamp в −1..1
  glass.targetY = clampUnit((beta - 50) / 50);
  glass.targetX = clampUnit(gamma / 30);

  requestUpdate();
}

/** Десктопный фолбэк: блик следит за указателем мягко и без рывков. */
function onPointerMove(event) {
  if (glass.paused || glass.hasOrientation) return;
  if (typeof window === 'undefined') return;

  const width = window.innerWidth || 1;
  const height = window.innerHeight || 1;
  const x = Number(event?.clientX);
  const y = Number(event?.clientY);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;

  glass.targetX = clampUnit(((x / width) - 0.5) * 2 * POINTER_RANGE);
  glass.targetY = clampUnit(((y / height) - 0.5) * 2 * POINTER_RANGE);

  requestUpdate();
}

function bindOrientation() {
  if (glass.orientationBound || typeof window === 'undefined') return;
  window.addEventListener('deviceorientation', onDeviceOrientation, { passive: true });
  glass.orientationBound = true;
}

function bindPointer() {
  if (glass.pointerBound || typeof window === 'undefined') return;
  window.addEventListener('pointermove', onPointerMove, { passive: true });
  glass.pointerBound = true;
}

function unbindOrientation() {
  if (!glass.orientationBound || typeof window === 'undefined') return;
  window.removeEventListener('deviceorientation', onDeviceOrientation);
  glass.orientationBound = false;
}

function unbindPointer() {
  if (!glass.pointerBound || typeof window === 'undefined') return;
  window.removeEventListener('pointermove', onPointerMove);
  glass.pointerBound = false;
}

function onVisibilityChange() {
  if (typeof document === 'undefined') return;

  if (document.hidden) {
    glass.paused = true;
    cancelFrame();
    return;
  }

  glass.paused = false;
  if (glass.started) requestUpdate();
}

/**
 * Запуск «живого стекла». Возвращает true, если эффект активен.
 * Вызывается один раз из main.js после инициализации состояния.
 */
export function initGyroGlass() {
  if (!hasDom() || typeof window === 'undefined') return false;
  if (glass.started) return glass.enabled && !glass.reduced;

  glass.started = true;
  glass.enabled = isEnabled();
  glass.reduced = prefersReducedMotion();
  glass.paused = document.hidden === true;

  applyGlassVars(0, 0);

  // Настройка «Живое стекло» слушается всегда: эффект можно включить позже
  subscribe(() => {
    const enabled = isEnabled();
    if (enabled === glass.enabled) return;

    glass.enabled = enabled;
    if (enabled) {
      glass.reduced = prefersReducedMotion();
      if (glass.reduced) return;
      bindOrientation();
      bindPointer();
      requestUpdate();
      return;
    }

    unbindOrientation();
    unbindPointer();
    resetGlassVars();
  });

  if (!glass.enabled || glass.reduced) return false;

  bindOrientation();
  bindPointer();

  if (typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }

  return true;
}

/** Полная остановка (например, при сбросе настроек или в тестах). */
export function stopGyroGlass() {
  cancelFrame();
  unbindOrientation();
  unbindPointer();
  glass.started = false;
  glass.paused = false;
  glass.hasOrientation = false;
  return resetGlassVars();
}

/** Диагностика для тестов: включён ли эффект и есть ли гироскоп. */
export function getGlassDebugState() {
  return {
    started: glass.started,
    enabled: glass.enabled,
    reduced: glass.reduced,
    paused: glass.paused,
    hasOrientation: glass.hasOrientation,
    tiltX: glass.currentX,
    tiltY: glass.currentY,
  };
}


