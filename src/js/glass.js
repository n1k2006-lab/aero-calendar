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
 * Контракт: 0 — плотное матовое стекло (blur 14px), 60 — классический мягкий
 * Aero (blur 6px), 80–100 — настоящий хрусталь: размытие уходит в 0px,
 * заливка — в тончайшую плёнку, остаются только чёткая глянцевая грань и
 * читаемый текст с тенью.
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
  '--glass-saturate',
  '--glass-backdrop',
  '--glass-glare-opacity',
  '--glass-dock-bg',
  // «Хром» интерфейса: шапка и док держат безопасный минимум размытия
  // и подложки даже на 100% прозрачности карточек
  '--glass-chrome-blur',
  '--glass-topbar-bg',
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
 * t = 0.6  → классический мягкий Aero: card-top ≈ 0.154, blur 6px;
 * t = 0.85 → почти кристалл: blur 2px, подложка тоньше 0.08;
 * t = 1    → НАСТОЯЩЕЕ чистое стекло: blur 0px, подложка ≤ 0.05, поэтому
 *            звёзды, сияние фаз и снег видны сквозь карточку идеально чётко.
 *
 * Когда blur доходит до 0px, backdrop-filter целиком снимается
 * (--glass-backdrop: none) и saturate() уходит в 1: иначе «нулевое» размытие
 * всё равно оставляло бы молочную плёнку и лишний слой композита в WebView.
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

  // Размытие линейно уходит в ноль: 14px → 6px (60%) → 2px (85%) → 0px (100%)
  const blurPx = Math.max(0, Math.round(14 * (1 - t)));
  const blur = `${blurPx}px`;
  // Насыщенность тоже возвращается к 1.00: без этого стекло «мылит» цвет фона
  const saturate = (1 + 0.35 * (1 - t)).toFixed(2);
  // На 0px blur фильтр не нужен вовсе — снимаем его целиком, без плёнки
  const backdrop = blurPx === 0 ? 'none' : `blur(${blur}) saturate(${saturate})`;
  // Статичный блик ::before / ::after приглушается, чтобы не забеливать стекло
  const glare = (1 - 0.55 * t).toFixed(3);
  // «Хром» навигации: шапка и док не уходят в ноль. 16px → 10px (пол):
  // на 100% прозрачности текст событий под шапкой мягко размывается
  // и не смешивается с логотипом и кнопками сезонов.
  const chromeBlur = `${Math.max(10, Math.round(16 - t * 6))}px`;
  const common = {
    '--glass-blur': blur,
    '--glass-saturate': saturate,
    '--glass-backdrop': backdrop,
    '--glass-glare-opacity': glare,
    '--glass-chrome-blur': chromeBlur,
  };

  // «Тёмное стекло»: глубокие сине-чёрные панели с холодной гранью
  if (glassTheme === 'dark') {
    return {
      '--glass-card-top': `rgba(16, 36, 58, ${(0.74 * (1 - t) + 0.04 * t).toFixed(3)})`,
      '--glass-card-mid': `rgba(12, 28, 46, ${(0.68 * (1 - t) + 0.02 * t).toFixed(3)})`,
      '--glass-card-bottom': `rgba(8, 20, 36, ${(0.78 * (1 - t) + 0.05 * t).toFixed(3)})`,
      '--glass-subcard-bg': `rgba(8, 22, 38, ${(0.42 * (1 - t) + 0.02 * t).toFixed(3)})`,
      '--glass-border-color': `rgba(190, 228, 255, ${(0.30 - t * 0.04).toFixed(3)})`,
      // Пол дока 0.50 и пол шапки 0.56: на 100% навигация остаётся читаемой
      '--glass-dock-bg': `rgba(10, 24, 42, ${Math.max(0.5, 0.76 * (1 - t) + 0.18 * t).toFixed(3)})`,
      '--glass-topbar-bg': `rgba(8, 20, 36, ${(0.82 - t * 0.26).toFixed(3)})`,
      ...common,
    };
  }

  // «Воздушное Aero» (по умолчанию): настоящее прозрачное Windows-стекло
  return {
    '--glass-card-top': `rgba(255, 255, 255, ${(0.34 * (1 - t) + 0.03 * t).toFixed(3)})`,
    '--glass-card-mid': `rgba(210, 238, 255, ${(0.20 * (1 - t) + 0.01 * t).toFixed(3)})`,
    '--glass-card-bottom': `rgba(12, 42, 78, ${(0.28 * (1 - t) + 0.02 * t).toFixed(3)})`,
    '--glass-subcard-bg': `rgba(255, 255, 255, ${(0.20 * (1 - t) + 0.015 * t).toFixed(3)})`,
    '--glass-border-color': `rgba(255, 255, 255, ${(0.48 - t * 0.10).toFixed(3)})`,
    // Пол дока 0.32 и пол шапки 0.36: подложка не растворяется полностью
    '--glass-dock-bg': `rgba(20, 56, 94, ${Math.max(0.32, 0.48 * (1 - t) + 0.14 * t).toFixed(3)})`,
    '--glass-topbar-bg': `rgba(14, 46, 82, ${(0.56 - t * 0.20).toFixed(3)})`,
    ...common,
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
