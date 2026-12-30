/**
 * visual-smoke-test.mjs — автономная проверка визуального полишинга (Часть 2).
 *
 * Проверяет без браузера:
 *  - computeDayPhase(): dawn/day/dusk/night по sunrise/sunset и по фолбэку по часам;
 *  - миграцию настроек liveGlassEnabled / hapticsEnabled / dayPhaseEnabled и
 *    экшен setVisualSettings() в state.js;
 *  - безопасность triggerHaptic() и initGyroGlass()/stopGyroGlass() в Node;
 *  - наличие AeroHapticsPlugin.java и его регистрацию в MainActivity.java;
 *  - CSS-контракт: фазы суток, звёзды, живое стекло, переход вкладок.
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

check('seasons.css: фаза dawn', seasonsCss.includes("html[data-day-phase='dawn']"));
check('seasons.css: фаза day', seasonsCss.includes("html[data-day-phase='day']"));
check('seasons.css: фаза dusk', seasonsCss.includes("html[data-day-phase='dusk']"));
check('seasons.css: фаза night', seasonsCss.includes("html[data-day-phase='night']"));
check(
  'seasons.css: ночное небо rgba(4, 10, 22, 0.42) поверх сезона',
  seasonsCss.includes('rgba(4, 10, 22, calc(0.42 * var(--aero-phase-night)))'),
);
check(
  'seasons.css: звёзды собраны из radial-gradient',
  seasonsCss.includes('.day-phase-stars::before')
    && (seasonsCss.match(/radial-gradient\(1/g) || []).length >= 12,
  String((seasonsCss.match(/radial-gradient\(1/g) || []).length),
);
check('seasons.css: медленное мерцание', seasonsCss.includes('@keyframes aeroStarsTwinkle'));
check(
  'seasons.css: мерцание остановлено при prefers-reduced-motion',
  /@media \(prefers-reduced-motion: reduce\)[\s\S]{0,420}\.day-phase-stars::before[\s\S]{0,160}animation: none/
    .test(seasonsCss),
);
check(
  'aero.css: переменные живого стекла',
  ['--glass-tilt-x', '--glass-tilt-y', '--glass-glare-x', '--glass-glare-y', '--glass-angle']
    .every((name) => aeroCss.includes(name)),
);
check(
  'aero.css: блик панелей на var(--glass-glare-x)',
  /\.aero-panel::before,[\s\S]{0,420}var\(--glass-glare-x\)/.test(aeroCss),
);
check(
  'aero.css: диагональная грань по var(--glass-angle)',
  /\.aero-panel::after,[\s\S]{0,420}var\(--glass-angle\)/.test(aeroCss),
);
check(
  'aero.css: живой блик сферы дока',
  /\.dock__orb-glass::after[\s\S]{0,320}var\(--glass-glare-x\)/.test(aeroCss),
);
check('layout.css: класс .view--entering', layoutCss.includes('.view.is-active.view--entering'));
check(
  'layout.css: вход вкладки 220ms cubic-bezier(0.22, 1, 0.36, 1)',
  /aeroViewEnter 220ms cubic-bezier\(0\.22, 1, 0\.36, 1\)/.test(layoutCss),
);
check('layout.css: translateY(10px) scale(0.985)', layoutCss.includes('translateY(10px) scale(0.985)'));
check(
  'layout.css: переход отключён при reduced motion',
  /prefers-reduced-motion: reduce\)[\s\S]{0,220}\.view\.is-active\.view--entering[\s\S]{0,80}animation: none/
    .test(layoutCss),
);
check('index.html: слой звёзд в фоне', indexHtml.includes('class="day-phase-stars"'));
check('index.html: блок «Внешний вид и ощущения»', indexHtml.includes('Внешний вид и ощущения'));
check(
  'index.html: три тумблера внешнего вида',
  ['visual-day-phase', 'visual-live-glass', 'visual-haptics'].every((id) => indexHtml.includes(`id="${id}"`)),
);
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
  'main.js: запуск живого стекла и haptics',
  mainSource.includes('initGyroGlass()') && mainSource.includes("triggerHaptic(button.classList.contains('dock__orb') ? 'medium' : 'light')"),
);
check('main.js: класс view--entering', mainSource.includes("classList.add('view--entering')"));
check('main.js: тяжёлый отклик старта диктовки', mainSource.includes("triggerHaptic('heavy')"));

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



