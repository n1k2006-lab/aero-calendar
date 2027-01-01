/**
 * widget-smoke-test.mjs — автономная проверка моста нативного Aero-виджета.
 *
 * Проверяет:
 *  - buildWidgetSnapshot(): отбор задач на сегодня и 3 дня вперёд, сортировку,
 *    отсечение вчерашних и далёких событий, форматирование температуры;
 *  - дедупликацию updateSnapshot() и обработку consumePendingAction() → 'voice'
 *    через мок Capacitor.Plugins.AeroWidget;
 *  - стиль прозрачности виджета (Часть 3): widgetStyle в снимке (glass/solid/floating),
 *    force-синхронизацию, drawable-ресурсы стилей и обработку в AeroWidgetProvider;
 *  - наличие и базовую XML-валидность всех нативных Android-файлов виджета;
 *  - статический валидатор RemoteViews (Тест 11): белый список тегов @RemoteView,
 *    отсутствие ?attr/ и AppCompat-стилей, соответствие типов View вызовам
 *    setImageViewResource / setTextViewText в AeroWidgetProvider.
 *
 * Запуск: npm run test:widget (node scripts/widget-smoke-test.mjs)
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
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
const bridge = await import('../src/js/widget-bridge.js');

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

const flush = async (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
const clearEvents = () => state.getState().events.slice().forEach((event) => state.removeEvent(event.id));
const clearAlarms = () => state.getState().alarms.slice().forEach((alarm) => state.removeAlarm(alarm.id));

/* ===== Тест 1: снимок задач ===== */

console.log('\nТест 1 — buildWidgetSnapshot(): задачи, сортировка и отсечение');

const NOW = new Date(2026, 11, 30, 12, 0, 0);
const dayIso = (offset) => state.formatISODate(new Date(2026, 11, 30 + offset, 12, 0, 0));

state.resetState();
clearEvents();
clearAlarms();
storage.delete('aero_weather_cache_v1');

state.addEvent({ title: 'Сегодня ранняя', date: dayIso(0), time: '09:00', type: 'event' });
state.addEvent({ title: 'Сегодня поздняя', date: dayIso(0), time: '15:00', type: 'reminder' });
state.addEvent({ title: 'Завтра', date: dayIso(1), time: '08:00', type: 'event' });
state.addEvent({ title: 'Через пять дней', date: dayIso(5), time: '10:00', type: 'event' });
state.addEvent({ title: 'Вчера', date: dayIso(-1), time: '10:00', type: 'event' });
state.addEvent({ title: 'Уже выполнено', date: dayIso(0), time: '11:00', type: 'event', completed: true });

const weather = { city: 'Москва', current: { temp: -2.6, code: 73, isDay: true, wind: 3 }, daily: [] };
const snapshot = bridge.buildWidgetSnapshot(state.getState(), weather, NOW);
const titles = snapshot.tasks.map((task) => task.title);

check('снимок: todayIso по переданной дате', snapshot.todayIso === '2026-12-30', snapshot.todayIso);
check('снимок: вчера и +5 дней отсекаются', snapshot.tasks.length === 3, JSON.stringify(titles));
check(
  'снимок: сегодня идут первыми по времени',
  titles.join('|') === 'Сегодня ранняя|Сегодня поздняя|Завтра',
  titles.join('|'),
);
check(
  'снимок: поля задачи date/time/title/category',
  snapshot.tasks[0].date === '2026-12-30'
    && snapshot.tasks[0].time === '09:00'
    && snapshot.tasks[0].title === 'Сегодня ранняя'
    && snapshot.tasks[0].category === 'event',
  JSON.stringify(snapshot.tasks[0]),
);
check('снимок: напоминание помечено category=reminder', snapshot.tasks[1].category === 'reminder', snapshot.tasks[1].category);
check('снимок: выполненные задачи не попадают', !titles.includes('Уже выполнено'), JSON.stringify(titles));
check('снимок: город из погоды', snapshot.city === 'Москва', snapshot.city);
check('снимок: weatherCode из погоды', snapshot.weatherCode === 73, String(snapshot.weatherCode));
check('снимок: isDay из погоды', snapshot.isDay === true, String(snapshot.isDay));
check('снимок: сезон из состояния', snapshot.season === state.getState().seasonMode, snapshot.season);
check('снимок: updatedAt — время переданной даты', snapshot.updatedAt === NOW.getTime(), String(snapshot.updatedAt));

/* ===== Тест 2: температура и погодная иконка ===== */

console.log('\nТест 2 — температура и эмодзи погоды');

check('температура -2.6 → «-3°»', snapshot.tempText === '-3°', snapshot.tempText);

const warm = bridge.buildWidgetSnapshot(state.getState(), { city: 'Сочи', current: { temp: 14.2, code: 0, isDay: true } }, NOW);
check('температура +14.2 → «14°»', warm.tempText === '14°', warm.tempText);
check('ясно днём → ☀️', warm.weatherEmoji === '☀️', warm.weatherEmoji);

const night = bridge.buildWidgetSnapshot(state.getState(), { city: 'Сочи', current: { temp: 3, code: 0, isDay: false } }, NOW);
check('ясно ночью → 🌙', night.weatherEmoji === '🌙', night.weatherEmoji);
check('снег (код 73) → ❄️', snapshot.weatherEmoji === '❄️', snapshot.weatherEmoji);
check('описание погоды заполнено', typeof snapshot.weatherDesc === 'string' && snapshot.weatherDesc.length > 0, snapshot.weatherDesc);

const noWeather = bridge.buildWidgetSnapshot(state.getState(), null, NOW);
check('без погоды → «--°»', noWeather.tempText === '--°', noWeather.tempText);
check('без погоды нет эмодзи и описания', noWeather.weatherEmoji === '' && noWeather.weatherDesc === '', JSON.stringify(noWeather));
check('formatWidgetTemp(null) → «--°»', bridge.formatWidgetTemp(null) === '--°');
check('formatWidgetTemp(-2.6) → «-3°»', bridge.formatWidgetTemp(-2.6) === '-3°');
check('formatWidgetTemp(14.2) → «14°»', bridge.formatWidgetTemp('14.2') === '14°');

/* ===== Тест 2.1: короткий город, WMO-код и день/ночь ===== */

console.log('\nТест 2.1 — weatherCode, isDay и короткий город для виджета');

const gomel = bridge.buildWidgetSnapshot(
  state.getState(),
  { city: 'Гомель, Gomelskaya Oblast', current: { temp: 4.4, code: 61, isDay: true } },
  NOW,
);
check('город обрезан до «Гомель»', gomel.city === 'Гомель', gomel.city);
check('weatherCode 61 для дождя', gomel.weatherCode === 61, String(gomel.weatherCode));
check('isDay=true из погоды', gomel.isDay === true, String(gomel.isDay));
check('температура 4.4 → «4°»', gomel.tempText === '4°', gomel.tempText);
check(
  'shortenWidgetCity("Гомель, Gomelskaya Oblast")',
  bridge.shortenWidgetCity('Гомель, Gomelskaya Oblast') === 'Гомель',
);
check('shortenWidgetCity("Минск") без запятой', bridge.shortenWidgetCity('Минск') === 'Минск');
check('shortenWidgetCity(null) → пусто', bridge.shortenWidgetCity(null) === '');

const nightByHour = bridge.buildWidgetSnapshot(
  state.getState(),
  { city: 'Сочи', current: { temp: 1, code: 0 } },
  new Date(2026, 11, 30, 23, 10, 0),
);
check('без isDay в 23:10 → ночь', nightByHour.isDay === false, String(nightByHour.isDay));

const dayByHour = bridge.buildWidgetSnapshot(
  state.getState(),
  { city: 'Сочи', current: { temp: 9, code: 2 } },
  new Date(2026, 11, 30, 8, 0, 0),
);
check('без isDay в 08:00 → день', dayByHour.isDay === true, String(dayByHour.isDay));
check('is_day = 0 → ночь', bridge.widgetIsDay({ current: { is_day: 0 } }) === false);
check('is_day = 1 → день', bridge.widgetIsDay({ current: { is_day: 1 } }) === true);
check('без погоды weatherCode = -1', noWeather.weatherCode === -1, String(noWeather.weatherCode));

/* ===== Тест 3: будильник при пустом дне ===== */

console.log('\nТест 3 — будильник вместо событий, если день пустой');

clearEvents();
clearAlarms();
state.addAlarm({ time: '18:30', label: 'Тренировка', days: [], date: null, melody: 'crystal' });

const alarmSnapshot = bridge.buildWidgetSnapshot(state.getState(), weather, NOW);
check('будильник попал в задачи', alarmSnapshot.tasks.length === 1, JSON.stringify(alarmSnapshot.tasks));
check('будильник помечен category=alarm', alarmSnapshot.tasks[0]?.category === 'alarm', alarmSnapshot.tasks[0]?.category);
check('время будильника сохранено', alarmSnapshot.tasks[0]?.time === '18:30', alarmSnapshot.tasks[0]?.time);
check('название будильника в title', alarmSnapshot.tasks[0]?.title === 'Тренировка', alarmSnapshot.tasks[0]?.title);

/* ===== Тест 4: мок Capacitor.Plugins.AeroWidget ===== */

console.log('\nТест 4 — дедупликация снимка и consumePendingAction() → voice');

const updateCalls = [];
const receivedActions = [];
let widgetListener = null;
let consumeCalls = 0;

globalThis.Capacitor = {
  isNativePlatform: () => true,
  Plugins: {
    AeroWidget: {
      updateSnapshot: async ({ snapshot }) => {
        updateCalls.push(snapshot);
        return { ok: true };
      },
      consumePendingAction: async () => {
        consumeCalls += 1;
        return { action: 'voice' };
      },
      addListener: async (event, callback) => {
        if (event === 'widgetAction') widgetListener = callback;
        return { remove() {} };
      },
    },
  },
};

bridge.initWidgetBridge({ onAction: (action) => receivedActions.push(action) });
await flush();
await flush();

check('снимок ушёл в натив при старте', updateCalls.length === 1, String(updateCalls.length));
check('consumePendingAction → voice', receivedActions[0] === 'voice', JSON.stringify(receivedActions));
check('consumePendingAction вызван один раз', consumeCalls === 1, String(consumeCalls));

// Тёплый клик по телу виджета: событие widgetAction и очистка отложенного действия
const consumeBeforeWarm = consumeCalls;
widgetListener?.({ action: 'calendar' });
await flush();

check('тёплый клик → calendar', receivedActions.includes('calendar'), JSON.stringify(receivedActions));
check('тёплый клик очищает pending', consumeCalls > consumeBeforeWarm, String(consumeCalls));

const actionsAfterWarm = receivedActions.length;
widgetListener?.({ action: 'calendar' });
await flush();

check('повторный клик не дублируется', receivedActions.length === actionsAfterWarm, String(receivedActions.length));

let parsedPayload = null;
try {
  parsedPayload = JSON.parse(updateCalls[0] ?? '{}');
} catch (error) {
  parsedPayload = null;
}
check(
  'снимок — валидный JSON с tasks и tempText',
  Boolean(parsedPayload) && Array.isArray(parsedPayload.tasks) && typeof parsedPayload.tempText === 'string',
  String(updateCalls[0]).slice(0, 120),
);

const firstPayload = updateCalls[0];
const repeat = await bridge.syncWidgetSnapshot();
await bridge.syncWidgetSnapshot();

check('дедупликация: одинаковый снимок не отправляется', updateCalls.length === 1, String(updateCalls.length));
check('syncWidgetSnapshot() сообщает skipped', repeat.skipped === true, JSON.stringify(repeat));

state.addEvent({ title: 'Новая задача', date: state.todayISO(), time: '19:00', type: 'event' });
await bridge.syncWidgetSnapshot();

