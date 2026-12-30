/**
 * gyro-glass.js — «живое стекло»: мягкий GPU-сдвиг статичного блика.
 *
 * ПОЧЕМУ ИМЕННО ТАК (Android WebView):
 * раньше модуль писал в :root динамические --glass-glare-x / --glass-glare-y /
 * --glass-angle, а те подставлялись внутрь background/linear-gradient у
 * .aero-panel и .glass-card, у которых есть backdrop-filter. В Android WebView
 * изменение координат градиента в переменной на каждый кадр заставляет браузер
 * пересоздавать текстуры backdrop-filter — интерфейс начинает моргать.
 * Теперь градиенты и границы статичны (aero.css), а «живость» даёт только
 * transform: translate3d() у блика .dock__orb-glass::after: transform не
 * инвалидирует backdrop-filter и целиком выполняется на GPU.
 *
 * Источники наклона:
 *  - deviceorientation (телефон/планшет): beta/gamma бережно сглаживаются через
 *    requestAnimationFrame и линейную интерполяцию, значения clamp в −1..1;
 *    выбросы при переходе gamma через ±90° отбрасываются, мелкие наклоны
 *    гасятся deadzone 0.02;
 *  - pointermove по окну (десктоп без гироскопа): тот же rAF-throttle;
 *  - в покое (дельта меньше 0.005) rAF останавливается — DOM не трогаем вовсе.
 *
 * Пишет в :root CSS-переменные:
 *   --glass-shift-x, --glass-shift-y (px, диапазон −10px..10px)
 *
 * Уважает настройку state.liveGlassEnabled и prefers-reduced-motion: reduce,
 * на скрытой вкладке (visibilitychange) цикл полностью останавливается.
 * Модуль безопасен в Node-тестах: без DOM initGyroGlass() просто вернёт false.
 */

import { getState, subscribe } from './state.js';

/** Предел смещения блика в пикселях (диапазон −10px..10px). */
const MAX_SHIFT = 10;
/** Мёртвая зона: наклоны меньше 2% полностью игнорируются. */
const DEADZONE = 0.02;
/** Ниже этой дельты кадры больше не нужны — скрипт уходит в покой. */
const SETTLE_EPSILON = 0.005;
/** Скорость догоняния цели: 0..1 за кадр. 0.08 — мягко и без «желе». */
const SMOOTHING = 0.08;
/** Комфортный хват телефона: beta ≈ 50° — центр наклона. */
const BETA_BASE = 50;
const BETA_RANGE = 50;
const GAMMA_RANGE = 30;
/** Скачок gamma больше 45° за кадр — выброс при переходе через ±90°. */
const GAMMA_SPIKE = 45;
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
  /** Последние записанные смещения в px: повторно DOM не трогаем. */
  lastShiftX: null,
  lastShiftY: null,
  /** Счётчик реальных записей в :root — диагностика «в покое DOM не трогаем». */
  writes: 0,
  lastGamma: NaN,
  lastBeta: NaN,
  pointerBound: false,
  orientationBound: false,
  visibilityBound: false,
};

function clampUnit(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  if (number < -1) return -1;
  if (number > 1) return 1;
  return number;
}

const lerp = (from, to, ratio) => from + (to - from) * ratio;

/** Deadzone: мелкий наклон даёт строгий 0, поэтому в покое rAF сразу встаёт. */
function applyDeadzone(value) {
  const clamped = clampUnit(value);
  const magnitude = Math.abs(clamped);
  if (magnitude <= DEADZONE) return 0;

  const scaled = (magnitude - DEADZONE) / (1 - DEADZONE);
  return clamped < 0 ? -scaled : scaled;
}

/** Наклон −1..1 → смещение блика в px (−10..10), без «−0px». */
function toShiftPx(tilt) {
  const px = clampUnit(tilt) * MAX_SHIFT;
  const rounded = Math.round(px * 10) / 10;
  return rounded === 0 ? 0 : rounded;
}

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

/**
 * Записывает смещения блика в :root (px) — и только если они реально изменились.
 * Это единственная точка записи CSS-переменных: в покое DOM не трогаем.
 */
function writeShifts(shiftX, shiftY) {
  if (!hasDom()) return false;
  if (glass.lastShiftX === shiftX && glass.lastShiftY === shiftY) return false;

  const style = document.documentElement.style;
  if (!style || typeof style.setProperty !== 'function') return false;

  glass.lastShiftX = shiftX;
  glass.lastShiftY = shiftY;
  glass.writes += 1;

  style.setProperty('--glass-shift-x', `${shiftX}px`);
  style.setProperty('--glass-shift-y', `${shiftY}px`);

  return true;
}

/**
 * Публичное API для тестов и внешних модулей: наклон −1..1 → сдвиг блика в px.
 * Никаких градиентов и границ здесь нет — только GPU-смещение.
 */
export function applyGlassVars(tiltX = 0, tiltY = 0) {
  if (!hasDom()) return false;

  writeShifts(toShiftPx(tiltX), toShiftPx(tiltY));
  return true;
}

