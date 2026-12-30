/**
 * glass.js — прозрачность стекла Aero Calendar (Настройки → «Прозрачность стекла»).
 *
 * ЗАЧЕМ ОТДЕЛЬНЫЙ МОДУЛЬ:
 * в Android WebView вложенный backdrop-filter ломает просвечивание
 * фиксированного .seasons-backdrop и сезонного <canvas>: карточки становятся
 * глухими плитами. Поэтому размытие живёт только на карточках верхнего уровня,
 * а «сила стекла» управляется статичными CSS-переменными: чем выше прозрачность,
 * тем меньше альфа заливки и тем слабее blur — сквозь стекло читаются небо,
 * сияние фаз суток и пролетающие частицы.
 *
 * ВАЖНО (борьба с морганием WebView):
 *  - никаких @property-анимаций и переходов background/backdrop-filter;
 *  - переменные переписываются только по действию пользователя (ползунок,
 *    смена стиля, старт приложения);
 *  - движение блика остаётся строго на transform: translate3d(...) в gyro-glass.js.
 *
 * Контракт: 0 — плотное матовое стекло, 60 — хрустальный баланс по умолчанию,
 * 100 — максимальная прозрачность (почти невидимая подложка).
 *
 * Модуль безопасен в Node-тестах: без document.documentElement
 * applyGlassTransparency() просто вернёт false.
 */

/** Значение по умолчанию: хрустальный баланс. */
export const GLASS_TRANSPARENCY_DEFAULT = 60;
/** Минимум и максимум ползунка. */
export const GLASS_TRANSPARENCY_MIN = 0;
export const GLASS_TRANSPARENCY_MAX = 100;

/**
 * Пресеты под ползунком: по тапу подпись прыгает на нужное значение.
 * 20% — плотное стекло, 60% — баланс, 95% — максимум прозрачности.
 */
export const GLASS_TRANSPARENCY_PRESETS = [
  { id: 'dense', label: 'Плотнее', value: 20 },
  { id: 'balance', label: 'Баланс', value: 60 },
  { id: 'max', label: 'Макс. стекло', value: 95 },
];

/** Имена переменных, которые пишутся в :root. */
export const GLASS_CSS_VARS = [
  '--glass-card-top',
  '--glass-card-mid',
  '--glass-card-bottom',
  '--glass-subcard-bg',
  '--glass-border-color',
  '--glass-blur',
  '--glass-dock-bg',
];

/**
 * Приводит значение ползунка к целому 0..100.
 * Мусор (NaN, 'abc', null) — это дефолт 60, а не 0.
 */
export function normalizeGlassTransparency(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return GLASS_TRANSPARENCY_DEFAULT;
  return Math.max(GLASS_TRANSPARENCY_MIN, Math.min(GLASS_TRANSPARENCY_MAX, Math.round(number)));
}

/** Словесная характеристика для бейджа: Плотное / Кристалл / Невесомое. */
export function describeGlassTransparency(value) {
  const level = normalizeGlassTransparency(value);
  if (level <= 25) return 'Плотное';
  if (level <= 65) return 'Кристалл';
  return 'Невесомое';
}

/** Готовый текст бейджа: «60% · Кристалл». */
export function formatGlassTransparencyBadge(value) {
  const level = normalizeGlassTransparency(value);
  return `${level}% · ${describeGlassTransparency(level)}`;
}

/**
 * Чистый расчёт CSS-переменных стекла.
 *
 * t = 0    → плотная матовая подложка и максимальный blur (14px);
 * t = 0.6  → хрустальный баланс: card-top ≈ 0.178, blur 8px;
 * t = 1    → почти невидимая подложка и лёгкий blur 4px (виден фон и снег).
 *
 * Стеклянная грань (--glass-border-color) остаётся чёткой даже на 100%:
 * иначе карточка «растворяется» и края перестают читаться.
 *
 * @param {number} transparency 0..100
 * @param {'airy'|'dark'} glassTheme
 * @returns {Record<string, string>}
 */
export function computeGlassCssVars(transparency, glassTheme = 'airy') {
  const t = Math.max(0, Math.min(100, Number(transparency) || 0)) / 100;
  const blur = `${Math.round(14 - t * 10)}px`;

  // «Тёмное стекло»: глубокие сине-чёрные панели с холодной гранью
  if (glassTheme === 'dark') {
    return {
      '--glass-card-top': `rgba(16, 36, 58, ${(0.72 - t * 0.56).toFixed(3)})`,
      '--glass-card-mid': `rgba(12, 28, 46, ${(0.68 - t * 0.54).toFixed(3)})`,
      '--glass-card-bottom': `rgba(8, 20, 36, ${(0.78 - t * 0.58).toFixed(3)})`,
      '--glass-subcard-bg': `rgba(8, 22, 38, ${(0.42 - t * 0.32).toFixed(3)})`,
      '--glass-border-color': `rgba(190, 228, 255, ${(0.28 - t * 0.06).toFixed(3)})`,
      '--glass-blur': blur,
      '--glass-dock-bg': `rgba(10, 24, 42, ${(0.76 - t * 0.38).toFixed(3)})`,
    };
  }

  // «Воздушное Aero» (по умолчанию): настоящее прозрачное Windows-стекло
  return {
    '--glass-card-top': `rgba(255, 255, 255, ${(0.34 - t * 0.27).toFixed(3)})`,
    '--glass-card-mid': `rgba(210, 238, 255, ${(0.20 - t * 0.16).toFixed(3)})`,
    '--glass-card-bottom': `rgba(12, 42, 78, ${(0.28 - t * 0.23).toFixed(3)})`,
    '--glass-subcard-bg': `rgba(255, 255, 255, ${(0.20 - t * 0.15).toFixed(3)})`,
    '--glass-border-color': `rgba(255, 255, 255, ${(0.48 - t * 0.12).toFixed(3)})`,
    '--glass-blur': blur,
    '--glass-dock-bg': `rgba(20, 56, 94, ${(0.48 - t * 0.24).toFixed(3)})`,
  };
}

/**
 * Пишет переменные стекла в document.documentElement.style.
 * Вызывается при старте, при переключении стиля (airy/dark) и при движении
 * ползунка. Возвращает true, если переменные действительно записаны.
 */
export function applyGlassTransparency(transparency, glassTheme = 'airy') {
  if (typeof document === 'undefined' || !document.documentElement) return false;

  const style = document.documentElement.style;
  if (!style || typeof style.setProperty !== 'function') return false;

  const vars = computeGlassCssVars(transparency, glassTheme);
  GLASS_CSS_VARS.forEach((name) => {
    const value = vars[name];
    if (value !== undefined) style.setProperty(name, value);
  });

  return true;
}