check('после изменения состояния — новый снимок', updateCalls.length === 2, String(updateCalls.length));
check('новый снимок отличается от прежнего', updateCalls[1] !== firstPayload);

await flush(320);
check('debounce-подписка не дублирует снимок', updateCalls.length === 2, String(updateCalls.length));

delete globalThis.Capacitor;

/* ===== Тест 5: нативные файлы Android ===== */

console.log('\nТест 5 — нативные ресурсы, провайдер, плагин и манифест');

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const resDir = join(root, 'android', 'app', 'src', 'main', 'res');
const javaDir = join(root, 'android', 'app', 'src', 'main', 'java', 'com', 'aerocalendar', 'app');

const files = {
  info: join(resDir, 'xml', 'aero_widget_info.xml'),
  compact: join(resDir, 'layout', 'widget_aero_compact.xml'),
  medium: join(resDir, 'layout', 'widget_aero_medium.xml'),
  large: join(resDir, 'layout', 'widget_aero_large.xml'),
  bg: join(resDir, 'drawable', 'widget_aero_bg.xml'),
  bgSun: join(resDir, 'drawable', 'widget_aero_bg_sun.xml'),
  bgRain: join(resDir, 'drawable', 'widget_aero_bg_rain.xml'),
  bgSnow: join(resDir, 'drawable', 'widget_aero_bg_snow.xml'),
  orb: join(resDir, 'drawable', 'widget_mic_orb.xml'),
  chip: join(resDir, 'drawable', 'widget_task_chip.xml'),
  mic: join(resDir, 'drawable', 'ic_widget_mic.xml'),
  strings: join(resDir, 'values', 'strings.xml'),
  manifest: join(root, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'),
  provider: join(javaDir, 'AeroWidgetProvider.java'),
  plugin: join(javaDir, 'AeroWidgetPlugin.java'),
  activity: join(javaDir, 'MainActivity.java'),
};

/** Читает файл и проверяет базовую XML-корректность (баланс тегов). */
function readXml(path) {
  if (!existsSync(path)) return { ok: false, text: '', error: 'файл не найден' };

  const raw = readFileSync(path, 'utf8');
  if (!raw.trimStart().startsWith('<?xml')) return { ok: false, text: raw, error: 'нет XML-декларации' };

  const clean = raw
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!DOCTYPE[\s\S]*?>/g, '');

  const tagRe = /<\s*(\/?)\s*([A-Za-z0-9:_-]+)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)\s*>/g;
  const stack = [];
  let count = 0;
  let match = tagRe.exec(clean);

  while (match !== null) {
    count += 1;
    const closing = match[1] === '/';
    const name = match[2];
    const selfClosing = match[4] === '/';

    if (closing) {
      const open = stack.pop();
      if (open !== name) return { ok: false, text: raw, error: `</${name}> не закрывает <${open}>` };
    } else if (!selfClosing) {
      stack.push(name);
    }

    match = tagRe.exec(clean);
  }

  if (!count) return { ok: false, text: raw, error: 'нет тегов' };
  if (stack.length) return { ok: false, text: raw, error: `не закрыт <${stack[stack.length - 1]}>` };

  return { ok: true, text: raw, error: '' };
}

const WX_KINDS = ['sun', 'moon', 'partly', 'cloud', 'rain', 'snow', 'storm'];
const WX_FRAMES = WX_KINDS.flatMap((kind) => [1, 2, 3].map((frame) => `ic_wx_${kind}_${frame}`));
const BG_VARIANTS = ['widget_aero_bg', 'widget_aero_bg_sun', 'widget_aero_bg_rain', 'widget_aero_bg_snow'];

const xmlFiles = ['info', 'compact', 'medium', 'large', 'strings', 'manifest'];

xmlFiles.forEach((key) => {
  const status = readXml(files[key]);
  check(`XML ${key}: файл есть и корректен`, status.ok, status.error);
});

['bg', 'orb', 'chip', 'mic'].forEach((key) => {
  const status = readXml(files[key]);
  check(`XML ${key}: файл есть и корректен`, status.ok, status.error);
});

check('погодных кадров ровно 21 (7 состояний × 3 кадра)', WX_FRAMES.length === 21, String(WX_FRAMES.length));

WX_FRAMES.forEach((name) => {
  const status = readXml(join(resDir, 'drawable', `${name}.xml`));
  check(
    `кадр ${name}: валидный цветной VectorDrawable 48×48`,
    status.ok
      && status.text.includes('<vector')
      && /android:width="48dp"/.test(status.text)
      && /android:height="48dp"/.test(status.text)
      && /android:viewportWidth="48"/.test(status.text)
      && /android:viewportHeight="48"/.test(status.text)
      && /android:fillColor="#[0-9A-Fa-f]{6,8}"/.test(status.text),
    status.error,
  );
});

BG_VARIANTS.forEach((name) => {
  const status = readXml(join(resDir, 'drawable', `${name}.xml`));
  check(
    `фон ${name}: валидный Aero Glass layer-list с белой рамкой`,
    status.ok
      && status.text.includes('<layer-list')
      && /android:color="#4DFFFFFF"/.test(status.text)
      && /android:radius="24dp"/.test(status.text),
    status.error,
  );
});

['provider', 'plugin', 'activity'].forEach((key) => {
  check(`Java ${key}: файл существует`, existsSync(files[key]));
});

/** Грубая проверка структуры Java-файла: баланс фигурных скобок вне строк/комментариев. */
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

['provider', 'plugin', 'activity'].forEach((key) => {
  const source = readFileSync(files[key], 'utf8');
  check(`Java ${key}: сбалансированные скобки`, javaBracesBalanced(source));
  check(`Java ${key}: пакет com.aerocalendar.app`, source.startsWith('package com.aerocalendar.app;'));
});

/* ===== Тест 6: содержимое ресурсов и нативного кода ===== */

console.log('\nТест 6 — содержимое ресурсов, провайдера, плагина и манифеста');

const info = readXml(files.info).text;
const compact = readXml(files.compact).text;
const medium = readXml(files.medium).text;
const large = readXml(files.large).text;
const bg = readXml(files.bg).text;
const orb = readXml(files.orb).text;
const chip = readXml(files.chip).text;
const mic = readXml(files.mic).text;
const strings = readXml(files.strings).text;
const manifest = readXml(files.manifest).text;
const provider = readFileSync(files.provider, 'utf8');
const plugin = readFileSync(files.plugin, 'utf8');
const activity = readFileSync(files.activity, 'utf8');

check('info: minWidth 250dp (4 колонки, 7 плиток без обрезки)', /android:minWidth="250dp"/.test(info));
check('info: minHeight 110dp — основной макет 4×2', /android:minHeight="110dp"/.test(info));
check('info: minResize 180×60dp', /android:minResizeWidth="180dp"/.test(info) && /android:minResizeHeight="60dp"/.test(info));
check('info: targetCell 4×2', /android:targetCellWidth="4"/.test(info) && /android:targetCellHeight="2"/.test(info));
check('info: resizeMode horizontal|vertical', /android:resizeMode="horizontal\|vertical"/.test(info));
check('info: updatePeriodMillis 1800000', /android:updatePeriodMillis="1800000"/.test(info));
check('info: widgetCategory home_screen', /android:widgetCategory="home_screen"/.test(info));
check('info: initialLayout — medium', /android:initialLayout="@layout\/widget_aero_medium"/.test(info));
check('info: описание виджета из строк', /android:description="@string\/aero_widget_description"/.test(info));

/* --- Hero-зона: крупные часы TextClock и живая погода в ViewFlipper --- */

const layoutBody = { compact, medium, large };

const flipperCore = (layout) => /android:id="@\+id\/widget_weather_flipper"/.test(layout)
  && /android:autoStart="true"/.test(layout)
  && /android:flipInterval="850"/.test(layout)
  && ['widget_weather_f1', 'widget_weather_f2', 'widget_weather_f3'].every((id) => layout.includes(`@+id/${id}`))
  && (layout.match(/android:scaleType="fitCenter"/g) || []).length >= 3;

const noFlipAnimations = (layout) => !/android:(in|out)Animation/.test(layout);

['compact', 'medium', 'large'].forEach((key) => {
  const layout = layoutBody[key];
  check(
    `${key}: TextClock с форматами HH:mm`,
    /<TextClock[\s\S]{0,1200}android:format24Hour="HH:mm"/.test(layout)
      && /<TextClock[\s\S]{0,1200}android:format12Hour="HH:mm"/.test(layout),
  );
  check(
    `${key}: ViewFlipper на 3 кадра без inAnimation/outAnimation`,
    flipperCore(layout) && noFlipAnimations(layout),
  );
  check(
    `${key}: шапка и микрофон на месте`,
    layout.includes('@+id/widget_mic_btn') && layout.includes('@+id/widget_root') && layout.includes('@+id/widget_temp'),
  );
});

check(
  'compact: часы 32sp, дата, задача в одну строку, микрофон 44dp',
  /<TextClock[\s\S]{0,1200}android:textSize="32sp"/.test(compact)
    && compact.includes('@+id/widget_date')
    && /@\+id\/widget_task_line"[\s\S]{0,400}android:ellipsize="end"/.test(compact)
    && /@\+id\/widget_mic_btn"[\s\S]{0,200}android:layout_width="44dp"/.test(compact)
    && /<ViewFlipper[\s\S]{0,400}android:layout_width="22dp"/.test(compact),
);

check(
  'medium: компактная шапка — часы 32sp, погода 28dp, температура 20sp, микрофон 34dp',
  /<TextClock[\s\S]{0,1200}android:textSize="32sp"/.test(medium)
    && /<ViewFlipper[\s\S]{0,400}android:layout_width="28dp"/.test(medium)
    && /@\+id\/widget_temp"[\s\S]{0,900}android:textSize="20sp"/.test(medium)
    && /@\+id\/widget_mic_btn"[\s\S]{0,200}android:layout_width="34dp"/.test(medium),
);
check(
  'medium: часы без лишнего внутреннего отступа (includeFontPadding="false")',
  /<TextClock[\s\S]{0,1400}android:includeFontPadding="false"/.test(medium),
);

check(
  'medium: строка дата · город · погода в одну строку',
  /@\+id\/widget_info_line"[\s\S]{0,900}android:ellipsize="end"/.test(medium)
    && /@\+id\/widget_info_line"[\s\S]{0,900}android:maxLines="1"/.test(medium)
    && /@\+id\/widget_info_line"[\s\S]{0,900}android:textSize="12sp"/.test(medium),
);
check(
  'medium: три строки задач, точки категорий и пилюля «+N»',
  /@\+id\/widget_task_row_3/.test(medium)
    && !/@\+id\/widget_task_row_4/.test(medium)
    && [1, 2, 3].every((n) => medium.includes(`@+id/widget_task_dot_${n}`))
    && medium.includes('@+id/widget_task_more')
    && medium.includes('@+id/widget_tasks_empty'),
);
check(
  'medium: плотная карточка задач (paddingTop 4dp, строки 2dp)',
  /@\+id\/widget_tasks_container"[\s\S]{0,400}android:paddingTop="4dp"/.test(medium)
    && (medium.match(/android:paddingTop="2dp"/g) || []).length >= 3,
);
check(
  'medium: 7 плиток смен с weight="1" и компактными подписями',
  [1, 2, 3, 4, 5, 6, 7].every((n) => medium.includes(`@+id/widget_shift_tile_${n}`))
    && (medium.match(/android:layout_weight="1"/g) || []).length >= 7
    && /widget_shift_weekday_1"[\s\S]{0,300}android:textSize="9sp"/.test(medium)
    && /widget_shift_day_1"[\s\S]{0,300}android:textSize="13sp"/.test(medium),
);

