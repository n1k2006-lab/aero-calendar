/**
 * visual-smoke-test.mjs — автономная проверка визуального полишинга (Часть 2).
 *
 * Проверяет без браузера:
 *  - computeDayPhase(): dawn/day/dusk/night по sunrise/sunset и по фолбэку по часам;
 *  - миграцию настроек liveGlassEnabled / hapticsEnabled / dayPhaseEnabled и
 *    экшен setVisualSettings() в state.js;
 *  - безопасность triggerHaptic() и initGyroGlass()/stopGyroGlass() в Node;
 *  - мгновенную реакцию тумблера «Атмосфера времени суток» (dataset.dayPhase)
 *    и ручной предпросмотр фазы (dayPhaseOverride: auto/dawn/day/dusk/night);
 *  - автокалибровку гироскопа под хват руки (дельта ±18° вместо залипания в 1.0,
 *    мягкий возврат базы 0.008) и GPU-смещения бликов --glass-shift / --orb-shift;
 *  - стек фоновых слоёв: прозрачный body, неотрицательные z-index, html → сезоны
 *    → звёзды → canvas → интерфейс;
 *  - наличие AeroHapticsPlugin.java и его регистрацию в MainActivity.java;
 *  - CSS-контракт: отчётливые фазы суток, 28–36 звёзд, статичные блики с
 *    translate3d, отсутствие анимации/opacity у .view при смене вкладок,
 *    отсутствие backdrop-filter в плитках новостей.
 *
 * Запуск: npm run test:visual (node scripts/visual-smoke-test.mjs)
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/* ===== Заглушки браузерного окружения ===== */

const storage = new Map();

globalThis.localStorage = {
  getItem: (key) => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key),
  clear: () => storage.clear(),
};

globalThis.CustomEvent = class CustomEvent {
  constructor(type, options = {}) {
    this.type = type;
    this.detail = options.detail;
  }
};

// document без documentElement: имитируем окружение, где DOM недоступен
globalThis.document = {
  hidden: false,
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent: () => true,
  querySelector: () => null,
};

globalThis.window = globalThis;

/* ===== Импорт модулей после заглушек ===== */

const state = await import('../src/js/state.js');
const seasons = await import('../src/js/seasons.js');
const haptics = await import('../src/js/haptics.js');
const gyro = await import('../src/js/gyro-glass.js');

/* ===== Мини-фреймворк ===== */

let passed = 0;
let failed = 0;

function check(label, condition, extra = '') {
  if (condition) {
    passed += 1;
    console.log(`  + ${label}`);
  } else {
    failed += 1;
    console.error(`  - ${label}${extra ? ` — ${extra}` : ''}`);
  }
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const readText = (relative) => readFileSync(join(root, relative), 'utf8');

/**
 * Время суток для тестов: 30 декабря 2026, локальная зона. */
const at = (hours, minutes = 0) => new Date(2026, 11, 30, hours, minutes, 0);

/** Проверка структуры Java-файла: баланс фигурных скобок вне строк/комментариев. */
function javaBracesBalanced(source) {
  let depth = 0;
  let inString = false;
  let inChar = false;
  let inLineComment = false;
  let inBlockComment = false;
  let escaped = false;

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    const next = source[index + 1];

    if (inLineComment) {
      if (char === '\n') inLineComment = false;
      continue;
    }

    if (inBlockComment) {
      if (char === '*' && next === '/') {
        inBlockComment = false;
        index += 1;
      }
      continue;
    }

    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }

    if (inChar) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === "'") inChar = false;
      continue;
    }

    if (char === '/' && next === '/') {
      inLineComment = true;
      index += 1;
      continue;
    }

    if (char === '/' && next === '*') {
      inBlockComment = true;
      index += 1;
      continue;
    }

    if (char === '"') {
      inString = true;
      continue;
    }

    if (char === "'") {
      inChar = true;
      continue;
    }

    if (char === '{') depth += 1;
    if (char === '}') depth -= 1;
    if (depth < 0) return false;
  }

  return depth === 0 && !inString && !inBlockComment;
}

/* ===== Тест 1: фазы суток по sunrise/sunset ===== */

console.log('\nТест 1 — computeDayPhase() по данным Open-Meteo');

const SUNRISE = '2026-12-30T07:00';
const SUNSET = '2026-12-30T19:00';

