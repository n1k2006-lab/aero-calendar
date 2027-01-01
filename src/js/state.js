/**
 * state.js — единое хранилище Aero Calendar.
 *
 * Контракт данных (см. .clinerules):
 *  - даты — ISO (YYYY-MM-DD), время — HH:MM;
 *  - ключ localStorage — aero_calendar_v1;
 *  - любое изменение сразу сохраняется и рассылает событие перерисовки UI
 *    (подписчикам через subscribe() и глобально как 'aero:state-change').
 */

export const STORAGE_KEY = 'aero_calendar_v1';
export const STATE_EVENT = 'aero:state-change';
export const SEASON_MODES = ['auto', 'winter', 'spring', 'summer', 'autumn'];
/**
 * Ручной предпросмотр фазы суток (Настройки → Внешний вид):
 * 'auto' — по реальному времени, иначе фаза включается принудительно.
 */
export const DAY_PHASE_OVERRIDES = ['auto', 'dawn', 'day', 'dusk', 'night'];
export const ALARM_MELODY_IDS = ['crystal', 'aero', 'soft', 'chime'];
/**
 * Стили прозрачности нативного виджета (Часть 3):
 *  - glass    — лёгкое полупрозрачное стекло с оттенком погоды (по умолчанию);
 *  - solid    — плотный глянцевый Aero для ярких и пёстрых обоев;
 *  - floating — без общей рамки: часы, погода и пилюли задач парят на обоях.
 */
export const WIDGET_STYLES = ['glass', 'solid', 'floating'];
/**
 * Стиль интерфейса (Настройки → Внешний вид и ощущения):
 *  - airy — «Воздушное Aero»: светлое голубое хрустальное стекло (по умолчанию);
 *  - dark — «Тёмное стекло»: глубокие тёмные полупрозрачные панели.
 * Значение живёт в <html data-glass-theme="..."> и читается aero.css/seasons.css.
 */
export const GLASS_THEMES = ['airy', 'dark'];
/**
 * Тип фона приложения (Настройки → Внешний вид и ощущения):
 *  - photo    — фотореалистичные сезонные пейзажи (public/bg/*.jpg|webp);
 *  - gradient — прежние сезонные градиенты без фотографий.
 * Значение живёт в <html data-bg-style="..."> и читается seasons.css:
 * в режиме photo поверх градиента плавно проявляется слой .seasons-photos,
 * в режиме gradient он скрыт. Если файлов картинок нет (404), слой остаётся
 * невидимым и пользователь видит аккуратные градиенты.
 */
export const BG_STYLES = ['photo', 'gradient'];
/**
 * Фоновая музыка сезонов (Вивальди, «Времена года»):
 *  - seasonMusicEnabled — по умолчанию false, чтобы приложение не заиграло
 *    внезапно при первом запуске (Android WebView блокирует автозапуск);
 *  - seasonMusicVolume  — громкость 0..100, по умолчанию 35%.
 * Значения читает src/js/season-music.js, UI — шапка и Настройки.
 */
export const DEFAULT_SEASON_MUSIC_VOLUME = 35;

/* ===== Цветные категории событий =====
   Каждая запись получает тег category (см. normalizeEvent): в сетке месяца
   точки событий красятся в цвет категории, в карточке дня появляется
   аккуратный цветной бейдж, а в форме записи — ряд стеклянных пилюль выбора.
   Значения color — единственный источник цвета для CSS (--dot-color). */
export const EVENT_CATEGORIES = {
  work: { id: 'work', label: 'Работа', color: '#38bdf8' },
  personal: { id: 'personal', label: 'Личное', color: '#4ade80' },
  important: { id: 'important', label: 'Важное', color: '#fb7185' },
  birthday: { id: 'birthday', label: 'День рождения', color: '#c084fc' },
  health: { id: 'health', label: 'Здоровье', color: '#fbbf24' },
};

/** Порядок пилюль выбора категории в форме добавления/редактирования записи. */
export const EVENT_CATEGORY_IDS = ['work', 'personal', 'important', 'birthday', 'health'];

/** Категория по умолчанию: старые события без поля получают «Личное». */
export const DEFAULT_EVENT_CATEGORY = 'personal';

/** Категория записи: неизвестное или битое значение сводим к «Личному». */
export function normalizeEventCategory(value) {
  return typeof value === 'string' && EVENT_CATEGORIES[value] ? value : DEFAULT_EVENT_CATEGORY;
}

/* ===== Сменный рабочий график (подменные смены) =====
   Словарь shifts в состоянии: { 'YYYY-MM-DD': 'work' | 'day' | 'night' | 'off' }.
   Смены живут отдельно от событий: это разметка графика, а не записи дня. */
export const SHIFT_TYPES = {
  work: { id: 'work', short: 'Р', label: 'Рабочий', accent: '#f59e0b', bg: 'rgba(245, 158, 11, 0.22)' },
  day: { id: 'day', short: 'Д', label: 'День', accent: '#38bdf8', bg: 'rgba(56, 189, 248, 0.22)' },
  night: { id: 'night', short: 'Н', label: 'Ночь', accent: '#818cf8', bg: 'rgba(129, 140, 248, 0.26)' },
  off: { id: 'off', short: 'В', label: 'Выходной', accent: '#4ade80', bg: 'rgba(74, 222, 128, 0.16)' },
};

/** ПОРЯДОК КНОПОК-КИСТЕЙ: Р · Д · Н · В. */
export const SHIFT_IDS = ['work', 'day', 'night', 'off'];

/** Рабочие смены: «Р», «Д» и «Н». «В» — выходной. */
export const WORKING_SHIFT_IDS = ['work', 'day', 'night'];