check(
  'large: часы 34sp, погода 32dp, температура 22sp, микрофон 38dp',
  /<TextClock[\s\S]{0,1200}android:textSize="34sp"/.test(large)
    && /<ViewFlipper[\s\S]{0,400}android:layout_width="32dp"/.test(large)
    && /@\+id\/widget_temp"[\s\S]{0,900}android:textSize="22sp"/.test(large)
    && /@\+id\/widget_mic_btn"[\s\S]{0,200}android:layout_width="38dp"/.test(large),
);
check(
  'large: те же три строки задач и пилюля «+N»',
  /@\+id\/widget_task_row_3/.test(large)
    && !/@\+id\/widget_task_row_4/.test(large)
    && large.includes('@+id/widget_task_more')
    && large.includes('@+id/widget_tasks_empty'),
);
check(
  'large: контейнер задач и полная строка погоды',
  /@\+id\/widget_tasks_container"[\s\S]{0,400}android:paddingTop="5dp"/.test(large)
    && large.includes('@+id/widget_info_line'),
);

check('drawable bg: воздушный ледяной градиент', bg.includes('#8A0D1E2E') && bg.includes('#A8081422'));
check('drawable bg: тонкая рамка и блик', bg.includes('#4DFFFFFF') && bg.includes('#38FFFFFF') && bg.includes('#00FFFFFF'));
check('drawable bg: скругление 24dp', /android:radius="24dp"/.test(bg));

const bgSun = readXml(files.bgSun).text;
const bgRain = readXml(files.bgRain).text;
const bgSnow = readXml(files.bgSnow).text;
check('drawable bg_sun: тёплый дневной оттенок', bgSun.includes('#8511283D') && bgSun.includes('#A50A1828') && bgSun.includes('#3DFFD37A'));
check('drawable bg_rain: сапфировый грозовой оттенок', bgRain.includes('#940B1D36') && bgRain.includes('#B2071224'));
check('drawable bg_snow: морозный серебристый оттенок', bgSnow.includes('#88152C42') && bgSnow.includes('#A80C1C2E'));

check('drawable orb: бирюзовый градиент и ободок', /android:type="radial"/.test(orb) && orb.includes('#77FFFFFF'));
check('drawable chip: подложка задачи', chip.includes('#1FFFFFFF') && chip.includes('#24FFFFFF') && /android:radius="12dp"/.test(chip));
check('drawable mic: вектор 24dp', /<vector/.test(mic) && /android:width="24dp"/.test(mic));

check(
  'strings: aero_widget_description',
  strings.includes('aero_widget_description') && strings.includes('Адаптивный Aero-виджет'),
);

check('provider: наследует AppWidgetProvider', /extends AppWidgetProvider/.test(provider));
check('provider: выбор макета по minHeight', provider.includes('OPTION_APPWIDGET_MIN_HEIGHT'));
check('provider: пороги высоты 110 и 216', /HEIGHT_MEDIUM = 110/.test(provider) && /HEIGHT_LARGE = 216/.test(provider));
check(
  'provider: pickWeatherFrames(int code, boolean isDay)',
  /static int\[\] pickWeatherFrames\(int code, boolean isDay\)/.test(provider),
);
check(
  'provider: pickBackgroundRes(int code, boolean isDay)',
  /static int pickBackgroundRes\(int code, boolean isDay\)/.test(provider),
);
check(
  'provider: чтение weatherCode и isDay из снимка',
  provider.includes('json.optInt("weatherCode", -1)') && provider.includes('json.optBoolean("isDay", true)'),
);
check(
  'provider: обрезка города по запятой на стороне Java',
  provider.includes('static String shortenCity(String raw)') && provider.includes("raw.indexOf(',')"),
);
check(
  'provider: динамический фон через setBackgroundResource',
  provider.includes('views.setInt(R.id.widget_root, "setBackgroundResource"'),
);
check(
  'provider: три кадра через setImageViewResource',
  provider.includes('views.setImageViewResource(FRAME_IDS[index], frames[index])'),
);
check(
  'provider: кадры солнца, месяца, облаков, дождя, снега и грозы',
  ['FRAMES_SUN', 'FRAMES_MOON', 'FRAMES_PARTLY', 'FRAMES_CLOUD', 'FRAMES_RAIN', 'FRAMES_SNOW', 'FRAMES_STORM']
    .every((name) => provider.includes(`int[] ${name} = {`)),
);
check(
  'provider: фон под погоду из четырёх Aero-вариантов',
  ['widget_aero_bg_sun', 'widget_aero_bg_rain', 'widget_aero_bg_snow', 'widget_aero_bg']
    .every((name) => provider.includes(`R.drawable.${name}`)),
);
check(
  'provider: формат даты «ср, 30 дек.» и «30 декабря, среда»',
  provider.includes('SimpleDateFormat("EE, d MMM", RU)') && provider.includes('SimpleDateFormat("d MMMM, EEEE", RU)'),
);
check(
  'provider: строка дата · город · погода через TextUtils.join',
  provider.includes('views.setTextViewText(R.id.widget_info_line, infoText(now, snapshot, mode))')
    && provider.includes('TextUtils.join(" · ", parts)'),
);
check(
  'layout: ни одного android:inAnimation / android:outAnimation',
  [compact, medium, large].every(noFlipAnimations),
);
check('provider: перехват смены даты/времени/пояса', ['ACTION_DATE_CHANGED', 'ACTION_TIME_CHANGED', 'ACTION_TIMEZONE_CHANGED']
  .every((action) => provider.includes(`Intent.${action}`)));
check('provider: кастомный экшен обновления', provider.includes('AERO_WIDGET_REFRESH'));
check('provider: PendingIntent с FLAG_IMMUTABLE', provider.includes('PendingIntent.FLAG_UPDATE_CURRENT')
  && provider.includes('PendingIntent.FLAG_IMMUTABLE'));
check('provider: requestCode 1001 и 1002', /REQUEST_CALENDAR = 1001/.test(provider) && /REQUEST_VOICE = 1002/.test(provider));
check('provider: deep link и extra действия', provider.includes('aerocalendar://voice')
  && provider.includes('aerocalendar://calendar') && provider.includes('aero_widget_action'));
check('provider: updateAllWidgets(Context)', provider.includes('public static void updateAllWidgets(Context context)'));
check('provider: локаль ru-RU', provider.includes('new Locale("ru", "RU")'));
check('provider: VISIBLE/GONE для слотов задач', provider.includes('View.VISIBLE') && provider.includes('View.GONE'));

check('plugin: @CapacitorPlugin(name = "AeroWidget")', plugin.includes('@CapacitorPlugin(name = "AeroWidget")'));
check('plugin: updateSnapshot и consumePendingAction', plugin.includes('public void updateSnapshot(PluginCall call)')
  && plugin.includes('public void consumePendingAction(PluginCall call)'));
check('plugin: статический dispatchAction(String)', plugin.includes('public static void dispatchAction(String action)'));
check('plugin: notifyListeners("widgetAction")', plugin.includes('notifyListeners("widgetAction"'));
check('plugin: prefs aero_widget_prefs / snapshot_json', plugin.includes('"aero_widget_prefs"')
  && plugin.includes('"snapshot_json"') && plugin.includes('"pending_action"'));
check('plugin: вызов AeroWidgetProvider.updateAllWidgets', plugin.includes('AeroWidgetProvider.updateAllWidgets'));

check('activity: регистрация AeroWidgetPlugin', activity.includes('registerPlugin(AeroWidgetPlugin.class)'));
check('activity: onNewIntent + setIntent', activity.includes('onNewIntent(Intent intent)') && activity.includes('setIntent(intent)'));
check('activity: dispatchAction из intent виджета', activity.includes('AeroWidgetProvider.readWidgetAction')
  && activity.includes('AeroWidgetPlugin.dispatchAction'));

check('manifest: receiver AeroWidgetProvider', manifest.includes('<receiver')
  && manifest.includes('android:name=".AeroWidgetProvider"'));
check('manifest: receiver exported + label', manifest.includes('android:exported="true"')
  && manifest.includes('android:label="Aero Calendar"'));
check('manifest: APPWIDGET_UPDATE и метаданные', manifest.includes('android.appwidget.action.APPWIDGET_UPDATE')
  && manifest.includes('android.appwidget.provider') && manifest.includes('@xml/aero_widget_info'));
check('manifest: смена даты/времени/пояса в фильтре', manifest.includes('android.intent.action.DATE_CHANGED')
  && manifest.includes('android.intent.action.TIME_SET') && manifest.includes('android.intent.action.TIMEZONE_CHANGED'));
check('manifest: launchMode singleTask не сломан', manifest.includes('android:launchMode="singleTask"'));
check('manifest: deep link aerocalendar', manifest.includes('android:scheme="aerocalendar"'));
check('manifest: MAIN/LAUNCHER на месте', manifest.includes('android.intent.action.MAIN')
  && manifest.includes('android.intent.category.LAUNCHER'));

/* ===== Тест 7: Aero-иконка, тёмный splash screen и edge-to-edge ===== */

console.log('\nТест 7 — иконка Aero Glass, тёмный splash и edge-to-edge');

const iconBackground = readXml(join(resDir, 'drawable', 'ic_launcher_background.xml'));
const iconForeground = readXml(join(resDir, 'drawable', 'ic_launcher_foreground.xml'));
const adaptiveIcon = readXml(join(resDir, 'mipmap-anydpi-v26', 'ic_launcher.xml'));
const adaptiveIconRound = readXml(join(resDir, 'mipmap-anydpi-v26', 'ic_launcher_round.xml'));
const splashDrawable = readXml(join(resDir, 'drawable', 'aero_splash_bg.xml'));
const baseStyles = readXml(join(resDir, 'values', 'styles.xml'));
const stylesV31 = readXml(join(resDir, 'values-v31', 'styles.xml'));
const favicon = readXml(join(root, 'public', 'favicon.svg'));

const indexHtml = readFileSync(join(root, 'index.html'), 'utf8');
const aeroCss = readFileSync(join(root, 'src', 'styles', 'aero.css'), 'utf8');
const layoutCss = readFileSync(join(root, 'src', 'styles', 'layout.css'), 'utf8');
const assistantSource = readFileSync(join(root, 'src', 'js', 'ai-assistant.js'), 'utf8');

/** Общий контракт вектора иконки: 108dp × 108dp / viewport 108. */
const isVector108 = (text) => /android:width="108dp"/.test(text)
  && /android:height="108dp"/.test(text)
  && /android:viewportWidth="108"/.test(text)
  && /android:viewportHeight="108"/.test(text);

/* --- Иконка --- */

check(
  'иконка: фон — валидный VectorDrawable 108×108',
  iconBackground.ok && iconBackground.text.includes('<vector') && isVector108(iconBackground.text),
  iconBackground.error,
);
check(
  'иконка: фон — аэро-градиент неба и льда',
  ['#FF0B2A4A', '#FF125E8A', '#FF071A2F'].every((color) => iconBackground.text.includes(color)),
);
check(
  'иконка: фон — радиальное световое пятно сверху',
  iconBackground.text.includes('android:type="radial"')
    && iconBackground.text.includes('android:centerY="8"'),
);
check('иконка: фон — диагональный стеклянный блик #33FFFFFF', iconBackground.text.includes('#33FFFFFF'));

check(
  'иконка: передний план — валидный VectorDrawable 108×108',
  iconForeground.ok && iconForeground.text.includes('<vector') && isVector108(iconForeground.text),
  iconForeground.error,
);
check(
  'иконка: контент строго внутри безопасной зоны 24..84',
  /24\.\.84/.test(iconForeground.text) && iconForeground.text.includes('M40,33 H68'),
);
check(
  'иконка: стеклянная карточка #38FFFFFF с обводкой #D9FFFFFF',
  iconForeground.text.includes('#38FFFFFF') && iconForeground.text.includes('#D9FFFFFF'),
);
check(
  'иконка: глянцевая шапка #38BDF8 → #0284C7',
  iconForeground.text.includes('#FF38BDF8') && iconForeground.text.includes('#FF0284C7'),
);
check('иконка: бирюзовая точка-индикатор #2DD4BF', iconForeground.text.includes('#FF2DD4BF'));

