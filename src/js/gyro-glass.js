/**
 * gyro-glass.js — «живое стекло»: блики стекла следуют за наклоном телефона.
 *
 * ФИЗИКА (автокалибровка под хват руки) — ключевой фикс:
 * в руке beta ≈ 55–60°, gamma ≈ 0–40°, поэтому «абсолютные» формулы вроде
 * gamma/30 намертво залипали в 1.0 и наклон ничего не менял. Теперь модуль
 * запоминает базовый угол хвата (baseBeta / baseGamma) на первом валидном
 * событии датчика и очень мягко подтягивает его к текущему положению
 * (BASE_FOLLOW за событие). Считается дельта dBeta / dGamma в пределах ±18°,
 * которая нормализуется в −1..1: даже лёгкое покачивание кистью сразу двигает
 * блик по стеклу, а примерно через секунду стекло плавно возвращается в покой.
 *
 * ПОЧЕМУ НЕ ГРАДИЕНТЫ (Android WebView):
 * в :root пишутся только смещения в px, а двигаются блики через
 * transform: translate3d(). Градиенты статичны, backdrop-filter не трогаем —
 * браузер не пересоздаёт текстуры размытия и интерфейс не мигает.
 *
 * Переменные:
 *   --glass-shift-x  (±65px: панели, карточки, шторки — полоса света едет
 *   --glass-shift-y   ±45px  по всей ширине и высоте карточки)
 *   --orb-shift-x / --orb-shift-y      (±18/±14px: сфера новостей в доке)
 *   html[data-live-glass="on" | "off"] (включён ли эффект)
 *
 * Событие aero:glass-status { status: 'active' | 'waiting' | 'off' } питает
 * подпись «Датчик наклона: …» под тумблером в Настройках.
 *
 * Уважает state.liveGlassEnabled и prefers-reduced-motion: reduce, на скрытой
 * вкладке цикл останавливается. Без DOM initGyroGlass() вернёт false.
 */

import { getState, subscribe } from './state.js';

/** Предел смещения блика панелей и карточек по X в px (±65 — на всю ширину). */
export const CARD_MAX_SHIFT_X = 65;
/** Предел смещения блика панелей и карточек по Y в px. */
export const CARD_MAX_SHIFT_Y = 45;
/** Предел смещения блика круглой сферы новостей по X в px. */
export const ORB_MAX_SHIFT_X = 18;
/** Предел смещения блика круглой сферы новостей по Y в px. */
export const ORB_MAX_SHIFT_Y = 14;
/** Дельта наклона (в градусах), соответствующая полному смещению 1.0. */
export const TILT_RANGE = 18;

/** Мёртвая зона: наклоны меньше 2% игнорируются, чтобы в покое не было дрожи. */
const DEADZONE = 0.02;
/** Ниже этой дельты кадры больше не нужны — скрипт уходит в покой. */
const SETTLE_EPSILON = 0.005;
/** Скорость догоняния цели: 0..1 за кадр. */
const SMOOTHING = 0.12;
/** Скорость автокалибровки базового угла: доля от разницы за событие.
 *  Мягкий возврат 0.008: база почти не «съедает» наклон, поэтому блик живо
 *  катается по стеклу от лёгкого покачивания кистью. */
const BASE_FOLLOW = 0.008;
/** Калибруем только при реальном наклоне: в покое база не «плывёт». */
const CALIBRATE_MIN_DEG = 2.5;
/** Скачок gamma больше 45° за кадр — выброс датчика при переходе через ±90°. */
const GAMMA_SPIKE = 45;
/** Скачок beta больше 90° — тоже выброс. */
const BETA_SPIKE = 90;
/** Десктоп: наклон от указателя, доля половины окна. */
const POINTER_RANGE = 0.5;
/** На части Android приходит только absolute-вариант — слушаем оба события. */
const ORIENTATION_EVENTS = ['deviceorientation', 'deviceorientationabsolute'];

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
  lastOrbX: null,
  lastOrbY: null,
  /** Счётчик реальных записей в :root — диагностика «в покое DOM не трогаем». */
  writes: 0,
  lastGamma: NaN,
  lastBeta: NaN,
  /** Базовый угол хвата: калибруется автоматически. */
  baseBeta: null,
  baseGamma: null,
  calibrated: false,
  /** 'active' | 'waiting' | 'off' */
  status: 'off',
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