check('dawn: 06:30 (sunrise − 30 мин)', seasons.computeDayPhase(at(6, 30), SUNRISE, SUNSET) === 'dawn');
check('dawn: 07:50 (sunrise + 50 мин)', seasons.computeDayPhase(at(7, 50), SUNRISE, SUNSET) === 'dawn');
check('dawn: 06:20 — ровно начало окна', seasons.computeDayPhase(at(6, 20), SUNRISE, SUNSET) === 'dawn');
check('day: 08:00 (sunrise + 55 мин уже день)', seasons.computeDayPhase(at(8, 0), SUNRISE, SUNSET) === 'day');
check('day: 12:00', seasons.computeDayPhase(at(12), SUNRISE, SUNSET) === 'day');
check('day: 18:00 (sunset − 60 мин ещё день)', seasons.computeDayPhase(at(18, 0), SUNRISE, SUNSET) === 'day');
check('dusk: 18:10 (sunset − 50 мин)', seasons.computeDayPhase(at(18, 10), SUNRISE, SUNSET) === 'dusk');
check('dusk: 19:30 (sunset + 30 мин)', seasons.computeDayPhase(at(19, 30), SUNRISE, SUNSET) === 'dusk');
check('night: 19:45 — ровно конец заката', seasons.computeDayPhase(at(19, 45), SUNRISE, SUNSET) === 'night');
check('night: 03:00', seasons.computeDayPhase(at(3), SUNRISE, SUNSET) === 'night');
check('night: 23:30', seasons.computeDayPhase(at(23, 30), SUNRISE, SUNSET) === 'night');
check('принимает «HH:MM» без даты', seasons.computeDayPhase(at(12), '07:00', '19:00') === 'day');

/* ===== Тест 2: фолбэк по часам без кэша погоды ===== */

console.log('\nТест 2 — фолбэк по часам, если погоды ещё нет');

check('фолбэк 04:00 → night', seasons.computeDayPhase(at(4)) === 'night');
check('фолбэк 05:30 → dawn (начало окна)', seasons.computeDayPhase(at(5, 30)) === 'dawn');
check('фолбэк 07:59 → dawn', seasons.computeDayPhase(at(7, 59)) === 'dawn');
check('фолбэк 08:00 → day', seasons.computeDayPhase(at(8, 0)) === 'day');
check('фолбэк 18:29 → day', seasons.computeDayPhase(at(18, 29)) === 'day');
check('фолбэк 18:30 → dusk', seasons.computeDayPhase(at(18, 30)) === 'dusk');
check('фолбэк 20:29 → dusk', seasons.computeDayPhase(at(20, 29)) === 'dusk');
check('фолбэк 20:30 → night', seasons.computeDayPhase(at(20, 30)) === 'night');
check('битый sunrise → фолбэк', seasons.computeDayPhase(at(12), 'не время', null) === 'day');
check('sunset раньше sunrise → фолбэк', seasons.computeDayPhase(at(12), '19:00', '07:00') === 'day');
check('пустые строки → фолбэк', seasons.computeDayPhase(at(12), '', '') === 'day');
check('без аргументов возвращает фазу', typeof seasons.computeDayPhase() === 'string');

/* ===== Тест 3: миграция настроек внешнего вида ===== */

console.log('\nТест 3 — миграция liveGlassEnabled / hapticsEnabled / dayPhaseEnabled');

storage.set('aero_calendar_v1', JSON.stringify({ events: [], alarms: [] }));
const legacy = await import('../src/js/state.js?reload=visual-legacy');

check('миграция: liveGlassEnabled = true', legacy.getState().liveGlassEnabled === true);
check('миграция: hapticsEnabled = true', legacy.getState().hapticsEnabled === true);
check('миграция: dayPhaseEnabled = true', legacy.getState().dayPhaseEnabled === true);

legacy.setVisualSettings({ liveGlassEnabled: false, hapticsEnabled: false, dayPhaseEnabled: false });
const legacyState = legacy.getState();
check(
  'setVisualSettings выключает все три',
  legacyState.liveGlassEnabled === false
    && legacyState.hapticsEnabled === false
    && legacyState.dayPhaseEnabled === false,
  JSON.stringify({
    live: legacyState.liveGlassEnabled,
    haptics: legacyState.hapticsEnabled,
    dayPhase: legacyState.dayPhaseEnabled,
  }),
);

const stored = JSON.parse(storage.get('aero_calendar_v1') ?? '{}');
check(
  'настройки сразу сохранены в localStorage',
  stored.liveGlassEnabled === false && stored.hapticsEnabled === false && stored.dayPhaseEnabled === false,
  JSON.stringify(stored),
);

legacy.setVisualSettings({ hapticsEnabled: true });
check('setVisualSettings включает обратно', legacy.getState().hapticsEnabled === true);
check('явное false не сбрасывается нормализацией', legacy.getState().dayPhaseEnabled === false);

// Кэш погоды: seasons.js читает sunrise/sunset без цикла weather.js → seasons.js
storage.set('aero_weather_cache_v1', JSON.stringify({ data: { sunrise: SUNRISE, sunset: SUNSET, isDay: false } }));
const sunTimes = seasons.readSunTimes();
check('readSunTimes: sunrise из кэша', sunTimes?.sunrise === SUNRISE, JSON.stringify(sunTimes));
check('readSunTimes: sunset из кэша', sunTimes?.sunset === SUNSET, JSON.stringify(sunTimes));
check('readSunTimes: isDay из кэша', sunTimes?.isDay === false, JSON.stringify(sunTimes));
storage.set('aero_weather_cache_v1', '{ битый json');
check('readSunTimes: битый кэш → null', seasons.readSunTimes() === null);
storage.delete('aero_weather_cache_v1');
check('readSunTimes: пустой кэш → null', seasons.readSunTimes() === null);

/* ===== Тест 4: triggerHaptic() ===== */

console.log('\nТест 4 — triggerHaptic(): нативный плагин, настройка и веб-фолбэк');