check(
  'adaptive-icon: фон из @drawable/ic_launcher_background',
  adaptiveIcon.ok && adaptiveIcon.text.includes('android:drawable="@drawable/ic_launcher_background"'),
  adaptiveIcon.error,
);
check(
  'adaptive-icon: передний план из @drawable/ic_launcher_foreground',
  adaptiveIcon.text.includes('android:drawable="@drawable/ic_launcher_foreground"'),
);
check(
  'adaptive-icon: старые растровые ссылки убраны',
  !adaptiveIcon.text.includes('@mipmap/ic_launcher_foreground')
    && !adaptiveIcon.text.includes('@color/ic_launcher_background'),
);
check(
  'ic_launcher_round: те же Aero-слои',
  adaptiveIconRound.ok
    && adaptiveIconRound.text.includes('@drawable/ic_launcher_background')
    && adaptiveIconRound.text.includes('@drawable/ic_launcher_foreground'),
  adaptiveIconRound.error,
);
check(
  'drawable-v24/ic_launcher_foreground.xml не перебивает новый вектор',
  !existsSync(join(resDir, 'drawable-v24', 'ic_launcher_foreground.xml')),
);

/* --- Splash screen --- */

check(
  'splash: валидный layer-list',
  splashDrawable.ok && splashDrawable.text.includes('<layer-list'),
  splashDrawable.error,
);
check(
  'splash: тёмный градиент #071320 → #0E2740 → #06111D',
  ['#071320', '#0E2740', '#06111D'].every((color) => splashDrawable.text.includes(color)),
);
check(
  'splash: мягкий центральный стеклянный ореол',
  splashDrawable.text.includes('android:type="radial"') && splashDrawable.text.includes('#47C7ECFF'),
);
check(
  'styles: launch-тема на тёмном splash',
  baseStyles.ok && baseStyles.text.includes('<item name="android:windowBackground">@drawable/aero_splash_bg</item>'),
  baseStyles.error,
);
check(
  'styles: NoActionBar с фоном #081624 (без белой вспышки)',
  baseStyles.text.includes('<item name="android:windowBackground">#081624</item>'),
);
check(
  'styles-v31: валидный XML для Android 12+',
  stylesV31.ok && stylesV31.text.includes('AppTheme.NoActionBarLaunch'),
  stylesV31.error,
);
check(
  'styles-v31: windowSplashScreenBackground #081624',
  stylesV31.text.includes('android:windowSplashScreenBackground">#081624<'),
);
check(
  'styles-v31: стеклянная иконка splash',
  stylesV31.text.includes('android:windowSplashScreenAnimatedIcon">@drawable/ic_launcher_foreground<'),
);
check(
  'styles-v31: подложка иконки #0E2A45',
  stylesV31.text.includes('android:windowSplashScreenIconBackgroundColor">#0E2A45<'),
);

/* --- Edge-to-edge и WebView --- */

check(
  'activity: WindowCompat.setDecorFitsSystemWindows(false)',
  activity.includes('WindowCompat.setDecorFitsSystemWindows(getWindow(), false)'),
);
check(
  'activity: прозрачные статус-бар и навигация',
  activity.includes('setStatusBarColor(Color.TRANSPARENT)')
    && activity.includes('setNavigationBarColor(Color.TRANSPARENT)'),
);
check(
  'activity: setNavigationBarContrastEnforced(false) на API 29+',
  activity.includes('Build.VERSION_CODES.Q') && activity.includes('setNavigationBarContrastEnforced(false)'),
);
check(
  'activity: светлые иконки системных баров',
  activity.includes('setAppearanceLightStatusBars(false)')
    && activity.includes('setAppearanceLightNavigationBars(false)'),
);
check(
  'activity: тёмный фон WebView без белой вспышки',
  activity.includes('getBridge().getWebView()')
    && activity.includes('setBackgroundColor(Color.parseColor(AERO_START_BACKGROUND))')
    && activity.includes('"#081624"'),
);

/* --- Веб-часть --- */

check(
  'favicon.svg: валидный SVG с Aero-градиентами',
  favicon.ok && favicon.text.includes('<svg') && favicon.text.includes('linearGradient')
    && favicon.text.includes('radialGradient'),
  favicon.error,
);
check(
  'favicon.svg: фирменные цвета неба, шапки и точки',
  ['#0B2A4A', '#125E8A', '#071A2F', '#38BDF8', '#0284C7', '#2DD4BF']
    .every((color) => favicon.text.includes(color)),
);
check(
  'index.html: подключён favicon.svg',
  indexHtml.includes('<link rel="icon" type="image/svg+xml" href="/favicon.svg" />'),
);
check(
  'index.html: динамический надзаголовок вместо жёсткого DeepSeek',
  indexHtml.includes('id="ai-header-eyebrow"') && !indexHtml.includes('DeepSeek · голос и текст'),
);
check(
  'ai-assistant.js: aiHeaderEyebrow() управляет #ai-header-eyebrow',
  assistantSource.includes('export function aiHeaderEyebrow')
    && assistantSource.includes("document.querySelector('#ai-header-eyebrow')"),
);
check(
  'aero.css: подсказка Enter скрыта на мобильных и сенсорных',
  /@media \(max-width: 760px\), \(pointer: coarse\)[\s\S]{0,420}\.ai-note__keys[\s\S]{0,80}display: none/
    .test(aeroCss),
);
check(
  'aero.css: запас #view-ai 142px + safe-bottom',
  aeroCss.includes('padding-bottom: calc(142px + var(--safe-bottom))'),
);
check(
  'layout.css: фоновая подложка на всю высоту (100vh + 100dvh)',
  layoutCss.includes('min-height: 100vh;') && layoutCss.includes('min-height: 100dvh;'),
);
check(
  'layout.css: док с минимальным отступом 10px от нижней кромки',
  layoutCss.includes('bottom: calc(10px + var(--safe-bottom))'),
);

/* ===== Тест 8: стиль прозрачности виджета (Часть 3) ===== */

console.log('\nТест 8 — widgetStyle: снимок, нативные ресурсы и провайдер');

check(
  'state.js: WIDGET_STYLES = glass | solid | floating',
  JSON.stringify(state.WIDGET_STYLES) === '["glass","solid","floating"]',
  JSON.stringify(state.WIDGET_STYLES),
);
check('снимок: стиль по умолчанию — glass', snapshot.widgetStyle === 'glass', snapshot.widgetStyle);

const styleSnapshot = (style) => bridge.buildWidgetSnapshot({ ...state.getState(), widgetStyle: style }, weather, NOW);
check('снимок: widgetStyle = solid', styleSnapshot('solid').widgetStyle === 'solid');
check('снимок: widgetStyle = floating', styleSnapshot('floating').widgetStyle === 'floating');
check('снимок: неизвестный стиль → glass', styleSnapshot('neon').widgetStyle === 'glass', styleSnapshot('neon').widgetStyle);
check('снимок: пустое состояние → glass', bridge.buildWidgetSnapshot({}, weather, NOW).widgetStyle === 'glass');
check('resolveWidgetStyle(): fallback на glass', bridge.resolveWidgetStyle({ widgetStyle: 'neon' }) === 'glass');
check('resolveWidgetStyle(): валидный стиль сохраняется', bridge.resolveWidgetStyle({ widgetStyle: 'floating' }) === 'floating');

state.setVisualSettings({ widgetStyle: 'floating' });
check('setVisualSettings сохраняет стиль в state.js', state.getState().widgetStyle === 'floating', state.getState().widgetStyle);
check('снимок берёт стиль из state.js', bridge.buildWidgetSnapshot(state.getState(), weather, NOW).widgetStyle === 'floating');
state.setVisualSettings({ widgetStyle: 'neon' });
check('невалидный стиль игнорируется', state.getState().widgetStyle === 'floating', state.getState().widgetStyle);
state.setVisualSettings({ widgetStyle: 'glass' });

// force: смена стиля обновляет виджет сразу, минуя дедупликацию подписи
const styleCalls = [];
globalThis.Capacitor = {
  isNativePlatform: () => true,
  Plugins: {
    AeroWidget: {
      updateSnapshot: async ({ snapshot: payload }) => {
        styleCalls.push(payload);
        return { ok: true };
      },
    },
  },
};

await bridge.syncWidgetSnapshot({ force: true });
const callsAfterForce = styleCalls.length;
await bridge.syncWidgetSnapshot({ force: true });
check('syncWidgetSnapshot({ force: true }) обходит дедупликацию', styleCalls.length > callsAfterForce, String(styleCalls.length));

let forcedPayload = {};
try {
  forcedPayload = JSON.parse(styleCalls.at(-1) ?? '{}');
} catch (error) {
  forcedPayload = {};
}
check('в JSON снимка есть widgetStyle', typeof forcedPayload.widgetStyle === 'string', String(forcedPayload.widgetStyle));
delete globalThis.Capacitor;

/* --- Новые drawable-ресурсы стилей --- */

const bgSolid = readXml(join(resDir, 'drawable', 'widget_aero_bg_solid.xml'));
const bgFloating = readXml(join(resDir, 'drawable', 'widget_aero_bg_floating.xml'));
const chipFloating = readXml(join(resDir, 'drawable', 'widget_task_chip_floating.xml'));
const chipSolid = readXml(join(resDir, 'drawable', 'widget_task_chip_solid.xml'));

check('drawable bg_solid: файл есть и XML корректен', bgSolid.ok && bgSolid.text.includes('<layer-list'), bgSolid.error);
check(
  'drawable bg_solid: плотное стекло #D90C1E30 → #EB071320',
  bgSolid.text.includes('#D90C1E30') && bgSolid.text.includes('#EB071320'),
);
check(
  'drawable bg_solid: яркая рамка 1dp #66FFFFFF и скругление 24dp',
  bgSolid.text.includes('#66FFFFFF') && /android:radius="24dp"/.test(bgSolid.text) && /android:color="#66FFFFFF"/.test(bgSolid.text),
);
check(
  'drawable bg_solid: выраженный верхний блик #44FFFFFF → #00FFFFFF',
  bgSolid.text.includes('#44FFFFFF') && bgSolid.text.includes('#00FFFFFF'),
);
check('drawable bg_floating: файл есть и XML корректен', bgFloating.ok, bgFloating.error);
check('drawable bg_floating: полностью прозрачный #00000000', bgFloating.text.includes('#00000000'), bgFloating.error);
check('drawable bg_floating: без обводки', !bgFloating.text.includes('<stroke'));
check(
  'drawable chip_floating: #66091624, радиус 14dp, кайма #3DFFFFFF',
  chipFloating.ok && chipFloating.text.includes('#66091624') && /android:radius="14dp"/.test(chipFloating.text)
    && chipFloating.text.includes('#3DFFFFFF'),
  chipFloating.error,
);
check(
  'drawable chip_solid: #24FFFFFF, радиус 12dp, кайма #2EFFFFFF',
  chipSolid.ok && chipSolid.text.includes('#24FFFFFF') && /android:radius="12dp"/.test(chipSolid.text)
    && chipSolid.text.includes('#2EFFFFFF'),
  chipSolid.error,
);

/* --- Провайдер: обработка всех трёх стилей --- */