/** Заголовки недели для полоски в виджете (понедельник — первый день). */
export const WEEKDAY_SHORT_UPPER = ['ПН', 'ВТ', 'СР', 'ЧТ', 'ПТ', 'СБ', 'ВС'];

/** Сколько дней по умолчанию раскладывает автозаполнение по циклу. */
export const DEFAULT_SHIFT_CYCLE_DAYS = 60;

/** Верхняя граница автозаполнения: год вперёд — уже перебор. */
export const MAX_SHIFT_CYCLE_DAYS = 366;

/** Смена по идентификатору: всё постороннее превращается в null. */
export function normalizeShiftId(value) {
  return typeof value === 'string' && SHIFT_TYPES[value] ? value : null;
}

/** Рабочий ли день: «Р», «Д» и «Н» — да, «В» и пустая отметка — нет. */
export function isWorkingShift(shiftId) {
  return WORKING_SHIFT_IDS.includes(shiftId);
}

/** Словарь смен: только ISO-даты и известные типы смен, остальное отбрасываем. */
export function normalizeShifts(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const result = {};

  Object.entries(source).forEach(([key, value]) => {
    if (!ISO_DATE_RE.test(key)) return;
    const shiftId = normalizeShiftId(value);
    if (!shiftId) return;
    result[key] = shiftId;
  });

  return result;
}

/**
 * Полоска недели для календаря и Android-виджета: ровно 7 дней с ПН по ВС.
 * Возвращает массив { dateKey, weekdayShort, dayNumber, isToday, shiftId,
 * shiftShort, isWorking }. isToday — день отсчёта (по умолчанию реальный сегодня).
 */
export function computeWeekShifts(shifts, refDate = new Date()) {
  const source = shifts && typeof shifts === 'object' ? shifts : {};
  const base = refDate instanceof Date && !Number.isNaN(refDate.getTime()) ? refDate : new Date();
  const mondayOffset = (base.getDay() + 6) % 7;
  const monday = new Date(base.getFullYear(), base.getMonth(), base.getDate() - mondayOffset);
  const todayKey = formatISODate(base);

  const days = [];
  for (let index = 0; index < 7; index += 1) {
    const date = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + index);
    const dateKey = formatISODate(date);
    const shiftId = normalizeShiftId(source[dateKey]);

    days.push({
      dateKey,
      weekdayShort: WEEKDAY_SHORT_UPPER[index],
      dayNumber: date.getDate(),
      isToday: dateKey === todayKey,
      shiftId,
      shiftShort: shiftId ? SHIFT_TYPES[shiftId].short : '',
      isWorking: isWorkingShift(shiftId),
    });
  }

  return days;
}

/**
 * Скользящие дни графика для виджета: ровно daysCount дней, начиная со
 * refDate (индекс 0 — сегодня). Прошедшие дни в полоску не попадают, поэтому
 * на рабочем столе всегда видны ближайшие смены.
 */
export function computeUpcomingShifts(shifts, refDate = new Date(), daysCount = 7) {
  const source = shifts && typeof shifts === 'object' ? shifts : {};
  const base = refDate instanceof Date && !Number.isNaN(refDate.getTime()) ? refDate : new Date();
  const numericDays = Math.round(Number(daysCount));
  const total = Number.isFinite(numericDays)
    ? Math.max(1, Math.min(MAX_SHIFT_CYCLE_DAYS, numericDays))
    : 7;

  const days = [];
  for (let index = 0; index < total; index += 1) {
    const date = new Date(base.getFullYear(), base.getMonth(), base.getDate() + index);
    const dateKey = formatISODate(date);
    const shiftId = normalizeShiftId(source[dateKey]);

    days.push({
      dateKey,
      // Реальный день недели именно этой даты, а не позиция в неделе
      weekdayShort: WEEKDAY_SHORT_UPPER[(date.getDay() + 6) % 7],
      dayNumber: date.getDate(),
      isToday: index === 0,
      shiftId,
      shiftShort: shiftId ? SHIFT_TYPES[shiftId].short : '',
      isWorking: isWorkingShift(shiftId),
    });
  }

  return days;
}

/**
 * Полоска «Сегодня + 6 дней» по сохранённому графику — данные для виджета.
 * Первый элемент всегда сегодняшний день с isToday: true.
 */
export function getUpcomingWeekShifts(refDate = new Date(), daysCount = 7) {
  return computeUpcomingShifts(state.shifts, refDate, daysCount);
}

/* ===== Настройки ИИ-ассистента (Этап 3) ===== */
// OpenAI-совместимый шлюз и модель по умолчанию: после установки APK они уже
// стоят в настройках, но пользователь может заменить их на любые свои —
// сохранённые значения не откатываются на официальный DeepSeek.
export const DEFAULT_AI_BASE_URL = 'https://ai.starimg.ru/v1';
export const DEFAULT_AI_MODEL = 'deepseek-v4.1-flash-1214';

/* ===== Часть 2: цепочка бесплатных моделей и резервный шлюз ===== */

/** Резервные модели основного шлюза — включаются при 429/таймауте/снятии модели. */
export const DEFAULT_AI_FALLBACK_MODELS = [
  'google/gemma-3-27b-it:free',
  'meta-llama/llama-3.3-70b-instruct:free',
  'qwen/qwen3-32b:free',
];

/** Больше 8 резервных моделей держать бессмысленно: чат будет «думать» слишком долго. */
export const AI_FALLBACK_LIMIT = 8;

/**
 * Пресеты провайдеров: один клик в настройках подставляет Base URL, основную
 * модель и список бесплатных резервных моделей.
 */