check('без Capacitor и вибрации → false', haptics.triggerHaptic('light') === false);

const impacts = [];
globalThis.Capacitor = {
  isNativePlatform: () => true,
  Plugins: {
    AeroHaptics: {
      impact: async ({ style }) => {
        impacts.push(style);
        return { ok: true };
      },
    },
  },
};

check('нативный отклик → true', haptics.triggerHaptic('heavy') === true);
check('стиль heavy ушёл в плагин', impacts.at(-1) === 'heavy', JSON.stringify(impacts));
check(
  'неизвестный стиль нормализуется в light',
  haptics.triggerHaptic('железо') === true && impacts.at(-1) === 'light',
  JSON.stringify(impacts),
);

state.setVisualSettings({ hapticsEnabled: false });
const beforeDisabled = impacts.length;
check(
  'выключенный отклик не уходит в плагин',
  haptics.triggerHaptic('medium') === false && impacts.length === beforeDisabled,
  String(impacts.length),
);
state.setVisualSettings({ hapticsEnabled: true });

globalThis.Capacitor.Plugins.AeroHaptics.impact = () => {
  throw new Error('boom');
};
check('исключение плагина не роняет приложение', haptics.triggerHaptic('light') === false);

delete globalThis.Capacitor;

let vibrateOk = true;
try {
  const vibrations = [];
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { vibrate: (ms) => { vibrations.push(ms); return true; } },
  });
  vibrateOk = haptics.triggerHaptic('medium') === true && vibrations[0] === 10;
} catch (error) {
  vibrateOk = true; // navigator недоступен для подмены — пропускаем проверку
}
check('веб-фолбэк navigator.vibrate (если доступен)', vibrateOk);

/* ===== Тест 5: initGyroGlass() без DOM ===== */

console.log('\nТест 5 — initGyroGlass() безопасен без DOM');

check('initGyroGlass без DOM → false', gyro.initGyroGlass() === false);
check('applyGlassVars без DOM → false', gyro.applyGlassVars(0.4, -0.2) === false);
check('resetGlassVars без DOM → false', gyro.resetGlassVars() === false);
check('stopGyroGlass без DOM не падает', gyro.stopGyroGlass() === false);
check('debug-состояние: эффект не запущен', gyro.getGlassDebugState().started === false);

/* ===== Тест 6: CSS и разметка ===== */

console.log('\nТест 6 — CSS и разметка: фазы суток, живое стекло, переходы');

const seasonsCss = readText('src/styles/seasons.css');
const aeroCss = readText('src/styles/aero.css');
const layoutCss = readText('src/styles/layout.css');
const indexHtml = readText('index.html');
const weatherSource = readText('src/js/weather.js');
const stateSource = readText('src/js/state.js');
const mainSource = readText('src/js/main.js');
const newsUiSource = readText('src/js/news-ui.js');