check(
  'provider: читает widgetStyle из снимка (дефолт glass)',
  provider.includes('json.optString("widgetStyle", "glass")'),
);
check(
  'provider: pickRootBackgroundRes(String widgetStyle, int code, boolean isDay)',
  /static int pickRootBackgroundRes\(String widgetStyle, int code, boolean isDay\)/.test(provider),
);
check(
  'provider: pickTaskChipRes(String widgetStyle)',
  /static int pickTaskChipRes\(String widgetStyle\)/.test(provider),
);
check(
  'provider: floating → widget_aero_bg_floating',
  provider.includes('return R.drawable.widget_aero_bg_floating'),
);
check(
  'provider: solid → widget_aero_bg_solid',
  provider.includes('return R.drawable.widget_aero_bg_solid'),
);
check(
  'provider: floating → widget_task_chip_floating',
  provider.includes('return R.drawable.widget_task_chip_floating'),
);
check(
  'provider: solid → widget_task_chip_solid',
  provider.includes('return R.drawable.widget_task_chip_solid'),
);
check(
  'provider: glass → динамический оттенок погоды',
  provider.includes('return pickBackgroundRes(code, isDay);'),
);
check(
  'provider: стиль применяется к фону корня',
  provider.includes('pickRootBackgroundRes(snapshot.widgetStyle, snapshot.weatherCode, snapshot.isDay)'),
);
check(
  'provider: карточка задач перекрашивается под стиль',
  provider.includes('views.setInt(R.id.widget_tasks_container, "setBackgroundResource", pickTaskChipRes(snapshot.widgetStyle))'),
);
check(
  'provider: неизвестный стиль нормализуется в glass',
  provider.includes('static String normalizeWidgetStyle(String raw)')
    && provider.includes('return STYLE_GLASS;'),
);
check(
  'provider: константы стилей совпадают с state.js',
  provider.includes('STYLE_GLASS = "glass"')
    && provider.includes('STYLE_SOLID = "solid"')
    && provider.includes('STYLE_FLOATING = "floating"'),
);

/* --- Мягкая тень текста во всех трёх макетах --- */

['compact', 'medium', 'large'].forEach((key) => {
  const layout = layoutBody[key];
  const shadows = (layout.match(/android:shadowColor="#B3000000"/g) || []).length;
  check(
    `${key}: мягкая тень #B3000000 не меньше чем у трёх текстов`,
    shadows >= 3,
    String(shadows),
  );
  check(
    `${key}: shadowDy="2" и shadowRadius="6"`,
    /android:shadowDy="2"/.test(layout) && /android:shadowRadius="6"/.test(layout),
  );
});

check(
  'medium: часы, температура и строка «дата · город · погода» с тенью',
  /@\+id\/widget_info_line"[\s\S]{0,400}android:shadowRadius="6"/.test(medium),
);
check(
  'large: часы, температура и строка «дата · город · погода» с тенью',
  /@\+id\/widget_info_line"[\s\S]{0,400}android:shadowRadius="6"/.test(large),
);
check(
  'compact: дата, температура и строка задачи с тенью',
  /@\+id\/widget_task_line"[\s\S]{0,500}android:shadowColor="#B3000000"/.test(compact)
    && /@\+id\/widget_temp"[\s\S]{0,400}android:shadowRadius="6"/.test(compact),
);

/* --- Настройки: чипсы выбора стиля --- */

const mainJsSource = readFileSync(join(root, 'src', 'js', 'main.js'), 'utf8');
const stateSource = readFileSync(join(root, 'src', 'js', 'state.js'), 'utf8');
const bridgeSource = readFileSync(join(root, 'src', 'js', 'widget-bridge.js'), 'utf8');

check(
  'index.html: три чипса стиля виджета',
  ['glass', 'solid', 'floating'].every((style) => indexHtml.includes(`data-widget-style="${style}"`)),
);
check(
  'index.html: подписи «Лёгкое стекло», «Плотный Aero», «Парящий»',
  indexHtml.includes('Лёгкое стекло') && indexHtml.includes('Плотный Aero') && indexHtml.includes('Парящий'),
);
check(
  'main.js: сохранение стиля через setVisualSettings',
  mainJsSource.includes('setVisualSettings({ widgetStyle: style })'),
);
check('main.js: подсветка активного чипса', mainJsSource.includes('button.dataset.widgetStyle === widgetStyle'));
check(
  'state.js: widgetStyle в миграции',
  stateSource.includes("widgetStyle: WIDGET_STYLES.includes(raw.widgetStyle) ? raw.widgetStyle : 'glass'"),
);
check(
  'widget-bridge: стиль попадает в снимок',
  bridgeSource.includes('widgetStyle: resolveWidgetStyle(state)'),
);
check(
  'widget-bridge: force-синхронизация при смене стиля',
  bridgeSource.includes('syncWidgetSnapshot({ force: true })'),
);

/* ===== Тест 9: скользящие 7 дней и задачи на сегодня в снимке виджета ===== */

console.log('\nТест 9 — getUpcomingWeekShifts(), weekDays, todayTasks и moreEventsCount');

state.clearMonthShifts(2026, 11);
state.clearMonthShifts(2027, 0);

// Скользящая полоска начинается строго с даты отсчёта (NOW = ср, 30.12.2026)
const upcoming = state.getUpcomingWeekShifts(NOW, 7);
check('скользящие дни: ровно 7 без прошедших дат', upcoming.length === 7, String(upcoming.length));
check(
  'скользящие дни: первый — сегодня (30.12, СР, isToday)',
  upcoming[0].dateKey === '2026-12-30'
    && upcoming[0].weekdayShort === 'СР'
    && upcoming[0].dayNumber === 30
    && upcoming[0].isToday === true,
  JSON.stringify(upcoming[0]),
);
check(
  'скользящие дни: дальше идут 31.12 ЧТ … 05.01 ВТ',
  upcoming.map((day) => day.dateKey).join(',') ===
    '2026-12-30,2026-12-31,2027-01-01,2027-01-02,2027-01-03,2027-01-04,2027-01-05',
  upcoming.map((day) => day.dateKey).join(','),
);
check(
  'скользящие дни: isToday только у первого элемента',
  upcoming.filter((day) => day.isToday).length === 1 && upcoming.slice(1).every((day) => day.isToday === false),
);
check(
  'скользящие дни: день недели по реальной дате (01.01 — ПТ, 04.01 — ПН)',
  upcoming[2].weekdayShort === 'ПТ' && upcoming[5].weekdayShort === 'ПН',
  `${upcoming[2].weekdayShort}/${upcoming[5].weekdayShort}`,
);

// Явная проверка из задания: 1 января 2027 — пятница, 4 января — понедельник
const newYear = state.getUpcomingWeekShifts(new Date('2027-01-01T12:00:00'), 7);
check(
  'getUpcomingWeekShifts(2027-01-01): первый день — 01.01 (ПТ, isToday)',
  newYear[0].dateKey === '2027-01-01'
    && newYear[0].weekdayShort === 'ПТ'
    && newYear[0].isToday === true
    && newYear[0].dayNumber === 1,
  JSON.stringify(newYear[0]),
);
check(
  'getUpcomingWeekShifts(2027-01-01): всего 7 дней без прошедших дат',
  newYear.length === 7 && newYear[6].dateKey === '2027-01-07',
  newYear.map((day) => day.dateKey).join(','),
);
state.clearMonthShifts(2026, 11);
state.clearMonthShifts(2027, 0);
state.setShift('2027-01-04', 'work');
const newYearShifted = state.getUpcomingWeekShifts(new Date('2027-01-01T12:00:00'), 7);
check(
  'getUpcomingWeekShifts(2027-01-01): 4-й день — 04.01, ПН, isWorking',
  newYearShifted[3].dateKey === '2027-01-04'
    && newYearShifted[3].weekdayShort === 'ПН'
    && newYearShifted[3].shiftShort === 'Р'
    && newYearShifted[3].isWorking === true,
  JSON.stringify(newYearShifted[3]),
);

const weekSnapshot = bridge.buildWidgetSnapshot(state.getState(), weather, NOW);
check(
  'снимок: weekDays — ровно 7 дней',
  Array.isArray(weekSnapshot.weekDays) && weekSnapshot.weekDays.length === 7,
  String(weekSnapshot.weekDays?.length),
);
check(
  'снимок: weekDays начинаются с сегодня (СР, 30)',
  weekSnapshot.weekDays[0].weekday === 'СР' && weekSnapshot.weekDays[0].day === '30',
  JSON.stringify(weekSnapshot.weekDays[0]),
);
check(
  'снимок: числа дней 30,31,1,2,3,4,5 — без прошедшей недели',
  weekSnapshot.weekDays.map((day) => day.day).join(',') === '30,31,1,2,3,4,5',
  weekSnapshot.weekDays.map((day) => day.day).join(','),
);
check(
  'снимок: isToday только у первой плитки',
  weekSnapshot.weekDays[0].isToday === true
    && weekSnapshot.weekDays.filter((day) => day.isToday).length === 1,
);

state.setShift('2026-12-31', 'work');
state.setShift('2027-01-02', 'off');

const shiftSnapshot = bridge.buildWidgetSnapshot(state.getState(), weather, NOW);
const byWeekday = Object.fromEntries(shiftSnapshot.weekDays.map((day) => [day.weekday, day]));

check('снимок: «Р» в четверг 31.12 — рабочий', byWeekday['ЧТ']?.shift === 'Р' && byWeekday['ЧТ']?.isWorking === true);
check('снимок: «В» в субботу 02.01 — не рабочий', byWeekday['СБ']?.shift === 'В' && byWeekday['СБ']?.isWorking === false);
check('снимок: todayShiftLabel пуст, если смены сегодня нет', shiftSnapshot.todayShiftLabel === '', shiftSnapshot.todayShiftLabel);

const weekCalls = [];
// Снимок для рабочего стола строится по реальному «сегодня», поэтому ставим
// ночную смену именно на сегодняшнюю дату.
state.setShift(state.todayISO(), 'night');
globalThis.Capacitor = {
  isNativePlatform: () => true,
  Plugins: {
    AeroWidget: {
      updateSnapshot: async ({ snapshot: payload }) => {
        weekCalls.push(payload);
        return { ok: true };
      },
    },
  },
};
await bridge.syncWidgetSnapshot({ force: true });
delete globalThis.Capacitor;

let weekPayload = {};
try {
  weekPayload = JSON.parse(weekCalls.at(-1) ?? '{}');
} catch (error) {
  weekPayload = {};
}
check(
  'payload: weekDays из 7 объектов уходят в натив',
  Array.isArray(weekPayload.weekDays) && weekPayload.weekDays.length === 7,
  String(weekPayload.weekDays?.length),
);
check(
  'payload: поля плитки weekday / day / shift / isWorking / isToday',
  ['weekday', 'day', 'shift', 'isWorking', 'isToday']
    .every((field) => Object.prototype.hasOwnProperty.call(weekPayload.weekDays?.[0] ?? {}, field)),
  JSON.stringify(weekPayload.weekDays?.[0] ?? {}),
);
check('payload: todayShiftLabel = «Ночь»', weekPayload.todayShiftLabel === 'Ночь', String(weekPayload.todayShiftLabel));

/* ===== Тест 9.1: задачи на сегодня в payload (до 3 строк + «+N») ===== */

console.log('\nТест 9.1 — todayTasks, moreEventsCount и цвет категории');

// Пять событий на дату снимка: 3 актуальных, одно прошедшее и одно выполненное
const todayIsoNow = '2026-12-30';
state.resetState();
state.getState().events.slice().forEach((event) => state.removeEvent(event.id));
state.getState().alarms.slice().forEach((alarm) => state.removeAlarm(alarm.id));

