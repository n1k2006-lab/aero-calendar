/**
 * news.js — свежие RSS-новости для ассистента Aero Calendar (Часть 3).
 *
 *  - парсит RSS 2.0 и Atom БЕЗ DOMParser: одинаково работает на Android,
 *    в браузере и в Node-тестах;
 *  - на Android грузит ленты нативно через CapacitorHttp (без CORS), в браузере
 *    использует публичные CORS-шлюзы (allorigins → rss2json);
 *  - кэширует результат в localStorage на 30 минут;
 *  - распознаёт новостные запросы и утренний брифинг.
 *
 * Глобальный патч CapacitorHttp НЕ включается: явный CapacitorHttp.get()
 * вызывается только здесь, чтобы не ломать обычный fetch() для ИИ и Open-Meteo.
 */

import {
  DEFAULT_NEWS_FEEDS,
  NEWS_CATEGORY_IDS,
  getState,
  normalizeCustomRssUrls,
} from './state.js';

export const NEWS_CACHE_KEY = 'aero_news_cache_v2';
/** Старый ключ: чистим вместе с новым, чтобы кэш без картинок не скрывал фото. */
export const NEWS_CACHE_KEY_LEGACY = 'aero_news_cache_v1';
export const NEWS_CACHE_TTL = 30 * 60 * 1000;
export const NEWS_USER_AGENT = 'Mozilla/5.0 (Linux; Android 14) AeroCalendar/1.0';
export const NEWS_SUMMARY_LIMIT = 240;

/** Жёсткие лимиты: ни одна лента не может вешать интерфейс бесконечно. */
export const FEED_TIMEOUT = 7000;
export const NEWS_TOTAL_TIMEOUT = 9000;
export const NATIVE_REQUEST_TIMEOUT = 6500;

const WEB_TIMEOUT = 8000;

/** Заголовки для нативного запроса: без них часть сайтов отдаёт капчу. */
const NATIVE_HTTP_HEADERS = {
  'User-Agent': NEWS_USER_AGENT,
  Accept: 'application/rss+xml, application/xml, text/xml, */*',
};

/** Таймауты самого плагина. Нативный DNS при VPN может их игнорировать. */
const NATIVE_CONNECT_TIMEOUT = 5000;
const NATIVE_READ_TIMEOUT = 6000;

/**
 * Жёсткий таймаут для любого промиса: `Promise.race` + `setTimeout`
 * с обязательным `clearTimeout` в `finally`.
 *
 * Нужен потому, что нативный CapacitorHttp при включённом VPN может вообще
 * не резолвиться (DNS-запрос висит), игнорируя connectTimeout/readTimeout.
 *
 * @param {Promise<*>} promise — исходная операция
 * @param {number} ms — предел ожидания в миллисекундах
 * @param {string} label — текст ошибки (попадает в failedSources)
 * @returns {Promise<*>}
 */
export function withTimeout(promise, ms, label = 'таймаут') {
  const limit = Math.max(1, Number(ms) || 1);
  let timer = 0;

  const guarded = Promise.resolve(promise);
  // Поздний reject уже проигравшего промиса не должен всплывать как unhandled
  guarded.catch(() => {});

  const timeoutPromise = new Promise((resolve, reject) => {
    // Таймер НЕ unref-аем: он единственная гарантия выхода из зависшего промиса
    timer = setTimeout(() => {
      const error = new Error(String(label || 'таймаут'));
      error.isTimeout = true;
      error.code = 'timeout';
      reject(error);
    }, limit);
  });

  return Promise.race([guarded, timeoutPromise]).finally(() => clearTimeout(timer));
}

/** Человеческое имя ошибки ленты: 'таймаут', 'HTTP 503', 'не RSS (защита сайта)'. */
export function newsFailureReason(error) {
  if (!error) return 'неизвестная ошибка';
  if (error.isTimeout || error.code === 'timeout') return 'таймаут';

  const message = String(error.message ?? error.reason ?? error ?? '').trim();
  if (!message) return 'ошибка сети';
  return message.slice(0, 120);
}