/** Наклон −1..1 → смещение в px (−max..max), без «−0px». */
function toShiftPx(tilt, max) {
  const px = clampUnit(tilt) * max;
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
 * Чистый расчёт наклона от базового угла хвата.
 * dBeta / dGamma в пределах ±TILT_RANGE (18°) нормализуются в −1..1: наклон на
 * 9° из любого положения руки даёт 0.5, а не залипание в 1.0.
 */
export function computeTiltFromAngles(beta, gamma, baseBeta, baseGamma) {
  const currentBeta = Number(beta);
  const currentGamma = Number(gamma);
  const baseB = Number(baseBeta);
  const baseG = Number(baseGamma);

  return {
    x: Number.isFinite(currentGamma) && Number.isFinite(baseG)
      ? clampUnit((currentGamma - baseG) / TILT_RANGE)
      : 0,
    y: Number.isFinite(currentBeta) && Number.isFinite(baseB)
      ? clampUnit((currentBeta - baseB) / TILT_RANGE)
      : 0,
  };
}

/** Статус датчика: подпись под тумблером в Настройках обновляется сразу. */
function setStatus(status) {
  if (glass.status === status) return;
  glass.status = status;

  if (typeof document === 'undefined' || typeof CustomEvent !== 'function') return;
  try {
    document.dispatchEvent(new CustomEvent('aero:glass-status', {
      detail: { status, enabled: glass.enabled },
    }));
  } catch (error) {
    // без DOM-событий эффект продолжает работать
  }
}

/** html[data-live-glass] — по нему CSS приглушает блик, когда эффект выключен. */
function syncLiveGlassAttribute() {
  if (!hasDom()) return false;

  const root = document.documentElement;
  const value = glass.enabled && !glass.reduced ? 'on' : 'off';
  if (root.dataset.liveGlass !== value) root.dataset.liveGlass = value;

  return true;
}

/** Записывает смещения в :root — и только если они реально изменились. */
function writeShifts(tiltX, tiltY) {
  if (!hasDom()) return false;

  const shiftX = toShiftPx(tiltX, CARD_MAX_SHIFT_X);
  const shiftY = toShiftPx(tiltY, CARD_MAX_SHIFT_Y);
  const orbX = toShiftPx(tiltX, ORB_MAX_SHIFT_X);
  const orbY = toShiftPx(tiltY, ORB_MAX_SHIFT_Y);

  if (glass.lastShiftX === shiftX
    && glass.lastShiftY === shiftY
    && glass.lastOrbX === orbX
    && glass.lastOrbY === orbY) return false;

  const style = document.documentElement.style;
  if (!style || typeof style.setProperty !== 'function') return false;

  glass.lastShiftX = shiftX;
  glass.lastShiftY = shiftY;
  glass.lastOrbX = orbX;
  glass.lastOrbY = orbY;
  glass.writes += 1;

  style.setProperty('--glass-shift-x', `${shiftX}px`);
  style.setProperty('--glass-shift-y', `${shiftY}px`);
  style.setProperty('--orb-shift-x', `${orbX}px`);
  style.setProperty('--orb-shift-y', `${orbY}px`);

  return true;
}

/**
 * Публичное API для тестов и внешних модулей: наклон −1..1 → смещения бликов.
 * Никаких градиентов и границ — только GPU-смещения.
 */
export function applyGlassVars(tiltX = 0, tiltY = 0) {
  if (!hasDom()) return false;

  writeShifts(tiltX, tiltY);
  return true;
}

/** Сброс калибровки: следующий валидный кадр датчика станет новым «нулём». */
function resetCalibration() {
  glass.baseBeta = null;
  glass.baseGamma = null;
  glass.calibrated = false;
  glass.lastBeta = NaN;
  glass.lastGamma = NaN;
}

/** Возвращает стекло в покой и заново калибрует датчик под текущий хват. */
export function resetGlassVars() {
  glass.targetX = 0;
  glass.targetY = 0;
  glass.currentX = 0;
  glass.currentY = 0;
  resetCalibration();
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
 * Обработка углов датчика: beta — наклон вперёд/назад, gamma — влево/вправо.
 *
 * Главное отличие от «абсолютных» формул: считаем дельту от базового угла
 * хвата, поэтому наклон из любого положения руки сразу двигает блик.
 * Выбросы (переход gamma через ±90°, резкие скачки beta) отбрасываются целиком.
 */
function handleOrientationAngles(beta, gamma) {
  const hasBeta = Number.isFinite(beta);
  const hasGamma = Number.isFinite(gamma);
  if (!hasBeta && !hasGamma) return;

  if (hasGamma) {
    const jump = Math.abs(gamma - glass.lastGamma);
    glass.lastGamma = gamma;
    if (Number.isFinite(jump) && jump > GAMMA_SPIKE) return;
  }

  if (hasBeta) {
    const jump = Math.abs(beta - glass.lastBeta);
    glass.lastBeta = beta;
    if (Number.isFinite(jump) && jump > BETA_SPIKE) return;
  }

  // Первый валидный кадр: текущий хват руки становится базовым углом
  if (hasBeta && glass.baseBeta === null) glass.baseBeta = beta;
  if (hasGamma && glass.baseGamma === null) glass.baseGamma = gamma;
  glass.calibrated = glass.baseBeta !== null || glass.baseGamma !== null;

  glass.hasOrientation = true;
  setStatus('active');

  const tilt = computeTiltFromAngles(
    hasBeta ? beta : NaN,
    hasGamma ? gamma : NaN,
    glass.baseBeta,
    glass.baseGamma,
  );

  glass.targetX = applyDeadzone(tilt.x);
  glass.targetY = applyDeadzone(tilt.y);

  // Медленная автокалибровка только при реальном наклоне: если телефон лежит
  // неподвижно, база не «плывёт» и rAF спокойно останавливается.
  if (hasBeta && Math.abs(beta - glass.baseBeta) > CALIBRATE_MIN_DEG) {
    glass.baseBeta += (beta - glass.baseBeta) * BASE_FOLLOW;
  }
  if (hasGamma && Math.abs(gamma - glass.baseGamma) > CALIBRATE_MIN_DEG) {
    glass.baseGamma += (gamma - glass.baseGamma) * BASE_FOLLOW;
  }

  requestUpdate();
}

/** deviceorientation / deviceorientationabsolute: null-события игнорируем. */
function onDeviceOrientation(event) {
  if (glass.paused || !glass.enabled) return;

  const rawBeta = event?.beta;
  const rawGamma = event?.gamma;
  const beta = rawBeta === null || rawBeta === undefined ? NaN : Number(rawBeta);
  const gamma = rawGamma === null || rawGamma === undefined ? NaN : Number(rawGamma);

  handleOrientationAngles(beta, gamma);
}

/** Десктопный фолбэк для проверки на ПК: блик следит за указателем. */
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
  setStatus('active');

  requestUpdate();
}

function bindOrientation() {
  if (glass.orientationBound || typeof window === 'undefined') return;

  ORIENTATION_EVENTS.forEach((type) => {
    window.addEventListener(type, onDeviceOrientation, { passive: true });
  });
  glass.orientationBound = true;
}

function bindPointer() {
  if (glass.pointerBound || typeof window === 'undefined') return;

  window.addEventListener('pointermove', onPointerMove, { passive: true });
  glass.pointerBound = true;
}

function unbindOrientation() {
  if (!glass.orientationBound || typeof window === 'undefined') return;

  ORIENTATION_EVENTS.forEach((type) => {
    window.removeEventListener(type, onDeviceOrientation);
  });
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
  if (!glass.started) return;

  // После возврата из фона датчик мог сменить положение — калибруемся заново
  resetCalibration();
  if (glass.enabled && glass.status !== 'active') setStatus('waiting');
  requestUpdate();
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
  syncLiveGlassAttribute();

  // Настройка «Живое стекло» слушается всегда: эффект можно включить позже
  subscribe(() => {
    const enabled = isEnabled();
    if (enabled === glass.enabled) return;

    glass.enabled = enabled;
    syncLiveGlassAttribute();

    if (enabled) {
      glass.reduced = prefersReducedMotion();
      if (glass.reduced) {
        resetGlassVars();
        setStatus('off');
        return;
      }

      resetCalibration();
      setStatus('waiting');
      bindOrientation();
      bindPointer();
      requestUpdate();
      return;
    }

    // Выключено: снимаем слушатели, гасим rAF и возвращаем блики строго в 0px
    unbindOrientation();
    unbindPointer();
    resetGlassVars();
    setStatus('off');
  });

  // Пауза в фоне нужна независимо от тумблера: эффект могут включить позже
  if (!glass.visibilityBound && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', onVisibilityChange);
    glass.visibilityBound = true;
  }

  if (!glass.enabled || glass.reduced) {
    resetGlassVars();
    setStatus('off');
    return false;
  }

  bindOrientation();
  bindPointer();
  setStatus('waiting');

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
  glass.enabled = false;
  syncLiveGlassAttribute();
  setStatus('off');
  return resetGlassVars();
}

/** Текущий статус датчика: 'active' | 'waiting' | 'off'. */
export function getGlassStatus() {
  return glass.status;
}

/** Диагностика для тестов: состояние эффекта, калибровка и смещения. */
export function getGlassDebugState() {
  return {
    started: glass.started,
    enabled: glass.enabled,
    reduced: glass.reduced,
    paused: glass.paused,
    hasOrientation: glass.hasOrientation,
    tiltX: glass.currentX,
    tiltY: glass.currentY,
    shiftX: toShiftPx(glass.currentX, CARD_MAX_SHIFT_X),
    shiftY: toShiftPx(glass.currentY, CARD_MAX_SHIFT_Y),
    orbShiftX: toShiftPx(glass.currentX, ORB_MAX_SHIFT_X),
    orbShiftY: toShiftPx(glass.currentY, ORB_MAX_SHIFT_Y),
    baseBeta: glass.baseBeta,
    baseGamma: glass.baseGamma,
    calibrated: glass.calibrated,
    status: glass.status,
    writes: glass.writes,
    hasOrientationListeners: glass.orientationBound,
    hasPointerListeners: glass.pointerBound,
  };
}