check('seasons.css: фаза dawn', seasonsCss.includes("html[data-day-phase='dawn']"));
check('seasons.css: фаза day', seasonsCss.includes("html[data-day-phase='day']"));
check('seasons.css: фаза dusk', seasonsCss.includes("html[data-day-phase='dusk']"));
check('seasons.css: фаза night', seasonsCss.includes("html[data-day-phase='night']"));
check(
  'seasons.css: рассвет заметный — персиково-розовый rgba(255, 146, 118, 0.55)',
  seasonsCss.includes('rgba(255, 146, 118, 0.55)') && seasonsCss.includes('rgba(255, 198, 128, 0.34)'),
);
check(
  'seasons.css: день заметный — небесно-голубой rgba(86, 196, 255, 0.45)',
  seasonsCss.includes('rgba(86, 196, 255, 0.45)') && seasonsCss.includes('rgba(165, 228, 255, 0.22)'),
);
check(
  'seasons.css: закат заметный — янтарно-пурпурный rgba(196, 78, 86, 0.44)',
  seasonsCss.includes('rgba(46, 28, 84, 0.62)') && seasonsCss.includes('rgba(196, 78, 86, 0.44)'),
);
check(
  'seasons.css: ночь — глубокое небо rgba(3, 9, 24, 0.82)',
  seasonsCss.includes('rgba(3, 9, 24, 0.82)'),
);
check(
  'seasons.css: световой слой над сезонным градиентом (z-index: 1)',
  /\.seasons-backdrop::before\s*\{[^}]*z-index: 1[^}]*\}/.test(seasonsCss),
);
check(
  'seasons.css: звёзды над светом фазы (z-index: 1)',
  /\.day-phase-stars\s*\{[^}]*z-index: 1[^}]*\}/.test(seasonsCss),
);
check(
  'seasons.css: без @property-анимаций фона (иначе мерцание в WebView)',
  !/@property\s+--/.test(seasonsCss),
);
check(
  'seasons.css: выключенная атмосфера → нулевой оверлей',
  /html\[data-day-phase='off'\] \.seasons-backdrop::before,[\s\S]{0,200}opacity: 0/.test(seasonsCss),
  seasonsCss.match(/html\[data-day-phase='off'\][^\n]*/)?.[0] ?? 'правило не найдено',
);
check(
  'seasons.css: выключенная атмосфера → звёзды скрыты',
  /\.day-phase-stars\s*\{[^}]*opacity: 0[^}]*visibility: hidden/.test(seasonsCss),
);
check(
  'seasons.css: плавный переход opacity 0.45s на оверлее и звёздах',
  (seasonsCss.match(/transition: opacity 0\.45s ease/g) || []).length >= 3,
  String((seasonsCss.match(/transition: opacity 0\.45s ease/g) || []).length),
);
check(
  'seasons.css: 28–36 звёзд диаметром 1.5–3px',
  (() => {
    const sizes = [...seasonsCss.matchAll(/radial-gradient\((\d+(?:\.\d+)?)px \1px at/g)]
      .map((match) => Number(match[1]));
    return sizes.length >= 28 && sizes.length <= 36
      && sizes.every((size) => size >= 1.5 && size <= 3);
  })(),
  String((seasonsCss.match(/radial-gradient\((\d+(?:\.\d+)?)px \1px at/g) || []).length),
);
check(
  'seasons.css: звёзды видны ночью (0.95) и приглушены на закате (0.35)',
  /html\[data-day-phase='night'\] \.day-phase-stars\s*\{[^}]*opacity: 0\.95/.test(seasonsCss)
    && /html\[data-day-phase='dusk'\] \.day-phase-stars\s*\{[^}]*opacity: 0\.35/.test(seasonsCss),
);
check('seasons.css: медленное мерцание', seasonsCss.includes('@keyframes aeroStarsTwinkle'));
check(
  'seasons.css: мерцание остановлено при prefers-reduced-motion',
  /@media \(prefers-reduced-motion: reduce\)[\s\S]{0,420}\.day-phase-stars::before[\s\S]{0,160}animation: none/
    .test(seasonsCss),
);
check(
  'aero.css: живое стекло — GPU-смещения --glass-shift и --orb-shift',
  ['--glass-shift-x: 0px', '--glass-shift-y: 0px', '--orb-shift-x: 0px', '--orb-shift-y: 0px']
    .every((name) => aeroCss.includes(name)),
);
check(
  'aero.css: блики панелей статичны (нет динамических градиентов в :root)',
  !aeroCss.includes('var(--glass-glare-x)') && !aeroCss.includes('var(--glass-angle)'),
);
check(
  'aero.css: блик панели 200% × 200% и двигается только через translate3d',
  /\.aero-panel::before,[\s\S]{0,900}width: 200%[\s\S]{0,900}translate3d\(var\(--glass-shift-x, 0px\), var\(--glass-shift-y, 0px\), 0\)/
    .test(aeroCss),
);
check(
  'aero.css: диагональный рефлекс 115deg (полоса света на полированном стекле)',
  /\.aero-panel::before,[\s\S]{0,700}linear-gradient\(\s*115deg[\s\S]{0,300}rgba\(255, 255, 255, 0\.28\) 50%/
    .test(aeroCss),
);
check(
  'aero.css: блик сферы дока двигается через --orb-shift-x/y',
  /\.dock__orb-glass::after[\s\S]{0,700}translate3d\(var\(--orb-shift-x, 0px\), var\(--orb-shift-y, 0px\), 0\)/
    .test(aeroCss),
);
check(
  'aero.css: html[data-live-glass="off"] гасит смещение и полностью скрывает блик',
  /html\[data-live-glass='off'\] \.aero-panel::before[\s\S]{0,300}transform: translate3d\(0, 0, 0\)[\s\S]{0,80}opacity: 0/
    .test(aeroCss),
);
check(
  'aero.css: у сферы дока при выключении блик полностью скрыт',
  /html\[data-live-glass='off'\] \.dock__orb-glass::after[\s\S]{0,120}opacity: 0/.test(aeroCss),
);
check(
  'aero.css: html[data-live-glass="on"] включает will-change для бликов',
  /html\[data-live-glass='on'\] \.aero-panel::before[\s\S]{0,200}will-change: transform/.test(aeroCss),
);
check(
  'aero.css: подкарточка .aero-subcard тоже получает живой блик',
  /\.aero-subcard::before/.test(aeroCss)
    && /\.aero-subcard\s*\{[^}]*position: relative[^}]*\}/.test(aeroCss),
);
check(
  'aero.css: панели обрезают блик, док — нет (сфера выступает над ним)',
  /\.aero-panel\s*\{[^}]*overflow: hidden/.test(aeroCss)
    && /\.aero-panel\.dock\s*\{[^}]*overflow: visible/.test(aeroCss),
);
check(
  'aero.css: .news-card__scrim без backdrop-filter',
  !/\.news-card__scrim\s*\{[^}]*backdrop-filter/.test(aeroCss),
);
check(
  'aero.css: фиксированный радиус плитки 22px',
  /\.news-card--immersive\s*\{[^}]*border-radius: 22px/.test(aeroCss),
);
check(
  'aero.css: will-change только у центральной плитки',
  /\.news-card--immersive\.is-centered\s*\{[^}]*will-change: transform, opacity/.test(aeroCss),
);
check(
  'aero.css: фото новостей приглушено filter: brightness(0.78)',
  aeroCss.includes('filter: brightness(0.78) contrast(1.06) saturate(0.95)'),
);
check(
  'news-ui.js: error-слушатель картинок в фазе захвата',
  newsUiSource.includes("addEventListener('error', handleImageError, true)"),
);
check(
  'layout.css: у .view.is-active нет animation/opacity/scale (иначе сброс backdrop-filter)',
  (() => {
    const block = layoutCss.match(/\.view\.is-active\s*\{[^}]*\}/)?.[0] ?? '';
    return block.length > 0
      && !/animation/.test(block)
      && !/opacity/.test(block)
      && !/scale\(/.test(block);
  })(),
  layoutCss.match(/\.view\.is-active\s*\{[^}]*\}/)?.[0] ?? 'блок не найден',
);
check('layout.css: класс .view--entering удалён', !layoutCss.includes('view--entering'));
check('layout.css: keyframes aeroViewEnter удалён', !layoutCss.includes('aeroViewEnter'));
check(
  'layout.css: фон и звёзды закреплены (fixed + translateZ)',
  /\.seasons-backdrop,\s*\.day-phase-stars\s*\{[\s\S]{0,220}position: fixed[\s\S]{0,120}pointer-events: none[\s\S]{0,120}translateZ\(0\)/
    .test(layoutCss),
);

/* ===== Тест 6.0: стек фоновых слоёв (регрессия «пропал весь фон») ===== */
console.log('\nТест 6.0 — стек фоновых слоёв: html → body → сезоны → звёзды → canvas → UI');

check(
  'aero.css: body прозрачный (иначе перекрывает все фоновые слои)',
  /body\s*\{[^}]*background: transparent/.test(aeroCss),
  aeroCss.match(/body\s*\{[^}]*\}/)?.[0] ?? 'блок body не найден',
);
check(
  'layout.css: body прозрачный с !important',
  /body\s*\{\s*background: transparent !important;\s*\}/.test(layoutCss),
);
check(
  'layout.css: html — только страховочный #071019',
  /html\s*\{[^}]*background-color: #071019/.test(layoutCss),
);
check(
  'aero.css: .seasons-backdrop с неотрицательным z-index: 0',
  /\.seasons-backdrop\s*\{[^}]*z-index: 0/.test(aeroCss),
);
check(
  'layout.css: .app-shell поднят над фоном (z-index: 5) и прозрачен',
  /\.app-shell\s*\{[^}]*z-index: 5[^}]*\}/.test(layoutCss)
    && /\.app-shell\s*\{[^}]*background: transparent/.test(layoutCss),
);
check(
  'aero.css: #season-canvas над звёздами (z-index: 2)',
  /#season-canvas\s*\{[^}]*z-index: 2/.test(aeroCss),
);
check(
  'нет отрицательных z-index в фоновых слоях (aero/seasons/layout)',
  [aeroCss, seasonsCss, layoutCss].every((css) => !/z-index:\s*-/.test(css)),
  [['aero', aeroCss], ['seasons', seasonsCss], ['layout', layoutCss]]
    .filter(([, css]) => /z-index:\s*-/.test(css))
    .map(([name]) => name)
    .join(', ') || 'нет',
);
check(
  'index.html: звёзды — отдельный слой вне .seasons-backdrop',
  (() => {
    const backdrop = indexHtml.match(/<div class="seasons-backdrop"[\s\S]*?<\/div>\s*(?=<!--|<\/?canvas)/)?.[0] ?? '';
    return backdrop.includes('season-layer') && !backdrop.includes('day-phase-stars')
      && /<div class="day-phase-stars"/.test(indexHtml);
  })(),
);
check(
  'aero.css: карточки — прозрачное стекло rgba(14, 28, 44, 0.44) + blur(18px)',
  /\.aero-panel\s*\{[^}]*rgba\(14, 28, 44, 0\.44\)[^}]*\}/.test(aeroCss)
    && /\.aero-panel\s*\{[^}]*backdrop-filter: blur\(18px\)/.test(aeroCss),
);
check(
  'aero.css: пять чипсов фазы в ряд (grid repeat(5, minmax(0, 1fr)))',
  /\.settings-phase__chips\s*\{[^}]*display: grid[^}]*grid-template-columns: repeat\(5, minmax\(0, 1fr\)\)/
    .test(aeroCss),
);

