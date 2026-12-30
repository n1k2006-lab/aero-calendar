/**
 * local-parser.js — встроенный офлайн-парсер быстрых команд Aero Calendar.
 *
 * Часть 1 трёхслойной архитектуры ассистента: мгновенно (0 мс, без интернета и
 * без API-ключа) выполняет повседневные голосовые и текстовые команды, а всё
 * сложное возвращает как { matched: false }, чтобы ai-assistant.js передал
 * фразу нейросети.
 *
 * Чистый модуль: без DOM, сети, таймеров и импортов — легко тестируется в Node.
 *
 * Контракт:
 *   parseLocalCommand(rawText, { now, events, alarms, weather, cityName })
 *     → { matched: false }
 *     → { matched: true, intent, reply, actions, uiAction? }
 *
 * Интенты: set_timer, add_alarm, add_event, read_schedule, read_weather, ui_action.
 */

/* ===== Ограничения ===== */

const MIN_TIMER_SECONDS = 1;
const MAX_TIMER_SECONDS = 86400;
const MAX_LABEL_LENGTH = 80;

/* ===== Числительные прописью ===== */

const NUMBER_WORDS = {
  ноль: 0,
  один: 1,
  одна: 1,
  одну: 1,
  одного: 1,
  два: 2,
  две: 2,
  двух: 2,
  три: 3,
  трех: 3,
  четыре: 4,
  пять: 5,
  пяти: 5,
  шесть: 6,
  семь: 7,
  восемь: 8,
  девять: 9,
  десять: 10,
  десяти: 10,
  одиннадцать: 11,
  двенадцать: 12,
  тринадцать: 13,
  четырнадцать: 14,
  пятнадцать: 15,
  пятнадцати: 15,
  шестнадцать: 16,
  семнадцать: 17,
  восемнадцать: 18,
  девятнадцать: 19,
  двадцать: 20,
  двадцати: 20,
  тридцать: 30,
  тридцати: 30,
  сорок: 40,
  сорока: 40,
  пятьдесят: 50,
  шестьдесят: 60,
  семьдесят: 70,
  восемьдесят: 80,
  девяносто: 90,
  сто: 100,
};

/** Порядковые числительные: «в половине восьмого», «без пятнадцати восьмого». */
const ORDINAL_WORDS = {
  первого: 1,
  второго: 2,
  третьего: 3,
  четвертого: 4,
  пятого: 5,
  шестого: 6,
  седьмого: 7,
  восьмого: 8,
  девятого: 9,
  десятого: 10,
  одиннадцатого: 11,
  двенадцатого: 12,
};

/** «Полвосьмого» = 7:30: половина следующего часа. */
const HALF_HOUR_WORDS = {
  полпервого: [0, 30],
  полвторого: [1, 30],
  полтретьего: [2, 30],
  полчетвертого: [3, 30],
  полпятого: [4, 30],
  полшестого: [5, 30],
  полседьмого: [6, 30],
  полвосьмого: [7, 30],
  полдевятого: [8, 30],
  полдесятого: [9, 30],
  полодиннадцатого: [10, 30],
  полдвенадцатого: [11, 30],
};

const MONTH_NUMBERS = {
  января: 1,
  февраля: 2,
  марта: 3,
  апреля: 4,
  мая: 5,
  июня: 6,
  июля: 7,
  августа: 8,
  сентября: 9,
  октября: 10,
  ноября: 11,
  декабря: 12,
};

const MONTHS_GENITIVE = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
];

const WEEKDAYS_FULL = [
  'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота', 'воскресенье',
];
const WEEKDAYS_DATIVE = [
  'понедельникам', 'вторникам', 'средам', 'четвергам', 'пятницам', 'субботам', 'воскресеньям',
];

/** Корни дней недели: 1 — понедельник … 7 — воскресенье. */
const WEEKDAY_ROOTS = [
  { day: 1, re: /понедельник/ },
  { day: 2, re: /вторник/ },
  { day: 3, re: /сред/ },
  { day: 4, re: /четверг/ },
  { day: 5, re: /пятниц/ },
  { day: 6, re: /суббот/ },
  { day: 7, re: /воскресен/ },
];

/* ===== Слова-перехватчики: такие фразы уходят в ИИ ===== */

const ESCALATION_PATTERNS = [
  /новост/,
  /что нового/,
  /доброе утро/,
  /брифинг/,
  /перенеси все/,
  /разгрузи/,
  /удали все/,
  /свободное время/,
  /почему/,
  /объясни/,
  /посоветуй/,
  /расскажи про/,
  /придумай/,
  /сравни/,
  /переведи/,
];

/* ===== Работа с датами (локальные копии, чтобы модуль был без зависимостей) ===== */

