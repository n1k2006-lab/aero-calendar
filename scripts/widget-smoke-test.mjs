/**
 * widget-smoke-test.mjs — автономная проверка моста нативного Aero-виджета.
 *
 * Проверяет:
 *  - buildWidgetSnapshot(): отбор задач на сегодня и 3 дня вперёд, сортировку,
 *    отсечение вчерашних и далёких событий, форматирование температуры;
 *  - дедупликацию updateSnapshot() и обработку consumePendingAction() → 'voice'
 *    через мок Capacitor.Plugins.AeroWidget;
 *  - наличие и базовую XML-валидность всех нативных Android-файлов виджета.
 *
 * Запуск: npm run test:widget (node scripts/widget-smoke-test.mjs)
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

const xmlFiles = ['info', 'compact', 'medium', 'large', 'bg', 'orb', 'chip', 'mic', 'strings', 'manifest'];

xmlFiles.forEach((key) => {
  const status = readXml(files[key]);
  check(`XML ${key}: файл есть и корректен`, status.ok, status.error);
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

check('info: minWidth 180dp', /android:minWidth="180dp"/.test(info));
check('info: minHeight 60dp', /android:minHeight="60dp"/.test(info));
check('info: minResize 180×56dp', /android:minResizeWidth="180dp"/.test(info) && /android:minResizeHeight="56dp"/.test(info));
check('info: targetCell 4×2', /android:targetCellWidth="4"/.test(info) && /android:targetCellHeight="2"/.test(info));
check('info: resizeMode horizontal|vertical', /android:resizeMode="horizontal\|vertical"/.test(info));
check('info: updatePeriodMillis 1800000', /android:updatePeriodMillis="1800000"/.test(info));
check('info: widgetCategory home_screen', /android:widgetCategory="home_screen"/.test(info));
check('info: initialLayout — medium', /android:initialLayout="@layout\/widget_aero_medium"/.test(info));
check('info: описание виджета из строк', /android:description="@string\/aero_widget_description"/.test(info));

check('compact: дата, температура, строка задачи, микрофон', ['widget_date', 'widget_temp', 'widget_task_line', 'widget_mic_btn', 'widget_root']
  .every((id) => compact.includes(`@+id/${id}`)));
check('compact: кнопка микрофона 44dp', /@\+id\/widget_mic_btn"[\s\S]{0,160}android:layout_width="44dp"/.test(compact));
check('compact: задача в одну строку с ellipsize', /@\+id\/widget_task_line"[\s\S]{0,400}android:ellipsize="end"/.test(compact));

check('medium: три строки задач', /@\+id\/widget_task_row_3/.test(medium) && !/@\+id\/widget_task_row_4/.test(medium));
check('medium: город и иконка погоды', medium.includes('@+id/widget_city') && medium.includes('@+id/widget_weather_icon'));
check('medium: кнопка микрофона 46dp', /@\+id\/widget_mic_btn"[\s\S]{0,160}android:layout_width="46dp"/.test(medium));

check('large: шесть строк задач', /@\+id\/widget_task_row_6/.test(large) && !/@\+id\/widget_task_row_7/.test(large));
check('large: день недели, описание погоды, город', ['widget_weekday', 'widget_weather_desc', 'widget_city']
  .every((id) => large.includes(`@+id/${id}`)));
check('large: кнопка микрофона 48dp', /@\+id\/widget_mic_btn"[\s\S]{0,160}android:layout_width="48dp"/.test(large));

check('drawable bg: тёмно-ледяной градиент', bg.includes('#CC0F2234') && bg.includes('#DE091624'));
check('drawable bg: рамка и блик', bg.includes('#55FFFFFF') && bg.includes('#33FFFFFF') && bg.includes('#00FFFFFF'));
check('drawable bg: скругление 22dp', /android:radius="22dp"/.test(bg));
check('drawable orb: бирюзовый градиент и ободок', /android:type="radial"/.test(orb) && orb.includes('#77FFFFFF'));
check('drawable chip: подложка задачи', chip.includes('#1FFFFFFF') && chip.includes('#24FFFFFF') && /android:radius="12dp"/.test(chip));
check('drawable mic: вектор 24dp', /<vector/.test(mic) && /android:width="24dp"/.test(mic));

check(
  'strings: aero_widget_description',
  strings.includes('aero_widget_description') && strings.includes('Адаптивный Aero-виджет'),
);

check('provider: наследует AppWidgetProvider', /extends AppWidgetProvider/.test(provider));
check('provider: выбор макета по minHeight', provider.includes('OPTION_APPWIDGET_MIN_HEIGHT')
  && provider.includes('OPTION_APPWIDGET_MIN_WIDTH'));
check('provider: пороги 110/200 и ширина города 220', /HEIGHT_MEDIUM = 110/.test(provider)
  && /HEIGHT_LARGE = 200/.test(provider) && /WIDTH_CITY = 220/.test(provider));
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

/* ===== Итог ===== */

console.log(`\nИтого: ${passed} успешно, ${failed} провалено`);
if (failed > 0) process.exitCode = 1;