check('index.html: слой звёзд в фоне', indexHtml.includes('class="day-phase-stars"'));
check('index.html: блок «Внешний вид и ощущения»', indexHtml.includes('Внешний вид и ощущения'));
check(
  'index.html: три тумблера внешнего вида',
  ['visual-day-phase', 'visual-live-glass', 'visual-haptics'].every((id) => indexHtml.includes(`id="${id}"`)),
);
check('index.html: строка статуса фазы', indexHtml.includes('id="day-phase-status"'));
check(
  'index.html: чипсы предпросмотра Авто · Рассвет · День · Закат · Ночь',
  ['auto', 'dawn', 'day', 'dusk', 'night'].every((phase) => indexHtml.includes(`data-day-phase="${phase}"`)),
);
check('index.html: статус датчика наклона под тумблером', indexHtml.includes('id="visual-live-glass-status"'));
check(
  'weather.js: daily=sunrise,sunset при timezone=auto',
  weatherSource.includes('sunrise,sunset') && weatherSource.includes("timezone: 'auto'"),
);
check(
  'weather.js: sunrise/sunset/isDay попадают в кэш',
  weatherSource.includes('sunrise: pickSunTime(daily.sunrise)')
    && weatherSource.includes('sunset: pickSunTime(daily.sunset)')
    && weatherSource.includes('isDay,'),
);
check('state.js: экшен setVisualSettings', stateSource.includes('export function setVisualSettings'));
check(
  'state.js: предпросмотр dayPhaseOverride + DAY_PHASE_OVERRIDES',
  stateSource.includes("export const DAY_PHASE_OVERRIDES = ['auto', 'dawn', 'day', 'dusk', 'night']")
    && stateSource.includes('dayPhaseOverride'),
);
check(
  'main.js: запуск живого стекла и haptics',
  mainSource.includes('initGyroGlass()') && mainSource.includes("triggerHaptic(button.classList.contains('dock__orb') ? 'medium' : 'light')"),
);
check('main.js: без принудительного reflow при переключении вкладок', !mainSource.includes('offsetWidth'));
check('main.js: класс view--entering удалён', !mainSource.includes('view--entering'));
check(
  'main.js: чипсы фазы применяют dayPhaseOverride',
  mainSource.includes('dayPhaseOverride: next') && mainSource.includes('DAY_PHASE_OVERRIDES.includes(next)'),
);
check(
  'main.js: подпись статуса датчика наклона',
  mainSource.includes('Датчик наклона: активен') && mainSource.includes('Датчик наклона: выключен'),
);
check('main.js: тяжёлый отклик старта диктовки', mainSource.includes("triggerHaptic('heavy')"));