export const AI_PROVIDER_PRESETS = {
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter (Бесплатно)',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'openrouter/free',
    fallbackModels: [
      'google/gemma-3-27b-it:free',
      'meta-llama/llama-3.3-70b-instruct:free',
      'qwen/qwen3-32b:free',
      'deepseek/deepseek-r1-0528:free',
    ],
  },
  groq: {
    id: 'groq',
    label: 'Groq (Быстрый Free)',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'llama-3.3-70b-versatile',
    fallbackModels: ['llama-3.1-8b-instant', 'gemma2-9b-it'],
  },
  starimg: {
    id: 'starimg',
    label: 'StarImg / DeepSeek',
    baseUrl: 'https://ai.starimg.ru/v1',
    model: 'deepseek-v4.1-flash-1214',
    fallbackModels: [],
  },
};

/** Порядок чипсов-пресетов в настройках. */
export const AI_PROVIDER_PRESET_IDS = ['openrouter', 'groq', 'starimg'];

/* ===== Часть 3: RSS-новости и утренний радио-брифинг ===== */

export const NEWS_CATEGORY_IDS = ['world', 'tech', 'auto', 'finance'];
export const NEWS_CUSTOM_URL_LIMIT = 10;

/** RSS-ленты по умолчанию: 4 категории, все включены. */
export const DEFAULT_NEWS_FEEDS = [
  {
    id: 'world',
    label: 'Главное',
    enabled: true,
    urls: [
      'https://news.google.com/rss?hl=ru&gl=RU&ceid=RU:ru',
      'https://lenta.ru/rss/news',
    ],
  },
  {
    id: 'tech',
    label: 'Технологии',
    enabled: true,
    urls: [
      'https://habr.com/ru/rss/best/daily/?fl=ru',
      'https://www.ixbt.com/export/news.rss',
    ],
  },
  {
    id: 'auto',
    label: 'Авто и жизнь',
    enabled: true,
    urls: ['https://www.onliner.by/feed'],
  },
  {
    id: 'finance',
    label: 'Финансы и крипта',
    enabled: true,
    urls: [
      'https://rssexport.rbc.ru/rbcnews/news/30/full.rss',
      'https://forklog.com/feed/',
    ],
  },
];

/** Все категории включены — значение по умолчанию. */
export function defaultNewsCategories() {
  return { world: true, tech: true, auto: true, finance: true };
}

