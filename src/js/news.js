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

export const NEWS_CACHE_KEY = 'aero_news_cache_v1';
export const NEWS_CACHE_TTL = 30 * 60 * 1000;
export const NEWS_USER_AGENT = 'Mozilla/5.0 AeroCalendar/1.0';
export const NEWS_SUMMARY_LIMIT = 240;

const WEB_TIMEOUT = 8000;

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
 * @returns {Array<{ title: string, summary: string, link: string, publishedAt: string, source: string, category: string }>}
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
 * Ленивый импорт @capacitor/core: в Node-тестах и вебе просто вернёт null,
 * поэтому модуль можно импортировать где угодно без ошибок.
 */
async function loadNativeHttp() {
  try {
    const core = await import('@capacitor/core');
    const Capacitor = core?.Capacitor;
    if (!Capacitor?.isNativePlatform?.()) return null;
    const http = core?.CapacitorHttp ?? Capacitor?.Plugins?.CapacitorHttp;
    return http?.get ? http : null;
  } catch (error) {
    return null;
  }
}

async function fetchWithTimeout(fetchImpl, url, options = {}, timeoutMs = WEB_TIMEOUT) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetchImpl(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Загружает одну ленту.
 * Возвращает { xml } для нативного/прокси-пути либо { items } для rss2json.
 */
export async function fetchFeedXml(url, fetchImpl) {
  const target = String(url ?? '').trim();
  if (!target) throw new Error('Пустой URL ленты');
  const request = fetchImpl ?? defaultFetchImpl();

  const nativeHttp = await loadNativeHttp();
  if (nativeHttp) {
    const response = await nativeHttp.get({
      url: target,
      headers: {
        'User-Agent': NEWS_USER_AGENT,
        Accept: 'application/rss+xml, application/xml, text/xml, */*',
      },
      connectTimeout: 8000,
      readTimeout: 10000,
    });

    const status = Number(response?.status ?? 0);
    if (status >= 400) throw new Error(`HTTP ${status}`);

    const data = typeof response?.data === 'string' ? response.data : '';
    if (!data.trim()) throw new Error('Пустой ответ ленты');
    return { xml: data };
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
      if (xml && xml.includes('<')) return { xml };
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

/**
 * Свежие новости: объединяет все доступные ленты, кэширует на 30 минут.
 * @returns {Promise<{ items: Array, fetchedAt: number, fromCache: boolean, failedSources: string[] }>}
 */
export async function getFreshNews({
  categories,
  customUrls,
  forceRefresh = false,
  maxItems = 14,
  fetchImpl,
} = {}) {
  const state = getState();
  const selected = (Array.isArray(categories) && categories.length
    ? categories
    : enabledCategoryIds(state)).filter((id) => NEWS_CATEGORY_IDS.includes(id));
  const extraUrls = normalizeCustomRssUrls(customUrls ?? state.customRssUrls);
  const feeds = buildFeedList(selected, extraUrls);
  const limit = Math.max(1, Math.min(50, Number(maxItems) || 14));

  if (!feeds.length) {
    return { items: [], fetchedAt: Date.now(), fromCache: false, failedSources: [] };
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
      failedSources: Array.isArray(cached.failedSources) ? cached.failedSources : [],
    };
  }

  const results = await Promise.allSettled(feeds.map((feed) => loadFeedItems(feed, fetchImpl)));
  const collected = [];
  const failedSources = [];

  results.forEach((result, index) => {
    if (result.status === 'fulfilled') {
      collected.push(...result.value);
      return;
    }

    failedSources.push(feeds[index].url);
    console.warn('[news] Лента недоступна:', feeds[index].url, result.reason?.message ?? result.reason);
  });

  const items = mergeNewsItems(collected);
  const fetchedAt = Date.now();

  if (items.length) {
    writeCache({ key: cacheKey, fetchedAt, items, failedSources });
  }

  return { items: items.slice(0, limit), fetchedAt, fromCache: false, failedSources };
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