/* ===== Тест 6.1: тумблер «Атмосфера времени суток» ===== */

console.log('\nТест 6.1 — мгновенная реакция тумблера «Атмосфера времени суток»');

// Минимальная DOM-заглушка: нужны только <html>.dataset, <html>.style и события
const phaseStyle = {};
const fakeRoot = {
  dataset: {},
  style: {
    setProperty(name, value) {
      phaseStyle[name] = String(value);
    },
  },
};
globalThis.document.documentElement = fakeRoot;
globalThis.window.addEventListener = () => {};
globalThis.window.removeEventListener = () => {};

// Мягкий таймер фазы — 5 минут: подменяем, иначе Node не завершит процесс
const realSetInterval = globalThis.setInterval;
const realClearInterval = globalThis.clearInterval;
let phaseIntervalCalls = 0;
globalThis.setInterval = () => {
  phaseIntervalCalls += 1;
  return 1;
};
globalThis.clearInterval = () => {};

storage.delete('aero_weather_cache_v1');
state.setVisualSettings({ dayPhaseEnabled: true });
seasons.initDayPhase();

check(
  'включено: data-day-phase равен вычисленной фазе',
  fakeRoot.dataset.dayPhase === seasons.computeDayPhase()
    && seasons.DAY_PHASES.includes(fakeRoot.dataset.dayPhase),
  String(fakeRoot.dataset.dayPhase),
);
check(
  'включено: фаза записана в <html> без перезагрузки',
  seasons.getDayPhase() === fakeRoot.dataset.dayPhase,
  String(seasons.getDayPhase()),
);
check('мягкий таймер фазы поставлен один раз', phaseIntervalCalls === 1, String(phaseIntervalCalls));

state.setVisualSettings({ dayPhaseEnabled: false });
check(
  'выключено: data-day-phase мгновенно становится off',
  fakeRoot.dataset.dayPhase === 'off',
  String(fakeRoot.dataset.dayPhase),
);
check('выключено: getDayPhase() = off', seasons.getDayPhase() === seasons.DAY_PHASE_OFF);

state.setVisualSettings({ dayPhaseEnabled: true });
check(
  'включено снова: мгновенно возвращается вычисленная фаза',
  fakeRoot.dataset.dayPhase === seasons.computeDayPhase() && fakeRoot.dataset.dayPhase !== 'off',
  String(fakeRoot.dataset.dayPhase),
);
check(
  'ночная фаза доступна как значение data-day-phase',
  ['dawn', 'day', 'dusk', 'night'].includes(fakeRoot.dataset.dayPhase),
  String(fakeRoot.dataset.dayPhase),
);

// Ручной предпросмотр: чипсы «Рассвет / День / Закат / Ночь» ставят фазу сразу
for (const phase of seasons.DAY_PHASES) {
  state.setVisualSettings({ dayPhaseOverride: phase });
  check(
    `предпросмотр ${phase} применяется мгновенно`,
    fakeRoot.dataset.dayPhase === phase,
    String(fakeRoot.dataset.dayPhase),
  );
}

state.setVisualSettings({ dayPhaseEnabled: false });
check(
  'выключено при активном предпросмотре: всё равно off',
  fakeRoot.dataset.dayPhase === 'off',
  String(fakeRoot.dataset.dayPhase),
);