/** Пользовательская RSS-ссылка: только http(s), иначе пустая строка. */
export function normalizeRssUrl(value) {
  const cleaned = String(value ?? '').trim();
  if (!cleaned || !/^https?:\/\//i.test(cleaned)) return '';

  try {
    const url = new URL(cleaned);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    return url.toString();
  } catch (error) {
    return '';
  }
}

/** Категории новостей: отсутствующее значение считается включённым. */
export function normalizeNewsCategories(value) {
  const source = value && typeof value === 'object' ? value : {};
  const result = {};
  NEWS_CATEGORY_IDS.forEach((id) => {
    result[id] = source[id] !== false;
  });
  return result;
}

/** Свои RSS-ссылки: валидные http(s), без дубликатов, максимум 10. */
export function normalizeCustomRssUrls(value) {
  const list = Array.isArray(value) ? value : [];
  const result = [];

  for (const item of list) {
    const url = normalizeRssUrl(item);
    if (!url || result.includes(url)) continue;
    result.push(url);
    if (result.length >= NEWS_CUSTOM_URL_LIMIT) break;
  }

  return result;
}



/* ===== Голосовые настройки (Этап 4) ===== */
export const AI_SPEECH_RATES = [0.9, 1, 1.15, 1.3];
export const DEFAULT_AI_SPEECH_RATE = 1;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const WEEKDAY_NUMBERS = [1, 2, 3, 4, 5, 6, 7];

/* ===== Работа с датами ===== */

export function formatISODate(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return formatISODate(new Date());
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

export function parseISODate(iso) {
  const [year, month, day] = String(iso ?? '').split('-').map(Number);
  if (!year || !month || !day) return new Date();
  return new Date(year, month - 1, day);
}

export const todayISO = () => formatISODate(new Date());

/* ===== Идентификаторы и нормализация ===== */

function createId(prefix) {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export function createDefaultState() {
  const today = todayISO();
  return {
    selectedDate: today,
    seasonMode: 'auto', // "auto" | "winter" | "spring" | "summer" | "autumn"
    city: { name: 'Авто', lat: null, lon: null },
    // RSS-новости: включённые категории и свои ссылки (Часть 3)
    newsCategories: defaultNewsCategories(),
    customRssUrls: [],
    deepseekApiKey: '',
    aiBaseUrl: DEFAULT_AI_BASE_URL,
    aiModel: DEFAULT_AI_MODEL,
    // Резервные бесплатные модели основного шлюза (автопереключение при 429)
    aiFallbackModels: [...DEFAULT_AI_FALLBACK_MODELS],
    // Резервный провайдер: используется, если основной недоступен (401/403/сеть)
    aiBackupBaseUrl: '',
    aiBackupApiKey: '',
    aiBackupModel: '',
    aiAutoSpeak: false,
    aiSpeechRate: DEFAULT_AI_SPEECH_RATE,
    aiVoiceUri: '',
    // Режим микрофона Android: системное окно распознавания (стабильнее)
    // либо собственный Aero-оверлей поверх приложения
    aiNativePopup: true,
    // Офлайн-парсер быстрых команд: таймеры, будильники, простые события и
    // погода выполняются мгновенно, без интернета и без ключа API
    aiOfflineParser: true,
    // Системные «Часы» Android: будильники и таймеры уходят в нативное приложение
    useSystemClock: true,
    // Тихая установка по умолчанию выключена: «Часы» открываются, чтобы было видно результат
    systemClockSkipUi: false,
    // Атмосфера времени суток поверх сезонов: рассвет, закат и звёздная ночь
    dayPhaseEnabled: true,
    // Ручной предпросмотр фазы для наглядности: auto | dawn | day | dusk | night
    dayPhaseOverride: 'auto',
    // «Живое стекло»: блики на панелях мягко реагируют на наклон устройства
    liveGlassEnabled: true,
    // Тактильный отклик: нативный performHapticFeedback или navigator.vibrate
    hapticsEnabled: true,
    // Стиль прозрачности нативного виджета: glass | solid | floating
    widgetStyle: 'glass',
    // Стиль интерфейса: airy — воздушное Aero-стекло, dark — тёмное стекло
    glassTheme: 'airy',
    // Прозрачность стекла в процентах: 0 — плотное матовое стекло,
    // 60 — хрустальный баланс (дефолт), 100 — максимальная прозрачность.
    // Живёт вместе со стилем: ползунок в «Внешний вид и ощущения».
    glassTransparency: 60,
    // Фон приложения: photo — фотореалистичный сезонный пейзаж (дефолт),
    // gradient — только сезонные градиенты
    bgStyle: 'photo',
    // Фоновая музыка сезонов: выключена по умолчанию (автозапуск в WebView
    // заблокирован), громкость — 35% от максимума
    seasonMusicEnabled: false,
    seasonMusicVolume: DEFAULT_SEASON_MUSIC_VOLUME,
    events: [
      // Тестовые события на сегодня — для проверки вёрстки на этапе 1
      {
        id: createId('evt'),
        title: 'Планёрка команды',
        date: today,
        time: '09:30',
        type: 'event',
        category: 'work',
        completed: false,
        notes: 'Обсудить релиз Aero Calendar',
      },
      {
        id: createId('evt'),
        title: 'Позвонить по работе',
        date: today,
        time: '18:00',
        type: 'reminder',
        category: 'work',
        completed: false,
        notes: '',
      },
    ],
    alarms: [],
    // Сменный график: { 'YYYY-MM-DD': 'work' | 'day' | 'night' | 'off' }.
    // Пустой словарь — график ещё не размечен.
    shifts: {},
  };
}

function normalizeSpeechRate(value) {
  const rate = Number(value);
  return AI_SPEECH_RATES.includes(rate) ? rate : DEFAULT_AI_SPEECH_RATE;
}

/**
 * Прозрачность стекла: целое число 0..100.
 *  - 0   — плотное матовое стекло (максимальный blur);
 *  - 60  — хрустальный баланс по умолчанию;
 *  - 100 — максимальная прозрачность (подложка почти невидима).
 * Отсутствующее или битое значение ('abc', NaN, undefined) заменяется дефолтом,
 * дробные — округляются, выход за диапазон — обрезается.
 */
export function normalizeGlassTransparency(value) {
  if (!Number.isFinite(Number(value))) return 60;
  return Math.max(0, Math.min(100, Math.round(Number(value))));
}

/**
 * Громкость сезонной музыки: целое число 0..100.
 * Отсутствующее или битое значение ('abc', NaN, null, undefined) заменяется
 * дефолтом 35, дробное — округляется, выход за диапазон обрезается
 * (−10 → 0, 140 → 100), чтобы ползунок в Настройках не уехал за пределы.
 */
export function normalizeSeasonMusicVolume(value) {
  if (value === null || value === undefined || value === '') return DEFAULT_SEASON_MUSIC_VOLUME;
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return DEFAULT_SEASON_MUSIC_VOLUME;
  return Math.max(0, Math.min(100, Math.round(numeric)));
}

/* ===== Нормализация настроек ИИ ===== */

/**
 * Модель: латиница, цифры, точка, дефис, подчёркивание, слэш и двоеточие
 * (deepseek-v4.1-flash-1214, google/gemma-3-27b-it:free).
 */
const AI_MODEL_RE = /^[\w.\-/:]+$/;

/**
 * Приводит Base URL к виду `https://host/путь` без завершающих слэшей и без
 * хвостов `/chat/completions` и `/models`.
 * Любой корректный http(s)-адрес сохраняется как есть — кастомный шлюз вроде
 * https://ai.starimg.ru/v1 никогда не откатывается на официальный DeepSeek.
 * Пустое или битое значение заменяется дефолтом.
 */
export function normalizeAiBaseUrl(value) {
  const cleaned = String(value ?? '')
    .replace(/\s+/g, '')
    .replace(/\/(?:chat\/completions|models)\/?$/i, '')
    .replace(/\/+$/, '');

  if (!cleaned) return DEFAULT_AI_BASE_URL;

  try {
    const url = new URL(cleaned);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return DEFAULT_AI_BASE_URL;
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  } catch (error) {
    return DEFAULT_AI_BASE_URL;
  }
}

/** Пустое или недопустимое имя модели заменяется дефолтным. */
export function normalizeAiModel(value) {
  const cleaned = String(value ?? '').trim();
  return cleaned && AI_MODEL_RE.test(cleaned) ? cleaned : DEFAULT_AI_MODEL;
}

/**
 * Список резервных моделей: принимает массив или строку из textarea
 * (по одной на строку / через запятую). Дубликаты убираются, лимит — 8.
 */
export function normalizeFallbackModels(value) {
  const list = Array.isArray(value)
    ? value
    : String(value ?? '').split(/[\n,;]+/u);

  const result = [];
  for (const item of list) {
    const cleaned = String(item ?? '').trim();
    if (!cleaned || !AI_MODEL_RE.test(cleaned)) continue;
    const model = normalizeAiModel(cleaned);
    if (result.includes(model)) continue;
    result.push(model);
    if (result.length >= AI_FALLBACK_LIMIT) break;
  }
  return result;
}

/** Опциональный Base URL резервного шлюза: пустое значение остаётся пустым. */
export function normalizeBackupBaseUrl(value) {
  const cleaned = String(value ?? '')
    .replace(/\s+/g, '')
    .replace(/\/(?:chat\/completions|models)\/?$/i, '')
    .replace(/\/+$/, '');

  if (!cleaned) return '';

  try {
    const url = new URL(cleaned);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  } catch (error) {
    return '';
  }
}

/** Опциональная модель резервного шлюза: пустое значение остаётся пустым. */
export function normalizeBackupModel(value) {
  const cleaned = String(value ?? '').trim();
  return cleaned && AI_MODEL_RE.test(cleaned) ? cleaned : '';
}

function normalizeEvent(raw) {
  const event = raw && typeof raw === 'object' ? raw : {};
  return {
    id: typeof event.id === 'string' && event.id ? event.id : createId('evt'),
    title: typeof event.title === 'string' && event.title.trim() ? event.title.trim() : 'Без названия',
    date: ISO_DATE_RE.test(event.date) ? event.date : todayISO(),
    // Время необязательно: пустая строка = запись без времени («весь день»).
    time: typeof event.time === 'string' && TIME_RE.test(event.time) ? event.time : '',
    type: event.type === 'reminder' ? 'reminder' : 'event',
    // Миграция: у старых записей поля нет — становится «Личное»
    category: normalizeEventCategory(event.category),
    completed: Boolean(event.completed),
    notes: typeof event.notes === 'string' ? event.notes : '',
  };
}

function normalizeAlarm(raw) {
  const alarm = raw && typeof raw === 'object' ? raw : {};
  const days = Array.isArray(alarm.days)
    ? [...new Set(alarm.days.map(Number).filter((day) => WEEKDAY_NUMBERS.includes(day)))].sort((a, b) => a - b)
    : [];
  return {
    id: typeof alarm.id === 'string' && alarm.id ? alarm.id : createId('alm'),
    time: TIME_RE.test(alarm.time) ? alarm.time : '07:00',
    label: typeof alarm.label === 'string' && alarm.label.trim() ? alarm.label.trim() : 'Будильник',
    days,
    enabled: alarm.enabled !== false,
    date: ISO_DATE_RE.test(alarm.date) ? alarm.date : null,
    melody: ALARM_MELODY_IDS.includes(alarm.melody) ? alarm.melody : 'crystal',
  };
}

function normalizeState(raw) {
  const fallback = createDefaultState();
  if (!raw || typeof raw !== 'object') return fallback;

  return {
    selectedDate: ISO_DATE_RE.test(raw.selectedDate) ? raw.selectedDate : fallback.selectedDate,
    seasonMode: SEASON_MODES.includes(raw.seasonMode) ? raw.seasonMode : 'auto',
    city: {
      name: typeof raw.city?.name === 'string' && raw.city.name.trim() ? raw.city.name.trim() : 'Авто',
      lat: Number.isFinite(raw.city?.lat) ? raw.city.lat : null,
      lon: Number.isFinite(raw.city?.lon) ? raw.city.lon : null,
    },
    // Миграция: в старых сохранениях полей нет — все категории включены
    newsCategories: normalizeNewsCategories(raw.newsCategories),
    customRssUrls: normalizeCustomRssUrls(raw.customRssUrls),
    deepseekApiKey: typeof raw.deepseekApiKey === 'string' ? raw.deepseekApiKey : '',
    aiBaseUrl: normalizeAiBaseUrl(raw.aiBaseUrl),
    aiModel: normalizeAiModel(raw.aiModel),
    // Миграция: в старых сохранениях списка нет — подставляем бесплатный резерв,
    // явно очищенный пользователем список [] остаётся пустым.
    aiFallbackModels: raw.aiFallbackModels === undefined || raw.aiFallbackModels === null
      ? [...DEFAULT_AI_FALLBACK_MODELS]
      : normalizeFallbackModels(raw.aiFallbackModels),
    aiBackupBaseUrl: normalizeBackupBaseUrl(raw.aiBackupBaseUrl),
    aiBackupApiKey: typeof raw.aiBackupApiKey === 'string' ? raw.aiBackupApiKey.trim() : '',
    aiBackupModel: normalizeBackupModel(raw.aiBackupModel),
    aiAutoSpeak: Boolean(raw.aiAutoSpeak),
    aiSpeechRate: normalizeSpeechRate(raw.aiSpeechRate),
    aiVoiceUri: typeof raw.aiVoiceUri === 'string' ? raw.aiVoiceUri.trim() : '',
    // Миграция: в старых сохранениях поля нет — включаем системное окно
    // микрофона Android (popup: true), оно не обрывает слова на полуслове.
    aiNativePopup: raw.aiNativePopup !== false,
    // Миграция: в старых сохранениях поля нет — офлайн-парсер включён
    aiOfflineParser: raw.aiOfflineParser !== false,
    // Миграция: в старых сохранениях полей нет — системные «Часы» включены,
    // а тихая установка выключена (экран «Часов» открывается как подтверждение)
    useSystemClock: raw.useSystemClock !== false,
    systemClockSkipUi: raw.systemClockSkipUi === true,
    // Миграция: в старых сохранениях полей нет — атмосфера, живое стекло
    // и тактильный отклик включены по умолчанию
    dayPhaseEnabled: raw.dayPhaseEnabled !== false,
    // Неизвестный или отсутствующий предпросмотр фазы — «Авто» по времени суток
    dayPhaseOverride: DAY_PHASE_OVERRIDES.includes(raw.dayPhaseOverride) ? raw.dayPhaseOverride : 'auto',
    liveGlassEnabled: raw.liveGlassEnabled !== false,
    hapticsEnabled: raw.hapticsEnabled !== false,
    // Миграция: неизвестный или отсутствующий стиль виджета — «лёгкое стекло»
    widgetStyle: WIDGET_STYLES.includes(raw.widgetStyle) ? raw.widgetStyle : 'glass',
    // Миграция: в старых сохранениях поля нет (или значение битое) — «Воздушное Aero»
    glassTheme: GLASS_THEMES.includes(raw.glassTheme) ? raw.glassTheme : 'airy',
    // Миграция: поля нет или оно битое — 60% («Кристалл»), иначе целое 0..100
    glassTransparency: normalizeGlassTransparency(raw.glassTransparency),
    // Миграция: в старых сохранениях поля нет — включаем фото-пейзажи
    bgStyle: BG_STYLES.includes(raw.bgStyle) ? raw.bgStyle : 'photo',
    // Миграция: музыки сезонов в старых сохранениях нет — выключена, 35%.
    // Явно включённая пользователем музыка сохраняется между запусками.
    seasonMusicEnabled: raw.seasonMusicEnabled === true,
    seasonMusicVolume: normalizeSeasonMusicVolume(raw.seasonMusicVolume),
    events: Array.isArray(raw.events) ? raw.events.map(normalizeEvent) : [],
    alarms: Array.isArray(raw.alarms) ? raw.alarms.map(normalizeAlarm) : [],
    // Миграция: в старых сохранениях словаря смен нет — график пуст
    shifts: normalizeShifts(raw.shifts),
  };
}

/* ===== Хранилище ===== */

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return createDefaultState();
    return normalizeState(JSON.parse(raw));
  } catch (error) {
    console.warn('[state] Не удалось прочитать сохранённые данные:', error);
    return createDefaultState();
  }
}

let state = loadState();
const listeners = new Set();

function persist() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (error) {
    console.warn('[state] Не удалось сохранить данные в localStorage:', error);
  }
}