state.addEvent({ title: 'Обед', date: todayIsoNow, time: '13:00', category: 'work' });
state.addEvent({ title: 'Созвон', date: todayIsoNow, time: '15:00', category: 'personal' });
state.addEvent({ title: 'Врач', date: todayIsoNow, time: '18:00', category: 'health' });
state.addEvent({ title: 'Прошедшая', date: todayIsoNow, time: '08:00', category: 'important' });
state.addEvent({ title: 'Готово', date: todayIsoNow, time: '07:00', category: 'birthday', completed: true });

const tasksSnapshot = bridge.buildWidgetSnapshot(state.getState(), weather, NOW);
check(
  'payload: todayTasks — не больше трёх строк',
  Array.isArray(tasksSnapshot.todayTasks) && tasksSnapshot.todayTasks.length === 3,
  String(tasksSnapshot.todayTasks?.length),
);
check(
  'payload: todayTotalCount = 5 событий на сегодня',
  tasksSnapshot.todayTotalCount === 5,
  String(tasksSnapshot.todayTotalCount),
);
check(
  'payload: moreEventsCount = 5 − 3 = 2',
  tasksSnapshot.moreEventsCount === 2,
  String(tasksSnapshot.moreEventsCount),
);
check(
  'payload: поля задачи time / title / categoryColor / done',
  ['time', 'title', 'categoryColor', 'done']
    .every((field) => Object.prototype.hasOwnProperty.call(tasksSnapshot.todayTasks[0] ?? {}, field)),
  JSON.stringify(tasksSnapshot.todayTasks[0] ?? {}),
);
check(
  'payload: актуальные задачи идут первыми по времени (13:00, 15:00, 18:00)',
  tasksSnapshot.todayTasks.map((task) => task.time).join(',') === '13:00,15:00,18:00',
  tasksSnapshot.todayTasks.map((task) => task.time).join(','),
);
check(
  'payload: прошедшие и выполненные уходят ниже трёх строк',
  !tasksSnapshot.todayTasks.some((task) => task.title === 'Прошедшая' || task.title === 'Готово'),
  JSON.stringify(tasksSnapshot.todayTasks.map((task) => task.title)),
);
check(
  'payload: categoryColor из EVENT_CATEGORIES (#38bdf8 / #4ade80 / #fbbf24)',
  tasksSnapshot.todayTasks[0]?.categoryColor === '#38bdf8'
    && tasksSnapshot.todayTasks[1]?.categoryColor === '#4ade80'
    && tasksSnapshot.todayTasks[2]?.categoryColor === '#fbbf24',
  JSON.stringify(tasksSnapshot.todayTasks.map((task) => task.categoryColor)),
);
check(
  'payload: done = false у актуальных задач',
  tasksSnapshot.todayTasks.every((task) => task.done === false),
);

// Выполненная задача не теряется, если других нет: она попадает в строки
state.resetState();
state.getState().events.slice().forEach((event) => state.removeEvent(event.id));
state.addEvent({ title: 'Одна выполненная', date: todayIsoNow, time: '07:00', category: 'birthday', completed: true });
const singleDone = bridge.buildWidgetSnapshot(state.getState(), weather, NOW);
check(
  'payload: одна задача на сегодня — 1 строка и moreEventsCount = 0',
  singleDone.todayTasks.length === 1 && singleDone.moreEventsCount === 0,
  JSON.stringify(singleDone.todayTasks),
);
check('payload: done-флаг доезжает до натива', singleDone.todayTasks[0]?.done === true);
check(
  'payload: цвет категории «День рождения» — сиреневый',
  singleDone.todayTasks[0]?.categoryColor === '#c084fc',
  singleDone.todayTasks[0]?.categoryColor,
);

// Пустой день: строк нет, зато есть подсказка о следующей смене
state.getState().events.slice().forEach((event) => state.removeEvent(event.id));
state.clearMonthShifts(2026, 11);
state.setShift('2027-01-04', 'work');
const emptyDay = bridge.buildWidgetSnapshot(state.getState(), weather, NOW);
check('payload: пустой день — todayTasks пуст', emptyDay.todayTasks.length === 0, JSON.stringify(emptyDay.todayTasks));
check(
  'payload: nextWorkShiftText — «След. смена: пн 4 (Р)»',
  emptyDay.nextWorkShiftText === 'След. смена: пн 4 (Р)',
  emptyDay.nextWorkShiftText,
);
check(
  'collectTodayTasks(): прошедшие невыполненные идут после актуальных',
  (() => {
    const rows = bridge.collectTodayTasks([
      { date: todayIsoNow, time: '08:00', title: 'Утро' },
      { date: todayIsoNow, time: '20:00', title: 'Вечер' },
      { date: todayIsoNow, time: '12:00', title: 'День', completed: true },
    ], todayIsoNow, NOW);
    return rows.map((row) => row.title).join(',') === 'Вечер,Утро,День';
  })(),
);
check(
  'resolveTaskColor(): неизвестная категория → #38bdf8',
  bridge.resolveTaskColor({ category: 'нечто' }) === '#38bdf8'
    && bridge.resolveTaskColor({ category: 'important' }) === '#fb7185',
);

/* ===== Тест 10: недельная полоска в нативном виджете ===== */

console.log('\nТест 10 — плитки недели в layouts, провайдере и drawable-ресурсах');

const TILE_NUMBERS = [1, 2, 3, 4, 5, 6, 7];

check(
  'provider: читает weekDays и todayShiftLabel из снимка',
  provider.includes('readWeekDays(json.optJSONArray("weekDays"))')
    && provider.includes('json.optString("todayShiftLabel", "")'),
);
check(
  'provider: pickShiftTileRes(String mark, boolean isToday)',
  /static int pickShiftTileRes\(String mark, boolean isToday\)/.test(provider),
);
check(
  'provider: normalizeShiftMark для Р/Д/Н/В и полных id',
  /static String normalizeShiftMark\(String raw\)/.test(provider)
    && provider.includes('"work".equalsIgnoreCase(mark)')
    && provider.includes('SHIFT_NONE = "·"'),
);
check(
  'provider: фолбэк-неделя при старом JSON начинается с сегодня',
  provider.includes('static List<ShiftDay> buildFallbackWeek()')
    && provider.includes('if (raw == null || raw.length() == 0) return buildFallbackWeek();')
    && /buildFallbackWeek\(\)[\s\S]{0,900}day\.isToday = index == 0;/.test(provider)
    && !provider.includes('mondayOffset'),
);
check(
  'provider: полоска рисуется в try/catch и не роняет виджет',
  provider.includes('private static void bindWeekStrip')
    && /catch \(Exception error\)[\s\S]{0,140}Не удалось нарисовать полоску смен/.test(provider),
);
check(
  'provider: семь плиток, дней недели и меток в массивах',
  TILE_NUMBERS.every((number) => provider.includes(`R.id.widget_shift_tile_${number}`))
    && TILE_NUMBERS.every((number) => provider.includes(`R.id.widget_shift_weekday_${number}`))
    && TILE_NUMBERS.every((number) => provider.includes(`R.id.widget_shift_mark_${number}`))
    && provider.includes('WEEKDAY_TITLES'),
);
check(
  'provider: компактный макет печатает смену дня словами',
  provider.includes('compactDateText(now, snapshot)') && provider.includes('snapshot.todayShiftLabel'),
);
check(
  'provider: сегодняшняя плитка ярче обычной',
  provider.includes('R.drawable.widget_shift_tile_work_today')
    && provider.includes('R.drawable.widget_shift_tile_today')
    && provider.includes('R.drawable.widget_shift_tile_night'),
);

/* --- Блок задач: три строки, точки категорий и «+N» --- */

check(
  'provider: три строки задач и точки категорий в массивах',
  [1, 2, 3].every((number) => provider.includes(`R.id.widget_task_row_${number}`))
    && [1, 2, 3].every((number) => provider.includes(`R.id.widget_task_dot_${number}`))
    && !provider.includes('R.id.widget_task_row_4')
    && provider.includes('TODAY_TASK_ROWS = 3'),
);
check(
  'provider: неиспользуемые строки уходят в View.GONE (без сплющенных рамок)',
  /views\.setViewVisibility\(TASK_ROWS\[index\], show \? View\.VISIBLE : View\.GONE\)/.test(provider)
    && /boolean show = index < visible;/.test(provider),
);
check(
  'provider: пилюля «+N» показывается только при скрытых задачах',
  provider.includes('R.id.widget_task_more')
    && /boolean showMore = more > 0 && visible >= TODAY_TASK_ROWS;/.test(provider)
    && provider.includes('"+" + more'),
);
check(
  'provider: цвет точки задачи из categoryColor (pickEventDotRes)',
  /static int pickEventDotRes\(String categoryColor\)/.test(provider)
    && provider.includes('R.drawable.widget_event_dot_personal')
    && provider.includes('R.drawable.widget_event_dot_health')
    && provider.includes('R.drawable.widget_event_dot_important'),
);
check(
  'provider: todayTasks и moreEventsCount читаются из снимка',
  provider.includes('json.optJSONArray("todayTasks")')
    && provider.includes('"moreEventsCount"')
    && provider.includes('json.optString("nextWorkShiftText", "")'),
);
check(
  'provider: старый JSON без todayTasks — задачи собираются из tasks',
  provider.includes('applyLegacyTodayTasks(snapshot)')
    && /applyLegacyTodayTasks\(Snapshot snapshot\)[\s\S]{0,600}snapshot\.moreEventsCount = Math\.max\(0, total - rows\.size\(\)\);/.test(provider),
);
check(
  'provider: пустой блок задач подсказывает следующую смену',
  provider.includes('private static CharSequence emptyTasksText')
    && /emptyTasksText\(Context context, Snapshot snapshot\)[\s\S]{0,200}snapshot\.nextWorkShiftText/.test(provider),
);
check(
  'provider: карточка задач получает подложку по стилю виджета',
  provider.includes('views.setInt(R.id.widget_tasks_container, "setBackgroundResource", pickTaskChipRes(snapshot.widgetStyle))'),
);

['medium', 'large'].forEach((key) => {
  const layout = layoutBody[key];
  const weights = (layout.match(/android:layout_weight="1"/g) || []).length;

  check(
    `${key}: 7 плиток недели с layout_weight="1"`,
    TILE_NUMBERS.every((number) => layout.includes(`@+id/widget_shift_tile_${number}`)) && weights >= 7,
    String(weights),
  );
  check(
    `${key}: подписи ПН…ВС в плитках`,
    ['ПН', 'ВТ', 'СР', 'ЧТ', 'ПТ', 'СБ', 'ВС'].every((day) => layout.includes(`android:text="${day}"`)),
  );
  check(
    `${key}: у каждой плитки день недели, число и метка смены`,
    TILE_NUMBERS.every((number) => layout.includes(`@+id/widget_shift_weekday_${number}`)
      && layout.includes(`@+id/widget_shift_day_${number}`)
      && layout.includes(`@+id/widget_shift_mark_${number}`)),
  );
  check(`${key}: фон плитки из @drawable/widget_shift_tile`, layout.includes('@drawable/widget_shift_tile'));
});

check('compact: без недельной полоски (4×1 остаётся компактным)', !compact.includes('widget_shift_tile_1'));

const SHIFT_TILE_DRAWABLES = [
  'widget_shift_tile',
  'widget_shift_tile_work',
  'widget_shift_tile_day',
  'widget_shift_tile_night',
  'widget_shift_tile_off',
  'widget_shift_tile_today',
  'widget_shift_tile_work_today',
  'widget_shift_tile_day_today',
  'widget_shift_tile_night_today',
  'widget_shift_tile_off_today',
];

SHIFT_TILE_DRAWABLES.forEach((name) => {
  const status = readXml(join(resDir, 'drawable', `${name}.xml`));
  check(
    `drawable ${name}: валидная стеклянная плитка с радиусом 10dp`,
    status.ok && status.text.includes('<shape') && /android:radius="10dp"/.test(status.text),
    status.error,
  );
});