state.setVisualSettings({ dayPhaseEnabled: true, dayPhaseOverride: 'auto' });
check(
  'auto: возвращается вычисленная фаза',
  fakeRoot.dataset.dayPhase === seasons.computeDayPhase(),
  String(fakeRoot.dataset.dayPhase),
);
check(
  'неизвестный предпросмотр нормализуется в auto',
  state.setVisualSettings({ dayPhaseOverride: 'полдень' }).dayPhaseOverride === 'auto',
  String(state.getState().dayPhaseOverride),
);

globalThis.setInterval = realSetInterval;
globalThis.clearInterval = realClearInterval;

/* ===== Тест 6.2: «живое стекло» — калибровка и GPU-смещения ===== */

console.log('\nТест 6.2 — живое стекло: автокалибровка хвата и смещения бликов');

check('initGyroGlass с DOM → true', gyro.initGyroGlass() === true);
check(
  'html[data-live-glass="on"] при включённом эффекте',
  fakeRoot.dataset.liveGlass === 'on',
  String(fakeRoot.dataset.liveGlass),
);

// Автокалибровка: базовый угол хвата 60°/55°. Диапазон ±18°, поэтому наклон
// на 15° даёт 0.833 (а не залипание в 1.0, как у прежних «абсолютных» формул).
const TILT_FULL = gyro.TILT_RANGE;
check('диапазон чувствительности ±18°', TILT_FULL === 18, String(TILT_FULL));
check(
  'gyro-glass.js: мягкий возврат базы BASE_FOLLOW = 0.008',
  readText('src/js/gyro-glass.js').includes('const BASE_FOLLOW = 0.008'),
);

const handTilt = gyro.computeTiltFromAngles(75, 55, 60, 55);
check(
  'наклон из хвата: beta 60 → 75 даёт плавные +0.833 (а не залипание в 1.0)',
  Math.abs(handTilt.y - 15 / TILT_FULL) < 0.001 && Math.abs(handTilt.x) < 0.001,
  JSON.stringify(handTilt),
);

const gripTilt = gyro.computeTiltFromAngles(60, 70, 60, 55);
check(
  'наклон из хвата: gamma 55 → 70 даёт +0.833 (раньше gamma/30 давало 1.0)',
  Math.abs(gripTilt.x - 15 / TILT_FULL) < 0.001 && Math.abs(gripTilt.y) < 0.001,
  JSON.stringify(gripTilt),
);

check(
  'дельта больше ±18° ограничена −1..1',
  gyro.computeTiltFromAngles(200, 200, 60, 55).y === 1
    && gyro.computeTiltFromAngles(-200, -200, 60, 55).x === -1,
  JSON.stringify(gyro.computeTiltFromAngles(200, 200, 60, 55)),
);

const glassAfterInit = gyro.getGlassDebugState();
check(
  'старт: все смещения нулевые',
  glassAfterInit.shiftX === 0 && glassAfterInit.shiftY === 0 && glassAfterInit.orbShiftX === 0,
  JSON.stringify({ x: glassAfterInit.shiftX, y: glassAfterInit.shiftY }),
);
check('старт: датчик ждёт первого события', glassAfterInit.status === 'waiting', glassAfterInit.status);

const writesBefore = glassAfterInit.writes;
gyro.applyGlassVars(0.5, -0.5);
check(
  'applyGlassVars двигает блики: панели ±32.5/±22.5px, сфера ±9/±7px',
  phaseStyle['--glass-shift-x'] === `${gyro.CARD_MAX_SHIFT_X * 0.5}px`
    && phaseStyle['--glass-shift-y'] === `${gyro.CARD_MAX_SHIFT_Y * -0.5}px`
    && phaseStyle['--orb-shift-x'] === `${gyro.ORB_MAX_SHIFT_X * 0.5}px`
    && phaseStyle['--orb-shift-y'] === `${gyro.ORB_MAX_SHIFT_Y * -0.5}px`,
  JSON.stringify({
    panel: [phaseStyle['--glass-shift-x'], phaseStyle['--glass-shift-y']],
    orb: [phaseStyle['--orb-shift-x'], phaseStyle['--orb-shift-y']],
  }),
);

const writesAfterMove = gyro.getGlassDebugState().writes;
gyro.applyGlassVars(0.5, -0.5);
check(
  'повторный кадр с тем же смещением не трогает DOM',
  gyro.getGlassDebugState().writes === writesAfterMove && writesAfterMove === writesBefore + 1,
  `${writesBefore} → ${writesAfterMove} → ${gyro.getGlassDebugState().writes}`,
);

gyro.applyGlassVars(42, -42);
check(
  'смещения ограничены: панели ±65/±45px, сфера ±18/±14px',
  phaseStyle['--glass-shift-x'] === `${gyro.CARD_MAX_SHIFT_X}px`
    && phaseStyle['--glass-shift-y'] === `${gyro.CARD_MAX_SHIFT_Y * -1}px`
    && phaseStyle['--orb-shift-x'] === `${gyro.ORB_MAX_SHIFT_X}px`
    && phaseStyle['--orb-shift-y'] === `${gyro.ORB_MAX_SHIFT_Y * -1}px`,
  JSON.stringify({
    panel: [phaseStyle['--glass-shift-x'], phaseStyle['--glass-shift-y']],
    orb: [phaseStyle['--orb-shift-x'], phaseStyle['--orb-shift-y']],
  }),
);
check(
  'амплитуда панелей достаточная: по X ±65px, по Y ±45px',
  gyro.CARD_MAX_SHIFT_X === 65 && gyro.CARD_MAX_SHIFT_Y === 45,
  JSON.stringify({ x: gyro.CARD_MAX_SHIFT_X, y: gyro.CARD_MAX_SHIFT_Y }),
);