function emit(meta = {}) {
  listeners.forEach((listener) => {
    try {
      listener(state, meta);
    } catch (error) {
      console.error('[state] Ошибка в подписчике:', error);
    }
  });

  if (typeof document !== 'undefined') {
    document.dispatchEvent(new CustomEvent(STATE_EVENT, { detail: { state, meta } }));
  }
}

/** Актуальное состояние (только для чтения). */
export function getState() {
  return state;
}

/** Подписка на изменения. Возвращает функцию отписки. */
export function subscribe(listener) {
  if (typeof listener !== 'function') return () => {};
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function commit(mutate, meta = {}) {
  const draft = JSON.parse(JSON.stringify(state));
  mutate(draft);
  state = normalizeState(draft);
  persist();
  emit(meta);
  return state;
}

/* ===== Действия ===== */

export function setSelectedDate(date) {
  const next = ISO_DATE_RE.test(date) ? date : todayISO();
  return commit((draft) => {
    draft.selectedDate = next;
  }, { type: 'selected-date', date: next });
}

export function setSeasonMode(mode) {
  const next = SEASON_MODES.includes(mode) ? mode : 'auto';
  return commit((draft) => {
    draft.seasonMode = next;
  }, { type: 'season-mode', mode: next });
}

export function setCity(city = {}) {
  return commit((draft) => {
    draft.city = {
      name: typeof city.name === 'string' ? city.name : draft.city.name,
      lat: Number.isFinite(city.lat) ? city.lat : draft.city.lat,
      lon: Number.isFinite(city.lon) ? city.lon : draft.city.lon,
    };
  }, { type: 'city' });
}

export function setApiKey(key) {
  return commit((draft) => {
    draft.deepseekApiKey = typeof key === 'string' ? key.trim() : '';
  }, { type: 'api-key' });
}

/**
 * Настройки RSS-новостей: включённые категории (частичное обновление) и
 * пользовательские ссылки. Нормализация сразу чистит невалидные URL.
 */
export function setNewsSettings({ newsCategories, customRssUrls } = {}) {
  return commit((draft) => {
    if (newsCategories && typeof newsCategories === 'object') {
      draft.newsCategories = normalizeNewsCategories({ ...draft.newsCategories, ...newsCategories });
    }
    if (customRssUrls !== undefined) {
      draft.customRssUrls = normalizeCustomRssUrls(customRssUrls);
    }
  }, { type: 'news-settings' });
}

/**
 * Настройки ИИ-ассистента: базовый адрес API, модель, автоозвучка,
 * скорость речи и выбранный голос. Пустые значения возвращают дефолты.
 * Любой корректный http(s)-Base URL и любое допустимое имя модели сохраняются.
 */
export function setAiSettings({
  baseUrl,
  model,
  fallbackModels,
  autoSpeak,
  speechRate,
  voiceUri,
  nativePopup,
  offlineParser,
  backupBaseUrl,
  backupApiKey,
  backupModel,
} = {}) {
  return commit((draft) => {
    if (typeof baseUrl === 'string') draft.aiBaseUrl = normalizeAiBaseUrl(baseUrl);
    if (typeof model === 'string') draft.aiModel = normalizeAiModel(model);
    // Резервные модели: массив или строка из textarea — нормализуем и дедуплицируем
    if (fallbackModels !== undefined) draft.aiFallbackModels = normalizeFallbackModels(fallbackModels);
    if (typeof autoSpeak === 'boolean') draft.aiAutoSpeak = autoSpeak;
    if (speechRate !== undefined) draft.aiSpeechRate = normalizeSpeechRate(speechRate);
    if (typeof voiceUri === 'string') draft.aiVoiceUri = voiceUri.trim();
    // true — системное окно микрофона Android, false — фоновый Aero-оверлей
    if (typeof nativePopup === 'boolean') draft.aiNativePopup = nativePopup;
    // true — быстрые команды разбираются офлайн, false — всегда запрос к ИИ
    if (typeof offlineParser === 'boolean') draft.aiOfflineParser = offlineParser;
    // Резервный провайдер: пустые строки отключают резерв
    if (typeof backupBaseUrl === 'string') draft.aiBackupBaseUrl = normalizeBackupBaseUrl(backupBaseUrl);
    if (typeof backupApiKey === 'string') draft.aiBackupApiKey = backupApiKey.trim();
    if (typeof backupModel === 'string') draft.aiBackupModel = normalizeBackupModel(backupModel);
  }, { type: 'ai-settings' });
}

/**
 * Восстанавливает снимок событий и будильников (кнопка «Отменить изменения» ИИ).
 * Проходит через commit(), поэтому данные сразу сохраняются и UI перерисовывается.
/**
 * Системные «Часы» Android: отправлять ли будильники и таймеры в нативное
 * приложение и ставить их тихо, без открытия экрана «Часов».
 */
export function setClockSettings({ useSystemClock, systemClockSkipUi } = {}) {
  return commit((draft) => {
    if (typeof useSystemClock === 'boolean') draft.useSystemClock = useSystemClock;
    if (typeof systemClockSkipUi === 'boolean') draft.systemClockSkipUi = systemClockSkipUi;
  }, { type: 'clock-settings' });
}

/**
 * Внешний вид и ощущения: атмосфера времени суток (и её ручной предпросмотр),
 * «живое стекло» от гироскопа, тактильный отклик, стиль прозрачности виджета,
 * стиль интерфейса («Воздушное Aero» / «Тёмное стекло»), прозрачность стекла
 * (0..100 — ползунок «Прозрачность стекла»), тип фона
 * (photo — сезонные пейзажи / gradient — только градиенты) и фоновая музыка
 * сезонов (вкл/выкл + громкость 0..100).
 * Все переключатели по умолчанию включены, стиль виджета — «лёгкое стекло»,
 * стиль интерфейса — «воздушное Aero», прозрачность — 60%, фон — пейзаж,
 * музыка сезонов — выключена с громкостью 35%.
 */
export function setVisualSettings({
  dayPhaseEnabled,
  dayPhaseOverride,
  liveGlassEnabled,
  hapticsEnabled,
  widgetStyle,
  glassTheme,
  glassTransparency,
  bgStyle,
  seasonMusicEnabled,
  seasonMusicVolume,
} = {}) {
  return commit((draft) => {
    if (typeof dayPhaseEnabled === 'boolean') draft.dayPhaseEnabled = dayPhaseEnabled;
    if (DAY_PHASE_OVERRIDES.includes(dayPhaseOverride)) draft.dayPhaseOverride = dayPhaseOverride;
    if (typeof liveGlassEnabled === 'boolean') draft.liveGlassEnabled = liveGlassEnabled;
    if (typeof hapticsEnabled === 'boolean') draft.hapticsEnabled = hapticsEnabled;
    if (WIDGET_STYLES.includes(widgetStyle)) draft.widgetStyle = widgetStyle;
    // Неизвестный стиль интерфейса игнорируется: остаётся текущий (по умолчанию airy)
    if (GLASS_THEMES.includes(glassTheme)) draft.glassTheme = glassTheme;
    // Прозрачность: любое конечное число обрезается в 0..100 и округляется
    if (glassTransparency !== undefined && glassTransparency !== null) {
      draft.glassTransparency = normalizeGlassTransparency(glassTransparency);
    }
    // Фон: photo | gradient, неизвестное значение не трогает текущий выбор
    if (BG_STYLES.includes(bgStyle)) draft.bgStyle = bgStyle;
    // Музыка сезонов: включение сохраняется сразу, громкость обрезается в 0..100
    if (typeof seasonMusicEnabled === 'boolean') draft.seasonMusicEnabled = seasonMusicEnabled;
    if (seasonMusicVolume !== undefined) {
      draft.seasonMusicVolume = normalizeSeasonMusicVolume(seasonMusicVolume);
    }
  }, { type: 'visual-settings' });
}

/**
 * Восстанавливает снимок событий и будильников (кнопка «Отменить изменения» ИИ).
 * Проходит через commit(), поэтому данные сразу сохраняются и UI перерисовывается.
 */
export function restoreEventsAndAlarms(snapshot = {}) {
  return commit((draft) => {
    if (Array.isArray(snapshot.events)) draft.events = JSON.parse(JSON.stringify(snapshot.events));
    if (Array.isArray(snapshot.alarms)) draft.alarms = JSON.parse(JSON.stringify(snapshot.alarms));
  }, { type: 'restore-snapshot' });
}

export function addEvent(input = {}) {
  const event = normalizeEvent(input);
  commit((draft) => {
    draft.events.push(event);
  }, { type: 'event-add', id: event.id });
  return event;
}

export function updateEvent(id, patch = {}) {
  return commit((draft) => {
    draft.events = draft.events.map((event) => (event.id === id ? { ...event, ...patch } : event));
  }, { type: 'event-update', id });
}

export function removeEvent(id) {
  return commit((draft) => {
    draft.events = draft.events.filter((event) => event.id !== id);
  }, { type: 'event-remove', id });
}

export function toggleEventCompleted(id) {
  return commit((draft) => {
    draft.events = draft.events.map((event) => (
      event.id === id ? { ...event, completed: !event.completed } : event
    ));
  }, { type: 'event-toggle', id });
}

/* ===== Сменный рабочий график ===== */

/**
 * Ставит смену на дату. Повторный тап тем же типом и shiftId === null
 * снимают отметку — так работает и «Ластик», и тап по уже отмеченному дню.
 * @param {string} dateKey — ISO-дата YYYY-MM-DD
 * @param {'work'|'day'|'night'|'off'|null} shiftId
 */
export function setShift(dateKey, shiftId) {
  const key = ISO_DATE_RE.test(String(dateKey ?? '')) ? String(dateKey) : null;
  if (!key) return state;

  const requested = normalizeShiftId(shiftId);
  const clear = requested === null || state.shifts[key] === requested;

  return commit((draft) => {
    if (!draft.shifts || typeof draft.shifts !== 'object') draft.shifts = {};
    if (clear) delete draft.shifts[key];
    else draft.shifts[key] = requested;
  }, { type: 'shift-set', date: key, shift: clear ? null : requested });
}

/**
 * Автозаполнение графика по циклу: раскладывает pattern (например
 * ['day','night','off','off'] или ['work','work','off','off']) вперёд от
 * startDateKey на daysCount дней (по умолчанию 60).
 * overwrite: false — уже отмеченные дни не трогаем.
 */
export function applyShiftCycle({
  startDateKey,
  pattern,
  daysCount = DEFAULT_SHIFT_CYCLE_DAYS,
  overwrite = true,
} = {}) {
  const cycle = (Array.isArray(pattern) ? pattern : [])
    .map((item) => normalizeShiftId(item))
    .filter((item) => Boolean(item));

  if (!cycle.length) return state;

  const startIso = ISO_DATE_RE.test(String(startDateKey ?? '')) ? String(startDateKey) : todayISO();
  const start = parseISODate(startIso);
  const numericDays = Math.round(Number(daysCount));
  const total = Number.isFinite(numericDays)
    ? Math.max(1, Math.min(MAX_SHIFT_CYCLE_DAYS, numericDays))
    : DEFAULT_SHIFT_CYCLE_DAYS;

  const applied = {};
  for (let index = 0; index < total; index += 1) {
    const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + index);
    const key = formatISODate(date);
    if (!overwrite && state.shifts[key]) continue;
    applied[key] = cycle[index % cycle.length];
  }

  return commit((draft) => {
    if (!draft.shifts || typeof draft.shifts !== 'object') draft.shifts = {};
    Object.entries(applied).forEach(([key, shiftId]) => {
      draft.shifts[key] = shiftId;
    });
  }, { type: 'shift-cycle', count: Object.keys(applied).length, overwrite: overwrite !== false });
}