function toDate(value) {
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

function pad(value) {
  return String(value).padStart(2, '0');
}

function formatISODate(value) {
  const date = toDate(value);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function addDays(value, days) {
  const date = toDate(value);
  date.setDate(date.getDate() + days);
  return date;
}

function addDaysISO(value, days) {
  return formatISODate(addDays(value, days));
}

function formatHHMM(hours, minutes) {
  const h = ((Math.round(Number(hours)) % 24) + 24) % 24;
  const m = Math.min(59, Math.max(0, Math.round(Number(minutes) || 0)));
  return `${pad(h)}:${pad(m)}`;
}

function timeOf(date) {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 1 → «понедельник», 7 → «воскресенье». */
function weekdayFull(dayNumber) {
  return WEEKDAYS_FULL[Math.min(6, Math.max(0, dayNumber - 1))];
}

function pluralRu(count, forms) {
  const mod10 = Math.abs(count) % 10;
  const mod100 = Math.abs(count) % 100;
  if (mod10 === 1 && mod100 !== 11) return forms[0];
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return forms[1];
  return forms[2];
}

function humanDate(iso) {
  const date = toDate(`${iso}T00:00:00`);
  return `${date.getDate()} ${MONTHS_GENITIVE[date.getMonth()]}`;
}

/** 900 → «15 минут», 5400 → «1 час 30 минут», 45 → «45 секунд». */
function formatDurationRu(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const parts = [];
  if (hours) parts.push(`${hours} ${pluralRu(hours, ['час', 'часа', 'часов'])}`);
  if (minutes) parts.push(`${minutes} ${pluralRu(minutes, ['минута', 'минуты', 'минут'])}`);
  if (secs && !hours) parts.push(`${secs} ${pluralRu(secs, ['секунда', 'секунды', 'секунд'])}`);
  return parts.join(' ') || '0 секунд';
}

function humanRepeatDays(days) {
  const list = Array.isArray(days) ? [...new Set(days)].sort((a, b) => a - b) : [];
  if (!list.length) return '';
  if (list.length === 7) return 'каждый день';
  if (list.length === 5 && [1, 2, 3, 4, 5].every((day) => list.includes(day))) return 'по будням';
  if (list.length === 2 && list.includes(6) && list.includes(7)) return 'по выходным';
  if (list.length === 1) return `по ${WEEKDAYS_DATIVE[list[0] - 1]}`;
  return `по ${list.map((day) => WEEKDAYS_DATIVE[day - 1]).join(' и ')}`;
}

/* ===== Нормализация русской речи (после Google STT) ===== */

/** Нижний регистр, чистка пунктуации, числительные прописью → цифры. */
export function normalizeRussianText(rawText) {
  let text = String(rawText ?? '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[«»"'`]/g, ' ')
    .replace(/[—–]/g, ' ')
    .replace(/-/g, ' ')
    .replace(/[^\p{L}\p{N}:.\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!text) return '';

  // «в полночь» / «в полдень» — сразу в каноническое время
  text = text.replace(/(?:^|\s)полночь(?=\s|$)/gu, ' 00:00 ');
  text = text.replace(/(?:^|\s)полдень(?=\s|$)/gu, ' 12:00 ');

  const tokens = text.split(' ').filter(Boolean);
  const prepared = [];

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    const next = tokens[index + 1] ?? '';
    const previous = prepared[prepared.length - 1] ?? '';
    const previousIsNumber = /^\d{1,4}$/.test(previous);

    // полвосьмого → 7 30
    if (HALF_HOUR_WORDS[token]) {
      prepared.push(String(HALF_HOUR_WORDS[token][0]), String(HALF_HOUR_WORDS[token][1]));
      continue;
    }

    // пол восьмого → 7 30
    if (token === 'пол' && ORDINAL_WORDS[next]) {
      prepared.push(String(ORDINAL_WORDS[next] - 1), '30');
      index += 1;
      continue;
    }

    // в половине восьмого → в 7 30
    if ((token === 'половине' || token === 'половина') && ORDINAL_WORDS[next]) {
      prepared.push(String(ORDINAL_WORDS[next] - 1), '30');
      index += 1;
      continue;
    }

    // полчаса / пол часа → 30 минут
    if (token === 'полчаса' || (token === 'пол' && next === 'часа')) {
      prepared.push('30', 'минут');
      if (token === 'пол') index += 1;
      continue;
    }

    // четверть часа → 15 минут
    if (token === 'четверть' && next === 'часа') {
      prepared.push('15', 'минут');
      index += 1;
      continue;
    }

    // полтора часа → 90 минут, полтора минуты → 90 секунд
    if (token === 'полтора' && /^час/.test(next)) {
      prepared.push('90', 'минут');
      index += 1;
      continue;
    }
    if (token === 'полтора' && /^минут/.test(next)) {
      prepared.push('90', 'секунд');
      index += 1;
      continue;
    }

    // минуту / минутку → 1 минута
    if (token === 'минуту' || token === 'минутку') {
      prepared.push('1', 'минута');
      continue;
    }

    // одиночный «час» без числа → 1 час
    if (token === 'час' && !previousIsNumber) {
      prepared.push('1', 'час');
      continue;
    }

    // числительные прописью, включая составные («двадцать пять» → 25)
    const numeric = NUMBER_WORDS[token] ?? ORDINAL_WORDS[token];
    if (numeric !== undefined) {
      let value = Number(numeric);
      while (index + 1 < tokens.length) {
        const nextValue = NUMBER_WORDS[tokens[index + 1]] ?? ORDINAL_WORDS[tokens[index + 1]];
        if (nextValue === undefined) break;
        if (value % 10 === 0 && nextValue > 0 && nextValue < 10) {
          value += Number(nextValue);
          index += 1;
          continue;
        }
        break;
      }
      prepared.push(String(value));
      continue;
    }

    prepared.push(token);
  }

  text = prepared.join(' ').replace(/\s+/g, ' ').trim();

  // «без четверти восемь» → 07:45
  text = text.replace(/без\s+четверти\s+(\d{1,2})/gu, (match, hour) => {
    const value = Number(hour);
    if (!Number.isFinite(value) || value < 1 || value > 24) return match;
    return formatHHMM(value - 1, 45);
  });

  // «без пятнадцати восемь» → 07:45
  text = text.replace(/без\s+(\d{1,2})\s+(\d{1,2})/gu, (match, minutes, hour) => {
    const value = Number(minutes);
    const hours = Number(hour);
    if (!Number.isFinite(value) || value < 1 || value > 59) return match;
    if (!Number.isFinite(hours) || hours < 1 || hours > 24) return match;
    return formatHHMM(hours - 1, 60 - value);
  });

  return text.replace(/\s+/g, ' ').trim();
}

/** Сложная фраза — сразу отдаём нейросети. */
function isComplexRequest(text) {
  return ESCALATION_PATTERNS.some((pattern) => pattern.test(text));
}

/* ===== Извлечение длительности ===== */

const DURATION_RE = /(\d{1,4})\s*(часов|часа|час|минуту|минуты|минут|минута|секунду|секунды|секунд|секунда|мин|сек)(?![\p{L}])/gu;

/**
 * Вытаскивает из текста длительность и возвращает остаток фразы.
 * «1 час 20 минут» → 4800 секунд.
 */
function extractDuration(text) {
  let total = 0;
  let matched = false;

  const rest = String(text ?? '').replace(DURATION_RE, (all, number, unit) => {
    const value = Number(number);
    const normalized = String(unit).toLowerCase();
    if (!Number.isFinite(value)) return all;
    if (normalized.startsWith('час')) total += value * 3600;
    else if (normalized.startsWith('сек')) total += value;
    else total += value * 60;
    matched = true;
    return ' ';
  });

  return { seconds: matched ? total : 0, matched, rest: rest.replace(/\s+/g, ' ').trim() };
}

/** «через 1 час 10 минут духовка» → { seconds: 4200, rest: 'духовка' }. */
function extractRelative(text) {
  const match = /(?:^|\s)через\s+([\s\S]+)$/u.exec(text);
  if (!match) return null;

  const duration = extractDuration(match[1]);
  if (!duration.matched) return null;

  const head = text.slice(0, match.index);
  return {
    seconds: duration.seconds,
    rest: `${head} ${duration.rest}`.replace(/\s+/g, ' ').trim(),
  };
}

/* ===== Очистка подписи (label) ===== */

const LABEL_STOPWORDS = new Set([
  'поставь', 'поставьте', 'поставить', 'запусти', 'запустить', 'включи', 'включить',
  'выключи', 'выключить', 'создай', 'создайте', 'создать', 'сделай', 'сделать',
  'добавь', 'добавьте', 'добавить', 'запиши', 'запишите', 'записать',
  'засеки', 'засечь', 'засекай', 'напомни', 'напомните', 'напомнить',
  'разбуди', 'разбудите', 'разбудить', 'мне', 'пожалуйста', 'это',
  'будильник', 'будильники', 'будильника', 'таймер', 'таймера', 'таймеры',
  'напоминание', 'напоминания', 'событие', 'события', 'запись', 'записи',
  'встречу', 'встреча', 'дело', 'дела', 'задачу', 'задача',
  'на', 'в', 'во', 'к', 'до', 'через', 'за', 'по', 'и', 'а', 'с', 'со', 'от', 'для',
  'сегодня', 'завтра', 'послезавтра', 'утра', 'утром', 'вечера', 'вечером',
  'дня', 'днем', 'ночи', 'ночью', 'после', 'обеда', 'полночь', 'полдень',
  'будням', 'будни', 'выходным', 'каждый', 'каждую', 'день', 'неделю',
  'час', 'часа', 'часов', 'минут', 'минуту', 'минуты', 'минута',
  'секунд', 'секунды', 'секунду', 'секунда', 'этот', 'эту',
  'следующий', 'следующую', 'обратный', 'отсчет', 'потом',
]);

function capitalize(value) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Остаток фразы → «Проверить духовку» (без служебных слов по краям). */
function extractLabel(restText, fallback = '') {
  const tokens = String(restText ?? '')
    .split(' ')
    .map((token) => token.replace(/^[.:]+|[.:]+$/gu, ''))
    .filter((token) => /[\p{L}\p{N}]/u.test(token));

  let changed = true;
  while (changed && tokens.length) {
    changed = false;
    while (tokens.length && LABEL_STOPWORDS.has(tokens[0])) {
      tokens.shift();
      changed = true;
    }
    while (tokens.length && LABEL_STOPWORDS.has(tokens[tokens.length - 1])) {
      tokens.pop();
      changed = true;
    }
  }

  const label = capitalize(tokens.join(' ')).slice(0, MAX_LABEL_LENGTH).trim();
  return label || fallback;
}

/* ===== Время суток и время ЧЧ:ММ ===== */

const DAYPART_PM = /(вечера|вечером|дня|днем|после обеда)/;
const DAYPART_AM = /(утра|утром|ночи|ночью)/;

function daypartFrom(text, fromIndex) {
  const slice = String(text ?? '').slice(fromIndex, fromIndex + 26);
  if (DAYPART_PM.test(slice)) return 'pm';
  if (DAYPART_AM.test(slice)) return 'am';
  return '';
}

function buildTimeText(hours, minutes, daypart) {
  let h = Number(hours);
  const m = Number(minutes) || 0;
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  if (h > 24 || m > 59) return null;
  if (daypart === 'pm' && h < 12) h += 12;
  if (daypart === 'am' && h === 12) h = 0;
  return formatHHMM(h % 24, m);
}

/**
 * Ищет время в нормализованном тексте: «в 7:30», «на 7 30», «в 07.30»,
 * «в 7 утра», «в 8 вечера», «в 3 дня», «в полночь» (после нормализации — 00:00).
 */
function extractTimeInfo(text) {
  const colon = /(?:^|\s)(\d{1,2})[.:](\d{2})(?!\d)/u.exec(text);
  if (colon) {
    const value = buildTimeText(colon[1], colon[2], daypartFrom(text, colon.index + colon[0].length));
    if (value) return { value, raw: colon[0].trim() };
  }

  const spaced = /(?:^|\s)(?:в|на|к)\s+(\d{1,2})\s+(\d{2})(?!\d)/u.exec(text);
  if (spaced) {
    const value = buildTimeText(spaced[1], spaced[2], daypartFrom(text, spaced.index + spaced[0].length));
    if (value) return { value, raw: spaced[0].trim() };
  }

  const bare = /(?:^|\s)(?:в|на|к)\s+(\d{1,2})(?:\s*(?:часов|часа|час)(?![\p{L}]))?(?!\d)/u.exec(text);
  if (bare) {
    const value = buildTimeText(bare[1], 0, daypartFrom(text, bare.index + bare[0].length));
    if (value) return { value, raw: bare[0].trim() };
  }

  const hoursWithDaypart = /(?:^|\s)(\d{1,2})\s*(?:часов|часа|час)\s+(утра|утром|ночи|ночью|дня|днем|вечера|вечером)(?![\p{L}])/u.exec(text);
  if (hoursWithDaypart) {
    const daypart = DAYPART_PM.test(hoursWithDaypart[2]) ? 'pm' : 'am';
    const value = buildTimeText(hoursWithDaypart[1], 0, daypart);
    if (value) return { value, raw: hoursWithDaypart[0].trim() };
  }

  return null;
}

/* ===== Даты ===== */

function resolveWeekday(now, dayNumber) {
  const current = ((now.getDay() + 6) % 7) + 1;
  let diff = (dayNumber - current + 7) % 7;
  if (diff === 0) diff = 7;
  return addDaysISO(now, diff);
}

function nextMonthDayISO(now, day, month) {
  const year = now.getFullYear();
  let date = new Date(year, month - 1, day);
  if (formatISODate(date) < formatISODate(now)) date = new Date(year + 1, month - 1, day);
  return formatISODate(date);
}

function findWeekdayDay(word) {
  const found = WEEKDAY_ROOTS.find((item) => item.re.test(String(word ?? '')));
  return found ? found.day : 0;
}

/**
 * Распознаёт «сегодня», «завтра», «послезавтра», ближайший день недели,
 * «5 января» и «05.01» / «15.01.2027».
 */
function extractDateInfo(text, now) {
  let match = /(?:^|\s)(послезавтра|после завтра)(?=\s|$)/u.exec(text);
  if (match) return { iso: addDaysISO(now, 2), raw: match[0].trim(), kind: 'after-tomorrow' };

  match = /(?:^|\s)завтра(?=\s|$)/u.exec(text);
  if (match) return { iso: addDaysISO(now, 1), raw: match[0].trim(), kind: 'tomorrow' };

  match = /(?:^|\s)сегодня(?=\s|$)/u.exec(text);
  if (match) return { iso: formatISODate(now), raw: match[0].trim(), kind: 'today' };

  match = /(?:^|\s)(?:в|во|на)\s+(?:следующ\S*\s+|эт[уо]\s+)?(понедельник\S*|вторник\S*|сред\S+|четверг\S*|пятниц\S*|суббот\S*|воскресен\S*)/u.exec(text);
  if (match) {
    const day = findWeekdayDay(match[1]);
    if (day) return { iso: resolveWeekday(now, day), raw: match[0].trim(), kind: 'weekday' };
  }

  match = /(?:^|\s)(\d{1,2})\s+(января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)(?:\s+(\d{4}))?/u.exec(text);
  if (match) {
    const day = Number(match[1]);
    const month = MONTH_NUMBERS[match[2]];
    if (day >= 1 && day <= 31 && month) {
      const year = match[3] ? Number(match[3]) : null;
      const iso = year
        ? formatISODate(new Date(year, month - 1, day))
        : nextMonthDayISO(now, day, month);
      return { iso, raw: match[0].trim(), kind: 'month-day' };
    }
  }

  const numericRe = /(\d{1,2})\.(\d{1,2})(?:\.(\d{2,4}))?/gu;
  for (const found of text.matchAll(numericRe)) {
    const day = Number(found[1]);
    const month = Number(found[2]);
    if (!(day >= 1 && day <= 31) || !(month >= 1 && month <= 12)) continue;

    if (!found[3]) {
      const before = text.slice(0, found.index).trimEnd();
      // «в 07.30» — это время, а не дата
      if (/(?:^|\s)(?:в|на|к)$/u.test(before)) continue;
    }

    let year = found[3] ? Number(found[3]) : null;
    if (year !== null && year < 100) year += 2000;
    const iso = year !== null
      ? formatISODate(new Date(year, month - 1, day))
      : nextMonthDayISO(now, day, month);
    return { iso, raw: found[0], kind: 'numeric' };
  }

  return null;
}

/* ===== Повторы будильника ===== */

function weekdayStemDay(word) {
  return findWeekdayDay(word);
}

/** «по будням», «по выходным», «каждый день», «по понедельникам и средам». */
function extractRepeatDays(text) {
  if (/по\s+будн/u.test(text)) return { days: [1, 2, 3, 4, 5] };
  if (/по\s+выходн/u.test(text)) return { days: [6, 7] };
  if (/кажд\S*\s+день/u.test(text) || /ежедневн/u.test(text)) return { days: [1, 2, 3, 4, 5, 6, 7] };

  const tokens = String(text ?? '').split(' ');
  const days = new Set();

  for (let index = 0; index < tokens.length; index += 1) {
    if (tokens[index] !== 'по') continue;
    let cursor = index + 1;
    while (cursor < tokens.length) {
      const day = weekdayStemDay(tokens[cursor]);
      if (day) {
        days.add(day);
        cursor += 1;
        continue;
      }
      if (tokens[cursor] === 'и' || tokens[cursor] === ',') {
        cursor += 1;
        continue;
      }
      break;
    }
  }

  return days.size ? { days: [...days].sort((a, b) => a - b) } : null;
}

/** Убирает повторение из фразы, чтобы оно не попало в подпись. */
function removeRepeatPhrases(text) {
  let rest = String(text ?? '')
    .replace(/по\s+будн[\p{L}]*/gu, ' ')
    .replace(/по\s+выходн[\p{L}]*/gu, ' ')
    .replace(/кажд[\p{L}]*\s+день/gu, ' ')
    .replace(/ежедневн[\p{L}]*/gu, ' ');

  const tokens = rest.split(' ');
  for (let index = 0; index < tokens.length; index += 1) {
    if (tokens[index] !== 'по') continue;
    let cursor = index + 1;
    const indexes = [];
    while (cursor < tokens.length && (weekdayStemDay(tokens[cursor]) || tokens[cursor] === 'и')) {
      indexes.push(cursor);
      cursor += 1;
    }
    if (indexes.length) {
      tokens[index] = '';
      indexes.forEach((position) => { tokens[position] = ''; });
    }
  }

  return tokens.join(' ').replace(/\s+/g, ' ').trim();
}

/* ===== UI-команды: часы, календарь, сезон ===== */

const SEASON_WORDS = [
  { mode: 'winter', re: /зим/ },
  { mode: 'spring', re: /весн/ },
  { mode: 'summer', re: /лет/ },
  { mode: 'autumn', re: /осен/ },
  { mode: 'auto', re: /авто/ },
];

const SEASON_TITLES_RU = {
  winter: 'зимний',
  spring: 'весенний',
  summer: 'летний',
  autumn: 'осенний',
  auto: 'автоматический',
};

function parseUiAction(text) {
  if (/(?:открой|открыть|покажи|показать|запусти)\s+(?:системные\s+)?(?:час[ыа]|будильник[\p{L}]*)/u.test(text)) {
    return {
      matched: true,
      intent: 'ui_action',
      reply: 'Открываю системные «Часы».',
      actions: [],
      uiAction: { type: 'open_system_alarms', payload: {} },
    };
  }

  if (/(?:открой|открыть|покажи|показать|перейди|перейти)\s+(?:в\s+)?календар/u.test(text)) {
    return {
      matched: true,
      intent: 'ui_action',
      reply: 'Открываю календарь.',
      actions: [],
      uiAction: { type: 'navigate', payload: { hash: '#calendar' } },
    };
  }

  if (/(?:включи|включить|поставь|переключи|переключить)\s+(?:сезон\s+)?(зим[\p{L}]*|весн[\p{L}]*|лет[\p{L}]*|осен[\p{L}]*|авто)/u.test(text)) {
    const found = SEASON_WORDS.find((item) => item.re.test(text));
    if (found) {
      return {
        matched: true,
        intent: 'ui_action',
        reply: `Включаю ${SEASON_TITLES_RU[found.mode]} сезон.`,
        actions: [],
        uiAction: { type: 'set_season', payload: { mode: found.mode } },
      };
    }
  }

  return null;
}

/* ===== Таймер ===== */

function hasTimerTrigger(text) {
  return /таймер/u.test(text)
    || /засек|засечь|засекай/u.test(text)
    || /напомни\s+через/u.test(text)
    || /^через\s/u.test(text);
}

function parseTimerIntent(text) {
  if (!hasTimerTrigger(text)) return null;

  let rest = text;
  let seconds = 0;

  const relative = extractRelative(text);
  if (relative) {
    seconds = relative.seconds;
    rest = relative.rest;
  } else {
    const duration = extractDuration(text);
    if (duration.matched) {
      seconds = duration.seconds;
      rest = duration.rest;
    } else {
      // «поставь таймер на 15» — число 1..120 без единиц = минуты
      const bare = /(?:^|\s)(\d{1,3})(?!\d)/u.exec(text);
      const value = bare ? Number(bare[1]) : 0;
      if (value >= 1 && value <= 120) {
        seconds = value * 60;
        rest = text.replace(bare[0], ' ');
      }
    }
  }

  if (!Number.isFinite(seconds) || seconds < MIN_TIMER_SECONDS || seconds > MAX_TIMER_SECONDS) {
    return { matched: false };
  }

  const label = extractLabel(rest, 'Таймер');
  const durationText = formatDurationRu(seconds);
  const reply = `Таймер на ${durationText} запущен${label !== 'Таймер' ? `: ${label}` : ''}.`;

  return {
    matched: true,
    intent: 'set_timer',
    reply,
    actions: [{ type: 'set_timer', data: { seconds, label } }],
  };
}

/* ===== Будильник ===== */

function isAlarmRequest(text) {
  return /будильник/u.test(text) || /разбуди/u.test(text);
}

function parseAlarmIntent(text, now) {
  if (!isAlarmRequest(text)) return null;

  const repeat = extractRepeatDays(text);
  let rest = removeRepeatPhrases(text);

  let time = null;
  let dateIso = null;

  const relative = extractRelative(rest);
  if (relative) {
    const target = new Date(now.getTime() + relative.seconds * 1000);
    time = timeOf(target);
    dateIso = formatISODate(target);
    rest = relative.rest;
  } else {
    const timeInfo = extractTimeInfo(rest);
    if (!timeInfo) return { matched: false };

    time = timeInfo.value;
    rest = rest.replace(timeInfo.raw, ' ');

    const dateInfo = extractDateInfo(rest, now);
    if (dateInfo) {
      dateIso = dateInfo.iso;
      rest = rest.replace(dateInfo.raw, ' ');
    }
  }

  const days = repeat?.days ?? [];
  const tomorrowIso = addDaysISO(now, 1);
  // Дата нужна только для дальних разовых будильников: ближайшие 24 часа
  // уходят в системные «Часы» без привязки к дате.
  const date = !days.length && dateIso && dateIso > tomorrowIso ? dateIso : null;
  const label = extractLabel(rest, 'Будильник');

  const schedule = days.length ? humanRepeatDays(days) : (date ? humanDate(date) : '');
  const reply = `Поставил будильник на ${time}${schedule ? `, ${schedule}` : ''}`
    + `${label !== 'Будильник' ? `: ${label}` : ''}.`;

  return {
    matched: true,
    intent: 'add_alarm',
    reply,
    actions: [{
      type: 'add_alarm',
      data: { time, label, days, date, enabled: true },
    }],
  };
}

/* ===== Событие / напоминание ===== */

function hasEventTrigger(text) {
  if (/(?:добавь|добавьте|добавить|создай|создайте|создать|запиши|запишите|записать|поставь|поставьте)\s+(?:событие|напоминание|запись|встречу|дело|задачу)/u.test(text)) {
    return true;
  }
  if (/^(?:запиши|запишите|записать|добавь|добавьте|добавить|создай|создайте|создать)(?=\s|$)/u.test(text)) {
    return true;
  }
  return /(?:напомни|напомните|напомнить)\s+(?:мне\s+)?(?:сегодня|завтра|послезавтра|в|на|через|\d)/u.test(text);
}

function describeWhen(iso, time, now) {
  const today = formatISODate(now);
  const tomorrow = addDaysISO(now, 1);
  const afterTomorrow = addDaysISO(now, 2);

  let day = humanDate(iso);
  if (iso === today) day = 'сегодня';
  else if (iso === tomorrow) day = 'завтра';
  else if (iso === afterTomorrow) day = 'послезавтра';

  return `${day}${time ? ` в ${time}` : ''}`;
}

function parseEventIntent(text, now) {
  if (!hasEventTrigger(text)) return null;

  let rest = text;
  let time = '';
  let dateIso = null;

  const relative = extractRelative(rest);
  if (relative) rest = relative.rest;

  const dateInfo = extractDateInfo(rest, now);
  if (dateInfo) {
    dateIso = dateInfo.iso;
    rest = rest.replace(dateInfo.raw, ' ');
  }

  const timeInfo = extractTimeInfo(rest);
  if (timeInfo) {
    time = timeInfo.value;
    rest = rest.replace(timeInfo.raw, ' ');
  }

  if (!dateIso && !time && !relative) return { matched: false };

  if (relative && !time) {
    const target = new Date(now.getTime() + relative.seconds * 1000);
    time = timeOf(target);
    dateIso = dateIso ?? formatISODate(target);
  }

  if (!dateIso && time) {
    const [hours, minutes] = time.split(':').map(Number);
    const candidate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hours, minutes, 0, 0);
    dateIso = formatISODate(candidate.getTime() > now.getTime() ? candidate : addDays(now, 1));
  }

  if (!dateIso) dateIso = formatISODate(now);

  const title = extractLabel(rest, '');
  if (!title) return { matched: false };

  return {
    matched: true,
    intent: 'add_event',
    reply: `Добавил на ${describeWhen(dateIso, time, now)}: ${title}.`,
    actions: [{
      type: 'add_event',
      data: {
        title,
        date: dateIso,
        time,
        category: 'personal',
        reminder: Boolean(time),
      },
    }],
  };
}

/* ===== Чтение расписания ===== */

function sortEvents(events) {
  return [...events].sort((a, b) => (
    `${a.date} ${a.time || '99:99'}`.localeCompare(`${b.date} ${b.time || '99:99'}`)
    || String(a.title ?? '').localeCompare(String(b.title ?? ''), 'ru')
  ));
}

function eventsForDate(events, iso) {
  return sortEvents(events.filter((event) => event && event.date === iso && !event.completed));
}

function eventSpeech(event) {
  return event.time ? `в ${event.time} ${event.title}` : String(event.title ?? '');
}

function nearestAlarm(alarms, now) {
  const enabled = alarms.filter((alarm) => alarm && alarm.enabled !== false && /^\d{2}:\d{2}$/.test(String(alarm.time ?? '')));
  if (!enabled.length) return null;

  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  let best = null;

  enabled.forEach((alarm) => {
    const [hours, minutes] = alarm.time.split(':').map(Number);
    const alarmMinutes = hours * 60 + minutes;
    const delta = alarmMinutes >= nowMinutes
      ? alarmMinutes - nowMinutes
      : alarmMinutes - nowMinutes + 24 * 60;
    if (!best || delta < best.delta) best = { alarm, delta };
  });

  return best?.alarm ?? null;
}

function alarmSpeech(alarm) {
  const label = alarm.label && alarm.label !== 'Будильник' ? `, ${alarm.label}` : '';
  return `Ближайший будильник: ${alarm.time}${label}.`;
}

function weekdayOfISO(iso) {
  const date = toDate(`${iso}T00:00:00`);
  return weekdayFull(((date.getDay() + 6) % 7) + 1);
}

function buildScheduleReply(kind, context, now) {
  const events = Array.isArray(context.events) ? context.events : [];
  const alarms = Array.isArray(context.alarms) ? context.alarms : [];

  if (kind === 'week') {
    const perDay = [];
    let total = 0;

    for (let offset = 0; offset < 7; offset += 1) {
      const iso = addDaysISO(now, offset);
      const count = eventsForDate(events, iso).length;
      if (!count) continue;
      total += count;
      const dayName = offset === 0 ? 'сегодня' : offset === 1 ? 'завтра' : weekdayOfISO(iso);
      perDay.push(`${dayName} ${count}`);
    }

    if (!total) return 'На неделю дел нет.';
    return `На неделю ${total} ${pluralRu(total, ['дело', 'дела', 'дел'])}: ${perDay.join(', ')}.`;
  }

  if (kind === 'next') {
    const today = formatISODate(now);
    const currentTime = timeOf(now);
    const upcoming = sortEvents(events.filter((event) => event && !event.completed))
      .find((event) => event.date > today
        || (event.date === today && (event.time || '99:99') >= currentTime));

    if (!upcoming) return 'Дальше в календаре пусто.';
    return `Следующее событие: ${upcoming.title}, ${describeWhen(upcoming.date, upcoming.time, now)}.`;
  }

  const iso = kind === 'tomorrow' ? addDaysISO(now, 1) : formatISODate(now);
  const dayWord = kind === 'tomorrow' ? 'Завтра' : 'Сегодня';
  const dayEvents = eventsForDate(events, iso);
  const alarm = nearestAlarm(alarms, now);

  if (!dayEvents.length) {
    const tail = kind === 'today' && alarm ? ` ${alarmSpeech(alarm)}` : '';
    return `${dayWord} дел нет.${tail}`;
  }

  const count = dayEvents.length;
  const list = dayEvents.map(eventSpeech).join(', ');
  const tail = kind === 'today' && alarm ? ` ${alarmSpeech(alarm)}` : '';
  return `${dayWord} ${count} ${pluralRu(count, ['дело', 'дела', 'дел'])}: ${list}.${tail}`;
}

function parseScheduleIntent(text, context, now) {
  let kind = '';

  if (/следующ[\p{L}]*\s+событие/u.test(text) || /что\s+дальше/u.test(text)) {
    kind = 'next';
  } else if (/планы\s+на\s+неделю/u.test(text) || /на\s+неделю/u.test(text)) {
    kind = 'week';
  } else if (/что\s+(?:у\s+меня\s+)?(?:на\s+)?завтра/u.test(text)
    || /планы\s+на\s+завтра/u.test(text)
    || /дела\s+на\s+завтра/u.test(text)) {
    kind = 'tomorrow';
  } else if (/что\s+(?:у\s+меня\s+)?(?:на\s+)?сегодня/u.test(text)
    || /планы\s+на\s+сегодня/u.test(text)
    || /дела\s+на\s+сегодня/u.test(text)
    || /расписание/u.test(text)) {
    kind = 'today';
  }

  if (!kind) return null;
  return {
    matched: true,
    intent: 'read_schedule',
    reply: buildScheduleReply(kind, context, now),
    actions: [],
  };
}

/* ===== Погода (кэш Open-Meteo из state/weather.js) ===== */

const WEATHER_TEXT = {
  0: 'ясно',
  1: 'преимущественно ясно',
  2: 'переменная облачность',
  3: 'пасмурно',
  45: 'туман',
  48: 'изморозь',
  51: 'слабая морось',
  53: 'морось',
  55: 'сильная морось',
  56: 'ледяная морось',
  57: 'сильная ледяная морось',
  61: 'небольшой дождь',
  63: 'дождь',
  65: 'сильный дождь',
  66: 'ледяной дождь',
  67: 'сильный ледяной дождь',
  71: 'небольшой снег',
  73: 'снегопад',
  75: 'сильный снегопад',
  77: 'снежные зерна',
  80: 'небольшой ливень',
  81: 'ливень',
  82: 'сильный ливень',
  85: 'снежный ливень',
  86: 'сильный снежный ливень',
  95: 'гроза',
  96: 'гроза с градом',
  99: 'сильная гроза с градом',
};

const RAIN_CODES = new Set([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99]);
const SNOW_CODES = new Set([71, 73, 75, 77, 85, 86]);

function weatherText(code) {
  return WEATHER_TEXT[Number(code)] ?? 'переменная облачность';
}

function tempPhrase(value) {
  const number = Math.round(Number(value));
  if (!Number.isFinite(number)) return '';
  if (number === 0) return 'ноль градусов';
  return `${number < 0 ? 'минус ' : ''}${Math.abs(number)} ${pluralRu(Math.abs(number), ['градус', 'градуса', 'градусов'])}`;
}

function windPhrase(value) {
  const number = Math.max(0, Math.round(Number(value) || 0));
  return `${number} ${pluralRu(number, ['метр', 'метра', 'метров'])} в секунду`;
}

function parseWeatherIntent(text, context, now) {
  const isRainQuestion = /будет\s+ли\s+(?:дождь|снег|солнце)/u.test(text) || /нужен\s+ли\s+зонт/u.test(text);

  const isWeather = /какая\s+(?:сегодня\s+|завтра\s+|сейчас\s+)?погода/u.test(text)
    || /погода\s+(?:сегодня|завтра|сейчас|на\s+завтра|на\s+неделю)/u.test(text)
    || /^погода(?=\s|$)/u.test(text)
    || /прогноз\s+погоды/u.test(text)
    || isRainQuestion;

  if (!isWeather) return null;

  const weather = context.weather && typeof context.weather === 'object' ? context.weather : null;
  const current = weather?.current ?? null;
  const daily = Array.isArray(weather?.daily) ? weather.daily : [];
  const cityName = String(weather?.city || context.cityName || '').trim();
  const hasCity = Boolean(cityName) && cityName !== 'Авто';
  const where = hasCity ? ` в ${cityName}` : '';

  if (!current && !daily.length) {
    return {
      matched: true,
      intent: 'read_weather',
      reply: hasCity
        ? `Прогноз для города ${cityName} ещё не загружен. Откройте виджет погоды, чтобы обновить данные.`
        : 'Погода ещё не загружена. Выберите город в виджете погоды — и я сразу скажу температуру, осадки и ветер.',
      actions: [],
    };
  }

  const isTomorrow = /завтра/u.test(text);
  const targetDate = isTomorrow ? addDaysISO(now, 1) : formatISODate(now);
  const day = daily.find((item) => item && item.date === targetDate) ?? null;
  const code = day?.code ?? current?.code;
  const condition = weatherText(code);
  const dayWord = isTomorrow ? 'завтра' : 'сегодня';

  if (isRainQuestion) {
    if (Number(code) >= 95) {
      return {
        matched: true,
        intent: 'read_weather',
        reply: `Да, ${dayWord}${where} ожидается ${condition}. Лучше остаться дома.`,
        actions: [],
      };
    }
    if (RAIN_CODES.has(Number(code))) {
      return {
        matched: true,
        intent: 'read_weather',
        reply: `Да, ${dayWord}${where} ожидается ${condition}. Возьмите зонт.`,
        actions: [],
      };
    }
    if (SNOW_CODES.has(Number(code))) {
      return {
        matched: true,
        intent: 'read_weather',
        reply: `Дождя нет, но ${dayWord}${where} ${condition}. Одевайтесь теплее.`,
        actions: [],
      };
    }
    return {
      matched: true,
      intent: 'read_weather',
      reply: `Нет, ${dayWord}${where} дождя не ожидается. ${capitalize(condition)}.`,
      actions: [],
    };
  }

  if (!isTomorrow && current) {
    return {
      matched: true,
      intent: 'read_weather',
      reply: `Сейчас${where} ${tempPhrase(current.temp)}, ${condition}, ветер ${windPhrase(current.wind)}.`,
      actions: [],
    };
  }

  if (!day) {
    return {
      matched: true,
      intent: 'read_weather',
      reply: `Прогноз на завтра${where} пока не загружен. Откройте виджет погоды, чтобы обновить данные.`,
      actions: [],
    };
  }

  const wind = current ? `, ветер ${windPhrase(current.wind)}` : '';

  return {
    matched: true,
    intent: 'read_weather',
    reply: `Завтра${where}: от ${tempPhrase(day.min)} до ${tempPhrase(day.max)}, ${condition}${wind}.`,
    actions: [],
  };
}

/* ===== Точка входа ===== */

/**
 * Разбирает фразу офлайн.
 * @param {string} rawText — текст из микрофона или поля ввода
 * @param {{ now?: Date, events?: Array, alarms?: Array, weather?: object|null, cityName?: string }} context
 * @returns {{ matched: false } | { matched: true, intent: string, reply: string, actions: Array, uiAction?: object }}
 */
export function parseLocalCommand(rawText, context = {}) {
  const now = toDate(context?.now ?? new Date());
  const normalized = normalizeRussianText(rawText);

  if (!normalized) return { matched: false };
  if (isComplexRequest(normalized)) return { matched: false };

  const safeContext = {
    now,
    events: Array.isArray(context?.events) ? context.events : [],
    alarms: Array.isArray(context?.alarms) ? context.alarms : [],
    weather: context?.weather ?? null,
    cityName: typeof context?.cityName === 'string' ? context.cityName : '',
  };

  const uiAction = parseUiAction(normalized);
  if (uiAction) return uiAction;

  const weather = parseWeatherIntent(normalized, safeContext, now);
  if (weather) return weather;

  const schedule = parseScheduleIntent(normalized, safeContext, now);
  if (schedule) return schedule;

  const timer = parseTimerIntent(normalized);
  if (timer) return timer;

  const alarm = parseAlarmIntent(normalized, now);
  if (alarm) return alarm;

  const event = parseEventIntent(normalized, now);
  if (event) return event;

  return { matched: false };
}