/** Мягко возвращает стекло в исходное положение и снимает слушатели цикла. */
export function resetGlassVars() {
  glass.targetX = 0;
  glass.targetY = 0;
  glass.currentX = 0;
  glass.currentY = 0;
  glass.lastGamma = NaN;
  glass.lastBeta = NaN;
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
  if (!glass.started || glass.paused || !glass.enabled) return;

  const remainingX = Math.abs(glass.targetX - glass.currentX);
  const remainingY = Math.abs(glass.targetY - glass.currentY);

  // Покой: догоняем цель одним финальным кадром и полностью останавливаем rAF,
  // чтобы при неподвижном телефоне скрипт вообще не трогал DOM.
  if (remainingX < SETTLE_EPSILON && remainingY < SETTLE_EPSILON) {
    glass.currentX = glass.targetX;
    glass.currentY = glass.targetY;
    applyGlassVars(glass.currentX, glass.currentY);
    return;
  }

  glass.currentX = lerp(glass.currentX, glass.targetX, SMOOTHING);
  glass.currentY = lerp(glass.currentY, glass.targetY, SMOOTHING);
  applyGlassVars(glass.currentX, glass.currentY);

  requestUpdate();
}

function requestUpdate() {
  if (!glass.started || glass.paused || !glass.enabled) return;

  if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
    if (!glass.rafId) glass.rafId = window.requestAnimationFrame(tick);
    return;
  }

  // Совсем старый WebView: без rAF просто фиксируем позицию блика
  glass.currentX = glass.targetX;
  glass.currentY = glass.targetY;
  applyGlassVars(glass.currentX, glass.currentY);
}

/**
 * Наклон телефона: beta — вперёд/назад, gamma — влево/вправо.
 * Выбросы датчика (переход gamma через ±90°) отбрасываются целиком, иначе блик
 * дёргался бы на полэкрана при повороте телефона в руке.
 */
function onDeviceOrientation(event) {
  if (glass.paused || !glass.enabled) return;

  const beta = Number(event?.beta);
  const gamma = Number(event?.gamma);
  if (!Number.isFinite(beta) && !Number.isFinite(gamma)) return;

  if (Number.isFinite(gamma)) {
    const jump = Math.abs(gamma - glass.lastGamma);
    glass.lastGamma = gamma;
    if (Number.isFinite(jump) && jump > GAMMA_SPIKE) return;
  }

  if (Number.isFinite(beta)) {
    // Скачок beta на 90°+ — тоже выброс датчика, а не наклон
    const betaJump = Math.abs(beta - glass.lastBeta);
    glass.lastBeta = beta;
    if (Number.isFinite(betaJump) && betaJump > GAMMA_SPIKE * 2) return;
  }

  glass.hasOrientation = true;

  // Комфортный хват телефона: beta ≈ 50°, дальше — плавный clamp в −1..1
  if (Number.isFinite(beta)) glass.targetY = applyDeadzone((beta - BETA_BASE) / BETA_RANGE);
  if (Number.isFinite(gamma)) glass.targetX = applyDeadzone(gamma / GAMMA_RANGE);

  requestUpdate();
}

/** Десктопный фолбэк: блик следит за указателем мягко и без рывков. */
function onPointerMove(event) {
  if (glass.paused || glass.hasOrientation || !glass.enabled) return;
  if (typeof window === 'undefined') return;

  const width = window.innerWidth || 1;
  const height = window.innerHeight || 1;
  const x = Number(event?.clientX);
  const y = Number(event?.clientY);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;

  glass.targetX = applyDeadzone(((x / width) - 0.5) * 2 * POINTER_RANGE);
  glass.targetY = applyDeadzone(((y / height) - 0.5) * 2 * POINTER_RANGE);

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
      if (glass.reduced) {
        resetGlassVars();
        return;
      }
      bindOrientation();
      bindPointer();
      requestUpdate();
      return;
    }

    // Выключено: снимаем слушатели, гасим rAF и возвращаем блик строго в 0px
    unbindOrientation();
    unbindPointer();
    resetGlassVars();
  });

  // Пауза в фоне нужна независимо от тумблера: эффект могут включить позже
  if (!glass.visibilityBound && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', onVisibilityChange);
    glass.visibilityBound = true;
  }

  if (!glass.enabled || glass.reduced) {
    resetGlassVars();
    return false;
  }

  bindOrientation();
  bindPointer();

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

/** Диагностика для тестов: включён ли эффект, есть ли гироскоп и куда сдвинут блик. */
export function getGlassDebugState() {
  return {
    started: glass.started,
    enabled: glass.enabled,
    reduced: glass.reduced,
    paused: glass.paused,
    hasOrientation: glass.hasOrientation,
    tiltX: glass.currentX,
    tiltY: glass.currentY,
    shiftX: toShiftPx(glass.currentX),
    shiftY: toShiftPx(glass.currentY),
    writes: glass.writes,
    hasOrientationListeners: glass.orientationBound,
    hasPointerListeners: glass.pointerBound,
  };
}