/**
 * Очищает разметку графика конкретного месяца.
 * @param {number} year — например, 2027
 * @param {number} month — номер месяца как в Date (0 = январь)
 */
export function clearMonthShifts(year, month) {
  const safeYear = Number(year);
  const safeMonth = Number(month);
  if (!Number.isInteger(safeYear) || !Number.isInteger(safeMonth) || safeMonth < 0 || safeMonth > 11) {
    return state;
  }

  const prefix = `${String(safeYear).padStart(4, '0')}-${String(safeMonth + 1).padStart(2, '0')}-`;
  const removed = Object.keys(state.shifts).filter((key) => key.startsWith(prefix)).length;

  return commit((draft) => {
    if (!draft.shifts) return;
    Object.keys(draft.shifts).forEach((key) => {
      if (key.startsWith(prefix)) delete draft.shifts[key];
    });
  }, { type: 'shifts-clear', year: safeYear, month: safeMonth, removed });
}

/** Полоска текущей недели (ПН…ВС) по сохранённому графику. */
export function getCurrentWeekShifts(refDate = new Date()) {
  return computeWeekShifts(state.shifts, refDate);
}

export function addAlarm(input = {}) {
  const alarm = normalizeAlarm(input);
  commit((draft) => {
    draft.alarms.push(alarm);
  }, { type: 'alarm-add', id: alarm.id });
  return alarm;
}