const tileWork = readXml(join(resDir, 'drawable', 'widget_shift_tile_work.xml')).text;
const tileDay = readXml(join(resDir, 'drawable', 'widget_shift_tile_day.xml')).text;
const tileNight = readXml(join(resDir, 'drawable', 'widget_shift_tile_night.xml')).text;
const tileOff = readXml(join(resDir, 'drawable', 'widget_shift_tile_off.xml')).text;
const tileToday = readXml(join(resDir, 'drawable', 'widget_shift_tile_today.xml')).text;

check('плитка Р — янтарная #38F59E0B', tileWork.includes('#38F59E0B'), tileWork);
check('плитка Д — голубая #3838BDF8', tileDay.includes('#3838BDF8'), tileDay);
check('плитка Н — индиго #42818CF8', tileNight.includes('#42818CF8'), tileNight);
check('плитка В — зелёная #294ADE80', tileOff.includes('#294ADE80'), tileOff);
check(
  'плитка «сегодня» — яркая светлая рамка 2dp',
  /android:width="2dp"/.test(tileToday) && tileToday.includes('#F2FFFFFF'),
  tileToday,
);

/* --- Точки категорий и пилюля «+N» --- */

const EVENT_DOT_DRAWABLES = {
  widget_event_dot_work: '#38BDF8',
  widget_event_dot_personal: '#4ADE80',
  widget_event_dot_important: '#FB7185',
  widget_event_dot_birthday: '#C084FC',
  widget_event_dot_health: '#FBBF24',
  widget_event_dot: '#8FD8FF',
};

Object.entries(EVENT_DOT_DRAWABLES).forEach(([name, color]) => {
  const status = readXml(join(resDir, 'drawable', `${name}.xml`));
  check(
    `drawable ${name}: круглая точка 6dp ${color}`,
    status.ok
      && status.text.includes('<shape')
      && /android:shape="oval"/.test(status.text)
      && status.text.includes(color)
      && /android:width="6dp"/.test(status.text),
    status.error,
  );
});

const morePill = readXml(join(resDir, 'drawable', 'widget_more_pill.xml'));
check(
  'drawable widget_more_pill: стеклянная пилюля «+N»',
  morePill.ok && morePill.text.includes('#33FFFFFF') && /android:radius="10dp"/.test(morePill.text),
  morePill.error,
);

check(
  'strings: aero_widget_tasks_empty на месте',
  strings.includes('aero_widget_tasks_empty'),
);

/* ===== Тест 11: статический валидатор RemoteViews ===== */

console.log('\nТест 11 — RemoteViews: белый список тегов, типы View и отсутствие ?attr/');

/**
 * Белый список классов, которые Android разрешает инфлейтить в RemoteViews
 * (все помечены @RemoteView). Всё остальное лаунчер инфлейтить не умеет и
 * падает с InflateException «Class not allowed to be inflated …».
 */
const REMOTEVIEWS_WHITELIST = new Set([
  'LinearLayout', 'FrameLayout', 'RelativeLayout', 'GridLayout',
  'TextView', 'ImageView', 'Button', 'ImageButton',
  'ProgressBar', 'AnalogClock', 'Chronometer', 'TextClock',
  'ViewFlipper', 'ListView', 'GridView', 'StackView', 'ViewStub',
]);

/** Теги, которых в RemoteViews быть не может: android.view.View / android.widget.Space. */
const REMOTEVIEWS_FORBIDDEN_TAGS = new Set(['View', 'Space']);

/** Методы без @RemotableViewMethod: через setInt/setBoolean их вызывать нельзя. */
const NON_REMOTE_METHODS = new Set([
  'setEllipsize', 'setMaxLines', 'setMinLines', 'setMaxEms', 'setMinEms',
  'setMaxWidth', 'setMaxHeight', 'setMinWidth', 'setMinHeight',
  'setSingleLine', 'setIncludeFontPadding', 'setLineSpacing', 'setLetterSpacing',
  'setTextAppearance', 'setTextSize', 'setTypeface', 'setPaintFlags',
  'setShadowLayer', 'setHighlightColor', 'setFilters', 'setMovementMethod',
  'setTransformationMethod', 'setInputType', 'setImeOptions',
  'setPrivateImeOptions', 'setAutoLinkMask', 'setLayoutParams', 'setTag',
  'setFreezesText', 'setBreakStrategy', 'setHyphenationFrequency',
  'setFontFeatureSettings', 'setAllCaps', 'setJustificationMode',
  'setElegantTextHeight', 'setFallbackLineSpacing', 'setHorizontallyScrolling',
]);

/** Методы RemoteViews, которым нужен строго ImageView (или его наследник). */
const IMAGE_RESOURCE_METHODS = new Set([
  'setImageViewResource', 'setImageViewBitmap', 'setImageViewIcon', 'setImageViewUri',
]);

/** Методы RemoteViews, которым нужен строго TextView (или наследник). */
const TEXT_RESOURCE_METHODS = new Set([
  'setTextViewText', 'setTextViewTextSize', 'setTextColor', 'setTextColorStateList',
]);

const IMAGE_TARGETS = new Set(['ImageView', 'ImageButton']);
const TEXT_TARGETS = new Set(['TextView', 'Button', 'TextClock']);

const stripXmlComments = (text) => text.replace(/<!--[\s\S]*?-->/g, '');

/** Все открывающие теги файла с номерами строк (комментарии вырезаны заранее). */
function collectTags(raw) {
  const clean = stripXmlComments(raw);
  const tagRe = /<\s*([A-Za-z0-9_.:-]+)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)\s*>/g;
  const tags = [];
  let match = tagRe.exec(clean);

  while (match !== null) {
    tags.push({
      name: match[1],
      attrs: match[2],
      selfClosing: match[3] === '/',
      line: clean.slice(0, match.index).split('\n').length,
    });
    match = tagRe.exec(clean);
  }

  return tags;
}

/** id → набор классов View, в которых он встречается внутри одного макета. */
function layoutIdTypes(raw) {
  const types = new Map();

  collectTags(raw).forEach((tag) => {
    const idMatch = /android:id\s*=\s*"@\+?id\/([A-Za-z0-9_]+)"/.exec(tag.attrs);
    if (!idMatch) return;

    const id = idMatch[1];
    if (!types.has(id)) types.set(id, new Set());
    types.get(id).add(tag.name);
  });

  return types;
}