// Тумблер «Живое стекло» выключен: слушатели сняты, переменные в 0px
state.setVisualSettings({ liveGlassEnabled: false });
check(
  'выключение: --glass-shift и --orb-shift сброшены в 0px',
  ['--glass-shift-x', '--glass-shift-y', '--orb-shift-x', '--orb-shift-y']
    .every((name) => phaseStyle[name] === '0px'),
  JSON.stringify(phaseStyle),
);
check(
  'выключение: html[data-live-glass="off"]',
  fakeRoot.dataset.liveGlass === 'off',
  String(fakeRoot.dataset.liveGlass),
);
check(
  'выключение: слушатели датчика сняты',
  gyro.getGlassDebugState().hasOrientationListeners === false
    && gyro.getGlassDebugState().hasPointerListeners === false,
);
check('выключение: статус off', gyro.getGlassStatus() === 'off', gyro.getGlassStatus());

state.setVisualSettings({ liveGlassEnabled: true });
check(
  'включение обратно: слушатели вернулись и датчик ждёт наклона',
  gyro.getGlassDebugState().hasOrientationListeners === true && gyro.getGlassStatus() === 'waiting',
  gyro.getGlassStatus(),
);

check('stopGyroGlass с DOM → true', gyro.stopGyroGlass() === true);
check(
  'остановка возвращает смещения в 0px',
  phaseStyle['--glass-shift-x'] === '0px' && phaseStyle['--orb-shift-y'] === '0px',
  JSON.stringify({ x: phaseStyle['--glass-shift-x'], y: phaseStyle['--orb-shift-y'] }),
);

/* ===== Тест 7: нативный плагин AeroHaptics ===== */

console.log('\nТест 7 — AeroHapticsPlugin.java и регистрация в MainActivity');

const pluginRelative = 'android/app/src/main/java/com/aerocalendar/app/AeroHapticsPlugin.java';
const pluginExists = existsSync(join(root, pluginRelative));
check('AeroHapticsPlugin.java существует', pluginExists);

const pluginSource = pluginExists ? readText(pluginRelative) : '';
const activitySource = readText('android/app/src/main/java/com/aerocalendar/app/MainActivity.java');
const manifestSource = readText('android/app/src/main/AndroidManifest.xml');

check('плагин: пакет com.aerocalendar.app', pluginSource.startsWith('package com.aerocalendar.app;'));
check('плагин: @CapacitorPlugin(name = "AeroHaptics")', pluginSource.includes('@CapacitorPlugin(name = "AeroHaptics")'));
check(
  'плагин: @PluginMethod impact(PluginCall call)',
  pluginSource.includes('@PluginMethod') && pluginSource.includes('public void impact(PluginCall call)'),
);
check(
  'плагин: performHapticFeedback строго на UI-потоке',
  pluginSource.includes('runOnUiThread') && pluginSource.includes('performHapticFeedback('),
);
check(
  'плагин: флаг FLAG_IGNORE_VIEW_SETTING',
  pluginSource.includes('HapticFeedbackConstants.FLAG_IGNORE_VIEW_SETTING'),
);
check(
  'плагин: стили CLOCK_TICK / KEYBOARD_TAP / CONTEXT_CLICK / VIRTUAL_KEY / LONG_PRESS',
  ['CLOCK_TICK', 'KEYBOARD_TAP', 'CONTEXT_CLICK', 'VIRTUAL_KEY', 'LONG_PRESS']
    .every((constant) => pluginSource.includes(`HapticFeedbackConstants.${constant}`)),
);
check('плагин: отклик на WebView', pluginSource.includes('getBridge().getWebView()'));
check('плагин: возвращает { ok: true }', pluginSource.includes('result.put("ok", true)'));
check('плагин: сбалансированные скобки', javaBracesBalanced(pluginSource));

check(
  'activity: registerPlugin(AeroHapticsPlugin.class)',
  activitySource.includes('registerPlugin(AeroHapticsPlugin.class)'),
);
check(
  'activity: регистрация до super.onCreate(savedInstanceState)',
  activitySource.indexOf('registerPlugin(AeroHapticsPlugin.class)') >= 0
    && activitySource.indexOf('registerPlugin(AeroHapticsPlugin.class)')
      < activitySource.indexOf('super.onCreate(savedInstanceState)'),
);
check(
  'manifest: разрешение VIBRATE не требуется',
  !manifestSource.includes('android.permission.VIBRATE'),
);

/* ===== Итог ===== */

console.log(`\nИтого: ${passed} успешно, ${failed} провалено`);
if (failed > 0) process.exitCode = 1;