export function updateAlarm(id, patch = {}) {
  return commit((draft) => {
    draft.alarms = draft.alarms.map((alarm) => (alarm.id === id ? { ...alarm, ...patch } : alarm));
  }, { type: 'alarm-update', id });
}

export function removeAlarm(id) {
  return commit((draft) => {
    draft.alarms = draft.alarms.filter((alarm) => alarm.id !== id);
  }, { type: 'alarm-remove', id });
}

export function resetState() {
  state = createDefaultState();
  persist();
  emit({ type: 'reset' });
  return state;
}

/* ===== Селекторы ===== */

/** События дня, отсортированные по времени. */
export function getEventsByDate(date) {
  return state.events
    .filter((event) => event.date === date)
    .sort((a, b) => a.time.localeCompare(b.time) || a.title.localeCompare(b.title, 'ru'));
}

/** Все события, сгруппированные по дате (для сетки месяца). */
export function getEventsMap() {
  const map = new Map();
  state.events.forEach((event) => {
    if (!map.has(event.date)) map.set(event.date, []);
    map.get(event.date).push(event);
  });
  return map;
}

/** Смена дня: 'work' | 'day' | 'night' | 'off' | null. */
export function getShift(date) {
  return normalizeShiftId(state.shifts?.[date]);
}

/** Копия словаря смен для сетки месяца. */
export function getShiftsMap() {
  return { ...state.shifts };
}