/** Вызовы views.setXxx(...) из Java-исходника с разобранными аргументами. */
function extractRemoteViewCalls(source) {
  const calls = [];
  const startRe = /views\.(set[A-Za-z0-9]+)\s*\(/g;
  let match = startRe.exec(source);

  while (match !== null) {
    let index = startRe.lastIndex;
    let depth = 1;
    let currentArgs = '';
    const args = [];

    while (index < source.length && depth > 0) {
      const char = source[index];
      if (char === '(') {
        depth += 1;
        currentArgs += char;
      } else if (char === ')') {
        depth -= 1;
        if (depth === 0) break;
        currentArgs += char;
      } else if (char === ',' && depth === 1) {
        args.push(currentArgs.trim());
        currentArgs = '';
      } else {
        currentArgs += char;
      }
      index += 1;
    }

    if (currentArgs.trim()) args.push(currentArgs.trim());
    calls.push({ method: match[1], args, index: match.index });
    match = startRe.exec(source);
  }

  return calls;
}

/** Массивы R.id.* из провайдера: FRAME_IDS, TASK_ROWS, SHIFT_TILES… */
function collectIdArrays(source) {
  const arrays = new Map();
  const arrayRe = /static\s+final\s+int\[\]\s+([A-Z][A-Z0-9_]*)\s*=\s*\{([\s\S]*?)\}/g;
  let match = arrayRe.exec(source);

  while (match !== null) {
    arrays.set(match[1], [...match[2].matchAll(/R\.id\.([A-Za-z0-9_]+)/g)].map((item) => item[1]));
    match = arrayRe.exec(source);
  }

  return arrays;
}

/* --- Все макеты и drawable виджета --- */

const layoutDir = join(resDir, 'layout');
const drawableDir = join(resDir, 'drawable');

const widgetLayoutFiles = readdirSync(layoutDir)
  .filter((name) => /^widget_.*\.xml$/.test(name))
  .sort();

const widgetDrawableFiles = readdirSync(drawableDir)
  .filter((name) => /^widget_.*\.xml$/.test(name))
  .sort();

check(
  'валидатор: найдены макеты виджета (compact / medium / large)',
  ['widget_aero_compact.xml', 'widget_aero_medium.xml', 'widget_aero_large.xml']
    .every((name) => widgetLayoutFiles.includes(name)),
  widgetLayoutFiles.join(', '),
);
check('валидатор: найдены drawable виджета', widgetDrawableFiles.length >= 10, String(widgetDrawableFiles.length));

/** id → { layoutName → Set(классы) } — общая матрица типов для всех макетов. */
const idTypeMatrix = new Map();
const layoutTypesById = new Map();

widgetLayoutFiles.forEach((layoutName) => {
  const raw = readFileSync(join(layoutDir, layoutName), 'utf8');
  const types = layoutIdTypes(raw);
  layoutTypesById.set(layoutName, types);

  types.forEach((tagSet, id) => {
    if (!idTypeMatrix.has(id)) idTypeMatrix.set(id, new Map());
    idTypeMatrix.get(id).set(layoutName, tagSet);
  });
});

/**
 * Проверяет, что id объявлен в макетах строго разрешёнными классами.
 * Возвращает массив человекочитаемых проблем.
 */
function checkTargetType(id, allowed, snippet) {
  const problems = [];
  const layouts = idTypeMatrix.get(id);
  if (!layouts) return problems;

  layouts.forEach((tagSet, layoutName) => {
    const ok = [...tagSet].some((tag) => allowed.has(tag));
    if (!ok) {
      problems.push(
        `${snippet}: R.id.${id} в ${layoutName} — <${[...tagSet].join('|')}>, а нужен ${[...allowed].join('/')}`,
      );
    }
  });

  return problems;
}



/* --- 11.1 Аудит макетов: белый список тегов RemoteViews --- */

/** Полный аудит одного макета виджета: список нарушений правил RemoteViews. */
function auditLayoutProblems(raw) {
  const problems = [];

  if (!stripXmlComments(raw).includes('xmlns:android="http://schemas.android.com/apk/res/android"')) {
    problems.push('нет объявления xmlns:android');
  }

  collectTags(raw).forEach((tag) => {
    const aliased = /^(androidx|com\.google|android\.support)\./.test(tag.name);

    if (REMOTEVIEWS_FORBIDDEN_TAGS.has(tag.name) || aliased) {
      problems.push(
        `строка ${tag.line}: <${tag.name}> не @RemoteView — замените на ImageView / FrameLayout / LinearLayout`,
      );
    } else if (!REMOTEVIEWS_WHITELIST.has(tag.name)) {
      problems.push(`строка ${tag.line}: тег <${tag.name}> вне белого списка RemoteViews`);
    }

    if (/\?\s*(?:android:)?attr\//.test(tag.attrs)) {
      problems.push(`строка ${tag.line}: <${tag.name}> ссылается на атрибут темы (?attr/…) — лаунчер его не разрешит`);
    }
    if (/android:theme\s*=/.test(tag.attrs)) {
      problems.push(`строка ${tag.line}: <${tag.name}> задаёт android:theme — тема приложения лаунчеру недоступна`);
    }
    if (/\sstyle\s*=\s*"@(?:android:)?style\//.test(tag.attrs)) {
      problems.push(`строка ${tag.line}: <${tag.name}> использует @style — RemoteViews не поддерживает стили`);
    }
  });

  return problems;
}

widgetLayoutFiles.forEach((layoutName) => {
  const raw = readFileSync(join(layoutDir, layoutName), 'utf8');
  const problems = auditLayoutProblems(raw);

  check(`RemoteViews ${layoutName}: только разрешённые теги и атрибуты`, problems.length === 0, problems.join('; '));
  check(
    `RemoteViews ${layoutName}: нет <View>, <Space>, androidx.* и CardView`,
    !/<(View|Space|androidx\.[A-Za-z.]+|com\.google\.[A-Za-z.]+|CardView)\s/.test(stripXmlComments(raw)),
  );
});

check(
  'RemoteViews: точки категорий widget_task_dot_1..3 — строго <ImageView>',
  [1, 2, 3]
    .flatMap((number) => [...(idTypeMatrix.get(`widget_task_dot_${number}`)?.values() ?? [])])
    .flatMap((tagSet) => [...tagSet])
    .every((tag) => tag === 'ImageView'),
  JSON.stringify([...idTypeMatrix.keys()].filter((id) => id.startsWith('widget_task_dot'))),
);

/* Самопроверка валидатора: он обязан ловить именно те нарушения, из-за которых
   лаунчер выдаёт «Не удалось добавить виджет.». */

const PROBE_XMLNS = 'xmlns:android="http://schemas.android.com/apk/res/android"';
const probeLayout = (body) => `<?xml version="1.0" encoding="utf-8"?><FrameLayout ${PROBE_XMLNS}>${body}</FrameLayout>`;

check(
  'валидатор: ловит <View> (причина краша 71d43d7)',
  auditLayoutProblems(probeLayout('<View android:id="@+id/bad" android:layout_width="6dp" android:layout_height="6dp" />')).length > 0,
);
check(
  'валидатор: ловит <Space>',
  auditLayoutProblems(probeLayout('<Space android:layout_width="6dp" android:layout_height="6dp" />')).length > 0,
);
check(
  'валидатор: ловит <androidx.*>',
  auditLayoutProblems(probeLayout('<androidx.cardview.widget.CardView android:layout_width="1dp" android:layout_height="1dp" />')).length > 0,
);
check(
  'валидатор: ловит ?attr/ и @style',
  auditLayoutProblems(probeLayout('<TextView android:layout_width="wrap_content" android:layout_height="wrap_content" android:textColor="?attr/colorPrimary" />')).length > 0
    && auditLayoutProblems(probeLayout('<TextView style="@style/AppTheme" android:layout_width="wrap_content" android:layout_height="wrap_content" />')).length > 0,
);
check(
  'валидатор: корректный макет проблем не даёт',
  auditLayoutProblems(probeLayout('<ImageView android:id="@+id/ok" android:layout_width="6dp" android:layout_height="6dp" android:src="@drawable/widget_event_dot_work" />')).length === 0,
);

/* --- 11.2 Аудит drawable виджета: без ?attr/ и с валидными цветами --- */

const DRAWABLE_ROOTS = new Set(['shape', 'layer-list', 'vector', 'selector', 'inset']);
const SHAPE_KINDS = new Set(['rectangle', 'oval', 'line', 'ring']);
const COLOR_VALUE = /^(#[0-9A-Fa-f]{3,8}|@(?:android:)?color\/[A-Za-z0-9_]+)$/;

widgetDrawableFiles.forEach((drawableName) => {
  const status = readXml(join(drawableDir, drawableName));
  const problems = [];

  if (!status.ok) {
    problems.push(status.error);
  } else {
    const tags = collectTags(status.text);
    const rootName = tags[0]?.name ?? '';

    if (!DRAWABLE_ROOTS.has(rootName)) {
      problems.push(`корневой тег <${rootName}> не подходит для RemoteViews`);
    }
    if (/\?\s*(?:android:)?attr\//.test(status.text)) {
      problems.push('ссылка на атрибут темы (?attr/…)');
    }

    tags.forEach((tag) => {
      if (tag.name === 'shape') {
        const shapeKind = /android:shape\s*=\s*"([a-zA-Z]+)"/.exec(tag.attrs)?.[1];
        if (shapeKind && !SHAPE_KINDS.has(shapeKind)) {
          problems.push(`строка ${tag.line}: <shape android:shape="${shapeKind}"> — неизвестная форма`);
        }
      }

      [...tag.attrs.matchAll(/android:(?:color|startColor|endColor|centerColor)\s*=\s*"([^"]*)"/g)]
        .forEach((colorMatch) => {
          if (!COLOR_VALUE.test(colorMatch[1])) {
            problems.push(`строка ${tag.line}: некорректный цвет «${colorMatch[1]}»`);
          }
        });
    });
  }

  check(`drawable ${drawableName}: валиден и RemoteViews-совместим`, problems.length === 0, problems.join('; '));
});

check(
  'drawable: все точки категорий — <shape android:shape="oval"> 6dp',
  widgetDrawableFiles
    .filter((name) => name.startsWith('widget_event_dot'))
    .every((name) => {
      const text = readFileSync(join(drawableDir, name), 'utf8');
      return /android:shape="oval"/.test(text) && /android:width="6dp"/.test(text);
    }),
);

/* --- 11.3 Аудит вызовов RemoteViews в AeroWidgetProvider --- */

const providerCalls = extractRemoteViewCalls(provider);
const providerIdArrays = collectIdArrays(provider);

/** R.id.x | ARRAY[index] → массив имён id, к которым применяется действие. */
function resolveCallIds(argument) {
  const direct = /^R\.id\.([A-Za-z0-9_]+)$/.exec(argument);
  if (direct) return [direct[1]];

  const fromArray = /^([A-Z][A-Z0-9_]*)\s*\[/.exec(argument);
  if (fromArray) return providerIdArrays.get(fromArray[1]) ?? [];

  return [];
}

const unknownIdProblems = [];
const imageTypeProblems = [];
const textTypeProblems = [];
const backgroundProblems = [];
const nonRemoteProblems = [];

providerCalls.forEach((call) => {
  const ids = resolveCallIds(call.args[0] ?? '');
  const snippet = `views.${call.method}(${call.args.join(', ')})`;

  ids.forEach((id) => {
    if (!idTypeMatrix.has(id)) {
      unknownIdProblems.push(`${snippet}: R.id.${id} нет ни в одном макете виджета`);
    }
  });

  if (IMAGE_RESOURCE_METHODS.has(call.method)) {
    ids.forEach((id) => imageTypeProblems.push(...checkTargetType(id, IMAGE_TARGETS, snippet)));
    if (/^0+$/.test((call.args[1] ?? '').trim())) imageTypeProblems.push(`${snippet}: ресурс 0`);
  }

  if (TEXT_RESOURCE_METHODS.has(call.method)) {
    ids.forEach((id) => textTypeProblems.push(...checkTargetType(id, TEXT_TARGETS, snippet)));
  }

  if (call.method !== 'setInt' && call.method !== 'setBoolean') return;

  const remoteMethod = /^"([A-Za-z0-9_]+)"$/.exec((call.args[1] ?? '').trim())?.[1] ?? '';

  if (NON_REMOTE_METHODS.has(remoteMethod)) {
    nonRemoteProblems.push(`${snippet}: ${remoteMethod} не помечен @RemotableViewMethod`);
  }

  if (remoteMethod === 'setBackgroundResource') {
    if (/^0+$/.test((call.args[2] ?? '').trim())) backgroundProblems.push(`${snippet}: setBackgroundResource(0)`);
    ids.forEach((id) => {
      if (!idTypeMatrix.has(id)) backgroundProblems.push(`${snippet}: R.id.${id} нет в макетах`);
    });
  }
});

check(
  'provider: все R.id.* из RemoteViews есть в макетах виджета',
  providerCalls.length > 0 && unknownIdProblems.length === 0,
  unknownIdProblems.join('; '),
);
check(
  'provider: setImageViewResource только на <ImageView>, ресурс не 0',
  imageTypeProblems.length === 0,
  imageTypeProblems.join('; '),
);
check(
  'provider: setTextViewText / setTextColor только на <TextView>',
  textTypeProblems.length === 0,
  textTypeProblems.join('; '),
);
check(
  'provider: setBackgroundResource получает валидный ненулевой drawable',
  backgroundProblems.length === 0,
  backgroundProblems.join('; '),
);
check(
  'provider: нет неремотабельных методов через setInt/setBoolean',
  nonRemoteProblems.length === 0,
  nonRemoteProblems.join('; '),
);
check(
  'provider: точки задач красятся через setImageViewResource',
  provider.includes('views.setImageViewResource(TASK_DOTS[index], pickEventDotRes(task.categoryColor))'),
);
check(
  'provider: bindTodayTasks и applyLegacyTodayTasks защищены try/catch + Log.e',
  /private static void bindTodayTasks[\s\S]{0,2600}?catch \(Exception error\)[\s\S]{0,240}?Log\.e\(TAG, "Не удалось нарисовать блок задач на сегодня"/
    .test(provider)
    && /private static void applyLegacyTodayTasks[\s\S]{0,900}?catch \(Exception error\)[\s\S]{0,240}?Log\.e\(TAG, "Не удалось собрать задачи на сегодня из старого снимка"/
    .test(provider),
);
check(
  'provider: onUpdate и onAppWidgetOptionsChanged не падают целиком',
  /int\[\] appWidgetIds\)[\s\S]{0,600}?catch \(Exception error\)/.test(provider)
    && /onAppWidgetOptionsChanged\([\s\S]{0,500}?catch \(Exception error\)/.test(provider),
);
check(
  'provider: воскресенье в WEEKDAY_TITLES — строго «ВС»',
  /WEEKDAY_TITLES\s*=\s*\{\s*"ПН",\s*"ВТ",\s*"СР",\s*"ЧТ",\s*"ПТ",\s*"СБ",\s*"ВС",?\s*\}/.test(provider),
);
check(
  'state.js: WEEKDAY_SHORT_UPPER — ПН…ВС без «ВН»',
  JSON.stringify(state.WEEKDAY_SHORT_UPPER) === '["ПН","ВТ","СР","ЧТ","ПТ","СБ","ВС"]'
    && !stateSource.includes('"ВН"'),
  JSON.stringify(state.WEEKDAY_SHORT_UPPER),
);

/* --- 11.4 info: initialLayout и размеры --- */

const initialLayoutName = /android:initialLayout="@layout\/([A-Za-z0-9_]+)"/.exec(info)?.[1] ?? '';
check(
  'info: initialLayout указывает на существующий макет виджета',
  initialLayoutName !== '' && widgetLayoutFiles.includes(`${initialLayoutName}.xml`),
  initialLayoutName,
);

const widgetInfoRoot = collectTags(info)[0] ?? { name: '', attrs: '' };
check('info: корневой тег <appwidget-provider>', widgetInfoRoot.name === 'appwidget-provider', widgetInfoRoot.name);
check(
  'info: размеры и ячейки — корректные положительные dp',
  /android:minWidth="\d+dp"/.test(widgetInfoRoot.attrs)
    && /android:minHeight="\d+dp"/.test(widgetInfoRoot.attrs)
    && /android:minResizeWidth="\d+dp"/.test(widgetInfoRoot.attrs)
    && /android:minResizeHeight="\d+dp"/.test(widgetInfoRoot.attrs)
    && Number(/android:targetCellWidth="(\d+)"/.exec(widgetInfoRoot.attrs)?.[1] ?? 0) >= 1
    && Number(/android:targetCellHeight="(\d+)"/.exec(widgetInfoRoot.attrs)?.[1] ?? 0) >= 1,
  widgetInfoRoot.attrs.replace(/\s+/g, ' '),
);

/* ===== Итог ===== */

console.log(`\nИтого: ${passed} успешно, ${failed} провалено`);
if (failed > 0) process.exitCode = 1;