const ENTITY_MAP = {
  amp: '&',
  quot: '"',
  apos: "'",
  lt: '<',
  gt: '>',
  nbsp: ' ',
  laquo: '«',
  raquo: '»',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  copy: '©',
  deg: '°',
  times: '×',
};

/** Декодирует HTML-сущности, включая числовые (&#171; и &#xAB;). */
export function decodeHtmlEntities(value) {
  return String(value ?? '').replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, entity) => {
    const key = String(entity).toLowerCase();

    if (key.startsWith('#x')) {
      const code = Number.parseInt(key.slice(2), 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    }
    if (key.startsWith('#')) {
      const code = Number.parseInt(key.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    }

    return ENTITY_MAP[key] ?? '';
  });
}

/** Разворачивает CDATA-секции. */
function unwrapCdata(value) {
  return String(value ?? '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
}

/** Убирает HTML-теги (script/style тоже), оставляя читаемый текст. */
export function stripHtmlTags(value) {
  return String(value ?? '')
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function compactText(value) {
  const decoded = decodeHtmlEntities(unwrapCdata(value));
  return decodeHtmlEntities(stripHtmlTags(decoded)).replace(/\s+/g, ' ').trim();
}

function truncateSummary(value) {
  const text = String(value ?? '').trim();
  if (text.length <= NEWS_SUMMARY_LIMIT) return text;

  const cut = text.slice(0, NEWS_SUMMARY_LIMIT);
  const lastSpace = cut.lastIndexOf(' ');
  const base = lastSpace > NEWS_SUMMARY_LIMIT - 40 ? cut.slice(0, lastSpace) : cut;
  return `${base.trim()}…`;
}

/** Только http(s)-ссылки: защита от javascript:/data: в href. */
export function sanitizeNewsLink(value) {
  const cleaned = decodeHtmlEntities(unwrapCdata(value)).trim();
  if (!/^https?:\/\//i.test(cleaned)) return '';

  try {
    const url = new URL(cleaned);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : '';
  } catch (error) {
    return '';
  }
}

function parseDate(value) {
  const cleaned = decodeHtmlEntities(unwrapCdata(value)).trim();
  if (!cleaned) return '';
  const date = new Date(cleaned);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

/* ===== Изображения новостей: извлекаем ДО вычистки HTML-тегов ===== */

/** Трекеры, счётчики и служебные пиксели — такие «картинки» не показываем. */
const TRACKING_IMAGE_RE = /(mc\.yandex|top-fwz1|counter|pixel|feedburner|doubleclick|1x1)/i;
/** Расширения настоящих картинок. */
const IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif|avif|bmp)(?:[?#]|$)/i;
/** Видео и аудио в enclosure/media:content — не обложки. */
const MEDIA_STREAM_RE = /\.(mp4|m4v|mov|webm|avi|mkv|mp3|m4a|aac|oga|ogg|opus|wav|flac)(?:[?#]|$)/i;

/**
 * Приводит URL картинки к безопасному виду:
 *  - декодирует HTML-сущности (&amp; → &);
 *  - протокол-относительные //cdn… → https://cdn…;
 *  - принимает только http(s), отбрасывает data:, пустые строки и трекеры.
 */
export function sanitizeNewsImage(value) {
  let url = decodeHtmlEntities(unwrapCdata(value)).trim();
  if (!url) return '';
  if (url.startsWith('//')) url = `https:${url}`;
  if (!/^https?:\/\//i.test(url)) return '';
  if (TRACKING_IMAGE_RE.test(url)) return '';

  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.toString();
  } catch (error) {
    return '';
  }
}

/** Открывающие теги вида <media:content …> в порядке появления. */
function openingTags(block, tagName) {
  const re = new RegExp(`<${tagName}\\b[^>]*>`, 'gi');
  return String(block ?? '').match(re) ?? [];
}

/** Похоже ли на файл картинки или на путь к изображению в CDN. */
function isImageLikeUrl(url) {
  return IMAGE_EXT_RE.test(url) || /\/(image|images|img|photo|photos|media|uploads?)\//i.test(url);
}

/** <media:content url="…"> — обложки большинства лент. */
function mediaContentImage(block) {
  for (const tag of openingTags(block, 'media:content')) {
    const url = sanitizeNewsImage(attributeValue(tag, 'url'));
    if (!url) continue;

    const medium = attributeValue(tag, 'medium').toLowerCase();
    const type = attributeValue(tag, 'type').toLowerCase();
    const isStream = MEDIA_STREAM_RE.test(url)
      || /^(video|audio)\//.test(type)
      || medium === 'video'
      || medium === 'audio';
    if (isStream && medium !== 'image' && !type.startsWith('image/')) continue;

    if (medium === 'image' || type.startsWith('image/')) return url;
    if (isImageLikeUrl(url) || !isStream) return url;
  }

  return '';
}

/** <media:thumbnail url="…"> — миниатюра ленты. */
function mediaThumbnailImage(block) {
  for (const tag of openingTags(block, 'media:thumbnail')) {
    const url = sanitizeNewsImage(attributeValue(tag, 'url'));
    if (url) return url;
  }

  return '';
}

/** <enclosure url="…" type="image/jpeg"> — вложение-картинка. */
function enclosureImage(block) {
  for (const tag of openingTags(block, 'enclosure')) {
    const url = sanitizeNewsImage(attributeValue(tag, 'url'));
    if (!url) continue;

    const type = attributeValue(tag, 'type').toLowerCase();
    if (type.startsWith('image/') || IMAGE_EXT_RE.test(url)) return url;
  }

  return '';
}

/** <itunes:image href="…"> и <image><url>…</url></image>. */
function feedImageTag(block) {
  for (const tag of openingTags(block, 'itunes:image')) {
    const url = sanitizeNewsImage(attributeValue(tag, 'href') || attributeValue(tag, 'url'));
    if (url) return url;
  }

  const imageBlock = tagContent(block, 'image');
  if (imageBlock) {
    const url = sanitizeNewsImage(tagContent(imageBlock, 'url'));
    if (url) return url;
  }

  return '';
}

/** Первый живой <img> внутри сырого HTML (content:encoded / description / summary). */
function inlineImage(...rawBodies) {
  for (const body of rawBodies) {
    const html = decodeHtmlEntities(unwrapCdata(String(body ?? '')));
    if (!html) continue;

    for (const tag of html.match(/<img\b[^>]*>/gi) ?? []) {
      const width = attributeValue(tag, 'width');
      const height = attributeValue(tag, 'height');
      const tinyWidth = width === '1' || Number(width) === 1;
      const tinyHeight = height === '1' || Number(height) === 1;
      if (tinyWidth || tinyHeight) continue;

      const url = sanitizeNewsImage(
        attributeValue(tag, 'src')
        || attributeValue(tag, 'data-src')
        || attributeValue(tag, 'data-original'),
      );
      if (url) return url;
    }
  }

  return '';
}

/**
 * Лучший URL картинки новости — до вычистки HTML-тегов.
 *
 * Приоритет: media:content → media:thumbnail → enclosure (image/*) →
 * itunes:image / <image><url> → первый валидный <img> в сыром теле записи.
 *
 * @param {string} rawBlock — целиком <item> / <entry>
 * @param {string} rawBody — сырое тело (content:encoded, description, summary)
 * @returns {string} нормализованный URL или ''
 */
export function extractItemImage(rawBlock, rawBody = '') {
  const block = String(rawBlock ?? '');
  const body = String(rawBody ?? '');

  const candidates = [
    () => mediaContentImage(block),
    () => mediaThumbnailImage(block),
    () => enclosureImage(block),
    () => feedImageTag(block),
    () => inlineImage(
      tagContent(block, 'content:encoded'),
      tagContent(block, 'encoded'),
      tagContent(block, 'description'),
      tagContent(block, 'summary'),
      tagContent(block, 'content'),
      body,
    ),
  ];

  for (const candidate of candidates) {
    const url = candidate();
    if (url) return url;
  }

  return '';
}

/** Содержимое тега: <title>…</title>. */
function tagContent(block, tag) {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const match = re.exec(block);
  return match ? match[1] : '';
}

/** Значение атрибута в разметке тега: href="…", rel='…'. */
function attributeValue(tagMarkup, name) {
  const re = new RegExp(`${name}\\s*=\\s*["']([^"']*)["']`, 'i');
  const match = re.exec(tagMarkup);
  return match ? match[1] : '';
}

/** Ссылка Atom: <link href="…"/> (приоритет rel="alternate"). */
function atomLink(block) {
  const tags = block.match(/<link\b[^>]*>/gi) ?? [];
  let fallback = '';

  for (const tag of tags) {
    const href = sanitizeNewsLink(attributeValue(tag, 'href'));
    if (!href) continue;
    const rel = attributeValue(tag, 'rel').toLowerCase();
    if (!rel || rel === 'alternate') return href;
    if (!fallback) fallback = href;
  }

  return fallback;
}

function extractLink(block) {
  const fromContent = sanitizeNewsLink(tagContent(block, 'link'));
  if (fromContent) return fromContent;

  const fromAtom = atomLink(block);
  if (fromAtom) return fromAtom;

  // Некоторые ленты кладут ссылку только в <guid isPermaLink="true">
  const guidTag = (block.match(/<guid\b[^>]*>/i) ?? [''])[0];
  if (guidTag && /isPermaLink\s*=\s*["']false["']/i.test(guidTag)) return '';
  return sanitizeNewsLink(tagContent(block, 'guid'));
}

function extractPublishedAt(block) {
  const tags = ['pubDate', 'published', 'updated', 'dc:date'];
  for (const tag of tags) {
    const value = parseDate(tagContent(block, tag));
    if (value) return value;
  }
  return '';
}

function extractBlocks(xml) {
  const text = String(xml ?? '');
  const blocks = [];
  const rssItems = text.match(/<item\b[\s\S]*?<\/item>/gi) ?? [];
  const atomEntries = text.match(/<entry\b[\s\S]*?<\/entry>/gi) ?? [];
  blocks.push(...rssItems, ...atomEntries);
  return blocks;
}

/**
 * Парсит RSS 2.0 / Atom без DOMParser.
 * @returns {Array<{ title: string, summary: string, link: string, image: string, publishedAt: string, source: string, category: string }>}
 */
export function parseRssXml(xmlText, sourceLabel, categoryId) {
  const source = String(sourceLabel ?? '').trim() || 'RSS';
  const category = String(categoryId ?? '').trim();
  const items = [];

  for (const block of extractBlocks(xmlText)) {
    const title = compactText(tagContent(block, 'title'));
    if (!title) continue;

    const summarySource = tagContent(block, 'description')
      || tagContent(block, 'summary')
      || tagContent(block, 'content');

    items.push({
      title,
      summary: truncateSummary(compactText(summarySource)),
      link: extractLink(block),
      // Картинку ищем до вычистки HTML: внутри content:encoded / description
      image: extractItemImage(block, summarySource),
      publishedAt: extractPublishedAt(block),
      source,
      category,
    });
  }

  return items;
}

/* ===== Загрузка лент: нативно на Android, CORS-шлюзы в браузере ===== */

function defaultFetchImpl() {
  return typeof fetch === 'function' ? fetch : null;
}

/**
 * Ленивый импорт @capacitor/core: в Node-тестах и вебе просто вернёт
 * `{ isNative: false, http: null }`, поэтому модуль можно импортировать
 * где угодно без ошибок. Мост `globalThis.Capacitor` тоже учитывается —
 * так нативная сборка находится даже без явного импорта.
 */
async function loadNativeHttp() {
  let core = null;
  try {
    const module = await import('@capacitor/core');
    core = module?.Capacitor ?? module?.default ?? null;
  } catch (error) {
    core = null;
  }

  const bridged = typeof globalThis === 'undefined' ? null : globalThis.Capacitor;
  const candidates = [core, bridged].filter(Boolean);

  const isNative = candidates.some((candidate) => {
    try {
      return typeof candidate.isNativePlatform === 'function' && Boolean(candidate.isNativePlatform());
    } catch (error) {
      return false;
    }
  });

  const http = candidates
    .map((candidate) => candidate?.CapacitorHttp ?? candidate?.Plugins?.CapacitorHttp)
    .find((plugin) => typeof plugin?.get === 'function') ?? null;

  return { isNative, http };
}

async function fetchWithTimeout(fetchImpl, url, options = {}, timeoutMs = WEB_TIMEOUT) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  // В Node таймер отмены не должен удерживать процесс после завершения тестов
  if (typeof timer?.unref === 'function') timer.unref();

  try {
    return await fetchImpl(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** Безопасно приводит ответ плагина к строке (объект → JSON, null → ''). */
export function nativeResponseText(data) {
  if (typeof data === 'string') return data;
  if (data === null || data === undefined) return '';

  try {
    return JSON.stringify(data || '');
  } catch (error) {
    return String(data);
  }
}

/**
 * Проверяет, что в ответе действительно лента, а не HTML-заглушка.
 * Возвращает исходный текст либо выбрасывает понятную ошибку.
 */
export function assertFeedText(value) {
  const text = String(value ?? '');
  if (!text.trim()) throw new Error('Пустой ответ ленты');
  if (/<item\b/i.test(text) || /<entry\b/i.test(text)) return text;

  const looksLikeHtml = /<!doctype html|<html\b|<head\b|<body\b/i.test(text);
  const looksLikeShield = /cloudflare|captcha|attention required|checking your browser|ddos-guard|access denied/i.test(text);
  if (looksLikeHtml || looksLikeShield) throw new Error('не RSS (защита сайта)');

  throw new Error('не RSS: нет ни одного заголовка');
}

/**
 * Загружает одну ленту.
 * Возвращает { xml } для нативного/прокси-пути либо { items } для rss2json.
 *
 * На Android используется CapacitorHttp.get() с жёстким внешним таймаутом:
 * нативный DNS при включённом VPN игнорирует connectTimeout/readTimeout,
 * поэтому без withTimeout() промис может не завершиться никогда.
 */
export async function fetchFeedXml(url, fetchImpl) {
  const target = String(url ?? '').trim();
  if (!target) throw new Error('Пустой URL ленты');
  const request = fetchImpl ?? defaultFetchImpl();

  const native = await loadNativeHttp();
  if (native.isNative) {
    // Плагина нет — не ждём сеть вообще: сразу отправляем ленту в failedSources
    if (!native.http?.get) throw new Error('нативный HTTP недоступен (нет CapacitorHttp)');

    let response;
    try {
      response = await withTimeout(
        native.http.get({
          url: target,
          responseType: 'text',
          headers: { ...NATIVE_HTTP_HEADERS },
          connectTimeout: NATIVE_CONNECT_TIMEOUT,
          readTimeout: NATIVE_READ_TIMEOUT,
        }),
        NATIVE_REQUEST_TIMEOUT,
        'таймаут 6.5с',
      );
    } catch (error) {
      if (error?.isTimeout || error?.code === 'timeout') throw error;
      const detail = String(error?.message ?? error ?? '').trim();
      throw new Error(`нативный HTTP${detail ? `: ${detail}` : ''}`);
    }

    const status = Number(response?.status);
    if (Number.isFinite(status) && status > 0 && (status < 200 || status >= 400)) {
      throw new Error(`HTTP ${status}`);
    }

    return { xml: assertFeedText(nativeResponseText(response?.data)) };
  }

  if (!request) throw new Error('fetch недоступен');

  // 1) allorigins: отдаёт исходный XML и обходит CORS в браузере
  try {
    const proxyUrl = `https://api.allorigins.win/raw?url=${encodeURIComponent(target)}`;
    const response = await fetchWithTimeout(request, proxyUrl, {
      headers: { Accept: 'application/rss+xml, application/xml, text/xml, */*' },
    });
    if (response?.ok) {
      const xml = await response.text();
      if (xml && xml.includes('<')) return { xml: assertFeedText(xml) };
    }
  } catch (error) {
    // тихо пробуем следующий шлюз
  }

  // 2) rss2json: конвертирует ленту в JSON, если прокси недоступен
  const response = await fetchWithTimeout(
    request,
    `https://api.rss2json.com/v1/api.json?rss_url=${encodeURIComponent(target)}`,
  );
  if (!response?.ok) throw new Error(`HTTP ${response?.status ?? 0}`);

  const payload = await response.json();
  const list = Array.isArray(payload?.items) ? payload.items : [];

  return {
    items: list
      .filter((item) => item && String(item.title ?? '').trim())
      .map((item) => ({
        title: compactText(item.title),
        summary: truncateSummary(compactText(item.description)),
        link: sanitizeNewsLink(item.link),
        // Обложка из веб-шлюза rss2json
        image: sanitizeNewsImage(item.enclosure?.link || item.thumbnail || ''),
        publishedAt: parseDate(item.pubDate),
      })),
  };
}

async function loadFeedItems(feed, fetchImpl) {
  const payload = await fetchFeedXml(feed.url, fetchImpl);

  if (Array.isArray(payload?.items)) {
    return payload.items.map((item) => ({
      ...item,
      source: feed.source,
      category: feed.category,
    }));
  }

  return parseRssXml(payload?.xml ?? '', feed.source, feed.category);
}

/* ===== Кэш новостей (localStorage, 30 минут) ===== */

function safeLocalStorage() {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch (error) {
    return null;
  }
}

function readCache() {
  const storage = safeLocalStorage();
  if (!storage) return null;

  try {
    const raw = storage.getItem(NEWS_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.items)) return null;
    return parsed;
  } catch (error) {
    console.warn('[news] Не удалось прочитать кэш:', error);
    return null;
  }
}

function writeCache(entry) {
  const storage = safeLocalStorage();
  if (!storage) return;

  try {
    storage.setItem(NEWS_CACHE_KEY, JSON.stringify(entry));
  } catch (error) {
    console.warn('[news] Не удалось сохранить кэш:', error);
  }
}

/** Сбрасывает кэш новостей (кнопка «Обновить новости сейчас»). */
export function clearNewsCache() {
  const storage = safeLocalStorage();
  if (!storage) return;

  try {
    storage.removeItem(NEWS_CACHE_KEY);
    // Старый кэш без картинок тоже удаляем — иначе фото не появятся после обновления
    storage.removeItem(NEWS_CACHE_KEY_LEGACY);
  } catch (error) {
    console.warn('[news] Не удалось очистить кэш:', error);
  }
}

/** Категории, включённые в state.js. */
export function enabledCategoryIds(state = getState()) {
  return NEWS_CATEGORY_IDS.filter((id) => state?.newsCategories?.[id] !== false);
}

function hostLabel(url) {
  try {
    return new URL(url).hostname.replace(/^www\./i, '') || 'RSS';
  } catch (error) {
    return 'RSS';
  }
}

/** Короткие человеческие имена лент для отчёта «источники: …». */
const FEED_TITLES = {
  'news.google.com': 'Google News',
  'lenta.ru': 'Lenta.ru',
  'habr.com': 'Хабр',
  '3dnews.ru': '3DNews',
  'ixbt.com': 'iXBT',
  'onliner.by': 'Onliner',
  'rssexport.rbc.ru': 'РБК',
  'forklog.com': 'ForkLog',
};

/** Читаемое имя конкретной ленты (для отчёта в настройках и failedSources). */
export function feedTitle(feed) {
  const host = hostLabel(feed?.url ?? '');
  if (FEED_TITLES[host]) return FEED_TITLES[host];

  // Резервный вариант: первый «смысловой» сегмент домена — habr.com → Habr
  const base = host.split('.').find((part) => part && part.length > 2) ?? host;
  return base.charAt(0).toUpperCase() + base.slice(1);
}

/** Совместимость с кэшем прошлых версий: строки → объекты { source, url, reason }. */
function normalizeFailedSources(value) {
  return (Array.isArray(value) ? value : [])
    .map((entry) => {
      if (typeof entry === 'string') {
        return { source: hostLabel(entry), url: entry, reason: 'недоступно' };
      }
      if (entry && typeof entry === 'object') {
        return {
          source: String(entry.source ?? hostLabel(entry.url)).trim() || 'RSS',
          url: String(entry.url ?? '').trim(),
          reason: String(entry.reason ?? 'недоступно').trim() || 'недоступно',
        };
      }
      return null;
    })
    .filter(Boolean);
}

/** Список лент для выбранных категорий и своих ссылок. */
export function buildFeedList(categories, customUrls) {
  const selected = (Array.isArray(categories) ? categories : []).filter((id) => NEWS_CATEGORY_IDS.includes(id));
  const feeds = [];

  DEFAULT_NEWS_FEEDS.forEach((feed) => {
    if (!selected.includes(feed.id)) return;
    feed.urls.forEach((url) => feeds.push({ url, source: feed.label, category: feed.id }));
  });

  normalizeCustomRssUrls(customUrls).forEach((url) => {
    feeds.push({ url, source: hostLabel(url), category: 'custom' });
  });

  return feeds;
}

function buildCacheKey(categories, urls) {
  return `${[...categories].sort().join(',')}::${[...urls].sort().join('|')}`;
}

/** Первые 45 «смысловых» символов заголовка — ключ для дедупликации. */
function normalizeTitleKey(title) {
  return String(title ?? '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .slice(0, 45);
}

/** Сортирует по дате (свежие сверху) и убирает похожие заголовки. */
export function mergeNewsItems(items) {
  const sorted = (Array.isArray(items) ? items : [])
    .filter((item) => item && String(item.title ?? '').trim())
    .map((item) => ({
      title: String(item.title).trim(),
      summary: String(item.summary ?? '').trim(),
      link: sanitizeNewsLink(item.link),
      image: sanitizeNewsImage(item.image),
      publishedAt: String(item.publishedAt ?? ''),
      source: String(item.source ?? '').trim() || 'RSS',
      category: String(item.category ?? '').trim(),
    }))
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));

  const seen = new Set();
  const result = [];

  for (const item of sorted) {
    const key = normalizeTitleKey(item.title);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }

  return result;
}

/** Секунды для текста таймаута: 7000 → '7с', 6500 → '6.5с'. */
function formatSeconds(ms) {
  const value = Math.max(0, Number(ms) || 0) / 1000;
  return `${value % 1 === 0 ? value.toFixed(0) : value.toFixed(1)}с`;
}

/**
 * Свежие новости: объединяет все доступные ленты, кэширует на 30 минут.
 *
 * Две страховки от вечного ожидания:
 *  - каждая лента ограничена feedTimeoutMs (по умолчанию 7 с);
 *  - вся пачка ограничена totalTimeoutMs (по умолчанию 9 с): как только дедлайн
 *    наступил, уже загруженные новости возвращаются, а зависшие ленты попадают
 *    в failedSources с причиной 'таймаут'.
 *
 * @returns {Promise<{
 *   items: Array,
 *   fetchedAt: number,
 *   fromCache: boolean,
 *   failedSources: Array<{ source: string, url: string, reason: string }>,
 *   sources: Array<{ source: string, url: string, count: number, ok: boolean, reason?: string }>
 * }>}
 */
export async function getFreshNews({
  categories,
  customUrls,
  forceRefresh = false,
  maxItems = 14,
  fetchImpl,
  feedTimeoutMs = FEED_TIMEOUT,
  totalTimeoutMs = NEWS_TOTAL_TIMEOUT,
} = {}) {
  const state = getState();
  const selected = (Array.isArray(categories) && categories.length
    ? categories
    : enabledCategoryIds(state)).filter((id) => NEWS_CATEGORY_IDS.includes(id));
  const extraUrls = normalizeCustomRssUrls(customUrls ?? state.customRssUrls);
  const feeds = buildFeedList(selected, extraUrls);
  const limit = Math.max(1, Math.min(50, Number(maxItems) || 14));

  if (!feeds.length) {
    return { items: [], fetchedAt: Date.now(), fromCache: false, failedSources: [], sources: [] };
  }

  const cacheKey = buildCacheKey(selected, extraUrls);
  const cached = readCache();
  const cacheValid = cached
    && cached.key === cacheKey
    && Number.isFinite(cached.fetchedAt)
    && Date.now() - cached.fetchedAt < NEWS_CACHE_TTL;

  if (!forceRefresh && cacheValid) {
    return {
      items: (cached.items ?? []).slice(0, limit),
      fetchedAt: cached.fetchedAt,
      fromCache: true,
      failedSources: normalizeFailedSources(cached.failedSources),
      sources: Array.isArray(cached.sources) ? cached.sources : [],
    };
  }

  const perFeedMs = Math.max(50, Number(feedTimeoutMs) || FEED_TIMEOUT);
  const totalMs = Math.max(perFeedMs, Number(totalTimeoutMs) || NEWS_TOTAL_TIMEOUT);
  const settled = new Array(feeds.length).fill(null);

  // Каждый запрос пишет результат в свой слот: поздний ответ не «дописывает»
  // уже собранную пачку после дедлайна.
  const tasks = feeds.map((feed, index) => withTimeout(
    loadFeedItems(feed, fetchImpl),
    perFeedMs,
    `таймаут ${formatSeconds(perFeedMs)}`,
  ).then(
    (items) => {
      settled[index] = { ok: true, items: Array.isArray(items) ? items : [] };
      return settled[index];
    },
    (error) => {
      settled[index] = { ok: false, error };
      return settled[index];
    },
  ));

  let deadlineTimer = 0;
  const deadline = new Promise((resolve) => {
    deadlineTimer = setTimeout(() => resolve('deadline'), totalMs);
  });

  try {
    await Promise.race([
      Promise.all(tasks).then(() => 'settled'),
      deadline,
    ]);
  } finally {
    clearTimeout(deadlineTimer);
  }

  const collected = [];
  const failedSources = [];
  const sources = [];

  feeds.forEach((feed, index) => {
    const title = feedTitle(feed);
    const entry = settled[index];

    if (entry?.ok) {
      collected.push(...entry.items);
      sources.push({ source: title, url: feed.url, count: entry.items.length, ok: true });
      return;
    }

    const reason = entry ? newsFailureReason(entry.error) : 'таймаут';
    failedSources.push({ source: title, url: feed.url, reason });
    sources.push({ source: title, url: feed.url, count: 0, ok: false, reason });
    console.warn('[news] Лента недоступна:', feed.url, reason);
  });

  const items = mergeNewsItems(collected);
  const fetchedAt = Date.now();

  if (items.length) {
    writeCache({ key: cacheKey, fetchedAt, items, failedSources, sources });
  }

  return { items: items.slice(0, limit), fetchedAt, fromCache: false, failedSources, sources };
}

/* ===== Распознавание новостных запросов ===== */

const NEWS_REQUEST_RE = /(новост|что нового|сводка новостей|почитай новости|свежие новости|последние новости)/i;
const TECH_REQUEST_RE = /(технолог|техник|\bit\b|айти|хабр|железо|гаджет|компьютер|смартфон)/i;
const AUTO_REQUEST_RE = /(авто|машин|онлайнер|автомоб)/i;
const FINANCE_REQUEST_RE = /(крипт|биткоин|биткойн|финанс|экономик|рынк|акци|доллар|курс)/i;

/**
 * Возвращает категории новостей или null, если это не новостной запрос.
 * Без уточнения — все включённые категории пользователя.
 */
export function detectNewsCategory(text, state = getState()) {
  const normalized = String(text ?? '').toLowerCase().replace(/ё/g, 'е').trim();
  if (!normalized || !NEWS_REQUEST_RE.test(normalized)) return null;

  if (TECH_REQUEST_RE.test(normalized)) return ['tech'];
  if (AUTO_REQUEST_RE.test(normalized)) return ['auto'];
  if (FINANCE_REQUEST_RE.test(normalized)) return ['finance'];

  return enabledCategoryIds(state);
}

/** Категории + свои ссылки для конкретного запроса. */
export function resolveNewsSources(text, state = getState()) {
  const categories = detectNewsCategory(text, state);
  if (!categories) return null;
  return { categories, customUrls: normalizeCustomRssUrls(state.customRssUrls) };
}

const BRIEFING_RE = /(доброе утро|утренний брифинг|утренняя сводка|мой день и новости|сводка дня|брифинг на сегодня)/i;

/** «Доброе утро», «утренний брифинг», «мой день и новости», «сводка дня». */
export function isMorningBriefingRequest(text) {
  return BRIEFING_RE.test(String(text ?? '').toLowerCase().replace(/ё/g, 'е'));
}




