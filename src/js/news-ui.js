/**
 * news-ui.js — отдельный экран «Лента новостей» Aero Calendar.
 *
 *  - рисует карточки RSS-новостей из news.js (без повторных запросов при смене фильтра);
 *  - чипсы-фильтры категорий (Все / Главное / Технологии / Авто и жизнь / Финансы / Свои);
 *  - кнопка «Сводка вслух»: ИИ-пересказ через askAiTextDirect() с автопереключением
 *    моделей, локальный фолбэк по топ-5 заголовкам и озвучка через voice.js;
 *  - скелетоны первой загрузки, компактная строка недоступных лент и пустое состояние;
 *  - автозагрузка при открытии вкладки #news и реакция на изменение настроек RSS.
 *
 * Модуль ничего не делает на этапе импорта: без DOM (Node-тесты) он просто не активен.
 */

import { DEFAULT_NEWS_FEEDS, NEWS_CATEGORY_IDS, getState, subscribe } from './state.js';
import { getFreshNews, withTimeout } from './news.js';
import { askAiTextDirect } from './ai-assistant.js';
import { isSpeaking, speak, stopSpeaking } from './voice.js';
import { triggerHaptic } from './haptics.js';

/* ===== Константы ===== */

const FEED_LIMIT = 40;
const MAX_CARDS = 40;
const SUMMARY_TIMEOUT = 25000;
const SUMMARY_LIMIT = 5;

const MONTHS_GENITIVE = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
];

const SUMMARY_PROMPT = 'Ты голосовой новостной ассистент Aero Calendar. Сделай живую 30-секундную сводку '
  + 'по-русски: 5 главных новостей, по 1–2 коротких предложения на тему. '
  + 'Без markdown, без звёздочек и символов списков — готовый текст для озвучки вслух. '
  + 'Строго по переданным фактам, ничего не выдумывай.';

/* ===== Состояние модуля ===== */

let refs = null;
let items = [];
let sources = [];
let failedSources = [];
let fetchedAt = 0;
let fromCache = false;
let loading = false;
let summarising = false;
let activeFilter = 'all';
let lastError = '';
let settingsKey = '';
let stale = false;
let initialised = false;

/* ===== Инициализация ===== */

export function initNewsFeed() {
  if (initialised) return;
  if (typeof document === 'undefined') return;

  const view = document.querySelector('#view-news');
  if (!view) return;

  initialised = true;

  refs = {
    view,
    status: document.querySelector('#news-feed-status'),
    refresh: document.querySelector('#news-feed-refresh'),
    speak: document.querySelector('#news-feed-speak'),
    settings: document.querySelector('#news-feed-settings'),
    filters: document.querySelector('#news-filters'),
    warning: document.querySelector('#news-feed-warning'),
    feed: document.querySelector('#news-feed'),
    brief: document.querySelector('#news-brief'),
    briefText: document.querySelector('#news-brief-text'),
    briefMeta: document.querySelector('#news-brief-meta'),
    briefStop: document.querySelector('#news-brief-stop'),
    briefClose: document.querySelector('#news-brief-close'),
  };

  bindEvents();
  settingsKey = buildSettingsKey();
  renderFilters();
  renderStatus();
  renderFeed();

  document.addEventListener('aero:view-change', (event) => {
    if (event?.detail?.view !== 'news') return;
    // Свежий кэш (30 мин) отрисуется мгновенно, истёкший — подтянется из сети
    const force = stale;
    stale = false;
    void load({ force });
  });

  // Настройки RSS изменились (категории/свои ленты) — лента устарела
  subscribe(() => {
    const key = buildSettingsKey();
    if (key === settingsKey) return;

    settingsKey = key;
    stale = true;
    activeFilter = 'all';
    renderFilters();

    if (isNewsViewActive()) {
      stale = false;
      void load({ force: true });
    }
  });

  if (isNewsViewActive()) void load();
}

/* ===== События ===== */

function bindEvents() {
  refs.refresh?.addEventListener('click', () => {
    if (refs.refresh.disabled) return;
    void load({ force: true });
  });

  refs.speak?.addEventListener('click', () => {
    void readSummary();
  });

  refs.settings?.addEventListener('click', openRssSettings);

  refs.filters?.addEventListener('click', (event) => {
    const chip = event.target.closest('[data-news-filter]');
    if (!chip) return;

    const next = chip.dataset.newsFilter || 'all';
    if (next === activeFilter) return;

    // Лёгкий отклик на чипс-фильтр категории
    triggerHaptic('light');
    activeFilter = next;
    renderFilters();
    // Фильтрация мгновенная: сеть не трогаем
    renderFeed();
  });

  refs.feed?.addEventListener('click', (event) => {
    const retry = event.target.closest('[data-news-retry]');
    if (!retry) return;
    void load({ force: true });
  });

  refs.briefStop?.addEventListener('click', () => {
    stopSpeaking();
    syncStopButton();
  });

  refs.briefClose?.addEventListener('click', () => {
    stopSpeaking();
    if (refs.brief) refs.brief.hidden = true;
    syncStopButton();
  });
}

/* ===== Загрузка ленты ===== */

async function load({ force = false } = {}) {
  if (!refs || loading) return;

  loading = true;
  const firstLoad = !items.length;

  setBusy(refs.refresh, true, 'Обновляем…');
  refs.feed?.setAttribute('aria-busy', 'true');

  if (firstLoad) {
    if (refs.status) refs.status.textContent = 'Загрузка…';
    renderSkeletons();
  } else if (refs.status) {
    refs.status.textContent = 'Обновляю ленту…';
  }

  try {
    // getFreshNews ограничена 9 секундами и не может подвесить экран
    const result = await getFreshNews({ forceRefresh: force, maxItems: FEED_LIMIT });

    items = Array.isArray(result.items) ? result.items : [];
    sources = Array.isArray(result.sources) ? result.sources : [];
    failedSources = Array.isArray(result.failedSources) ? result.failedSources : [];
    fetchedAt = Number(result.fetchedAt) || Date.now();
    fromCache = Boolean(result.fromCache);
    lastError = '';
    stale = false;
  } catch (error) {
    console.warn('[news-ui] Не удалось загрузить новости:', error);
    lastError = String(error?.message ?? '').trim() || 'ошибка сети';
  } finally {
    loading = false;
    setBusy(refs.refresh, false);
    refs.feed?.setAttribute('aria-busy', 'false');
    renderStatus();
    renderFeed();
  }
}

/* ===== Рендер: статус, фильтры, предупреждение ===== */

function renderStatus() {
  if (!refs?.status) return;
  if (loading) return;

  const count = items.length;
  const time = formatClock(fetchedAt);

  if (!count) {
    refs.status.textContent = lastError ? 'Лента недоступна' : 'Новостей пока нет';
    return;
  }

  const tail = fromCache ? ' · кэш' : '';
  const okFeeds = sources.filter((entry) => entry && Number(entry.count) > 0).length;
  const feedTail = sources.length && okFeeds < sources.length ? ` · ${okFeeds} из ${sources.length} лент` : '';
  refs.status.textContent = `Обновлено в ${time} · ${count} ${pluralize(count, ['заголовок', 'заголовка', 'заголовков'])}${tail}${feedTail}`;
}

function buildSettingsKey() {
  const state = getState();
  const categories = NEWS_CATEGORY_IDS.map((id) => (state?.newsCategories?.[id] === false ? '0' : '1')).join('');
  const custom = Array.isArray(state?.customRssUrls) ? [...state.customRssUrls].sort().join('|') : '';
  return `${categories}::${custom}`;
}

function filterDefs() {
  const defs = [{ id: 'all', label: 'Все' }];

  DEFAULT_NEWS_FEEDS.forEach((feed) => {
    if (!NEWS_CATEGORY_IDS.includes(feed.id)) return;
    defs.push({ id: feed.id, label: feed.label });
  });

  const custom = getState()?.customRssUrls;
  if (Array.isArray(custom) && custom.length) defs.push({ id: 'custom', label: 'Свои' });

  return defs;
}

function renderFilters() {
  if (!refs?.filters) return;

  const defs = filterDefs();
  if (!defs.some((def) => def.id === activeFilter)) activeFilter = 'all';

  refs.filters.innerHTML = defs.map((def) => {
    const active = def.id === activeFilter;
    return `<button type="button" class="news-chip${active ? ' is-active' : ''}" `
      + `data-news-filter="${escapeHtml(def.id)}" aria-pressed="${active}">${escapeHtml(def.label)}</button>`;
  }).join('');
}

function renderWarning() {
  if (!refs?.warning) return;

  const failed = failedSources
    .map((entry) => {
      if (typeof entry === 'string') return { source: entry, reason: 'недоступно' };
      return {
        source: String(entry?.source || entry?.url || 'лента').trim() || 'лента',
        reason: String(entry?.reason || 'недоступно').trim() || 'недоступно',
      };
    })
    .filter((entry) => entry.source);

  if (!failed.length) {
    refs.warning.hidden = true;
    refs.warning.textContent = '';
    return;
  }

  const shown = failed.slice(0, 5).map((entry) => `${entry.source} (${entry.reason})`);
  const tail = failed.length > shown.length ? `, ещё ${failed.length - shown.length}` : '';

  refs.warning.hidden = false;
  refs.warning.innerHTML = '<span class="news-warning__label">Не ответили:</span> '
    + `<span>${escapeHtml(`${shown.join(', ')}${tail}`)}</span>`;
}

/* ===== Рендер: лента карточек ===== */

function filteredItems() {
  if (activeFilter === 'all') return items;
  return items.filter((item) => String(item?.category ?? '') === activeFilter);
}

function categoryLabel(id) {
  const key = String(id ?? '').trim();
  if (key === 'custom') return 'Свои ленты';
  return DEFAULT_NEWS_FEEDS.find((feed) => feed.id === key)?.label ?? (key || 'Лента');
}

function renderSkeletons() {
  if (!refs?.feed) return;
  refs.feed.innerHTML = Array.from({ length: 3 }, () => '<div class="news-skeleton" aria-hidden="true"></div>').join('');
}

function renderFeed() {
  if (!refs?.feed) return;

  renderWarning();

  if (loading && !items.length) {
    renderSkeletons();
    return;
  }

  const list = filteredItems();

  if (!list.length) {
    refs.feed.innerHTML = emptyMarkup();
    return;
  }

  refs.feed.innerHTML = list.slice(0, MAX_CARDS).map(cardMarkup).join('');
}

function cardMarkup(item) {
  const title = escapeHtml(String(item?.title ?? 'Без заголовка'));
  const summary = String(item?.summary ?? '').trim();
  const source = escapeHtml(String(item?.source ?? '').trim() || 'RSS');
  const category = escapeHtml(categoryLabel(item?.category));
  const time = escapeHtml(formatNewsTime(item?.publishedAt));
  const link = /^https?:\/\//i.test(String(item?.link ?? '')) ? String(item.link) : '';

  const body = `
    <div class="news-card__meta">
      <span class="news-card__source">${source}</span>
      <span class="news-card__dot" aria-hidden="true">·</span>
      <span class="news-card__category">${category}</span>
      <span class="news-card__dot" aria-hidden="true">·</span>
      <span class="news-card__time">${time}</span>
    </div>
    <p class="news-card__title">${title}</p>
    ${summary ? `<p class="news-card__summary">${escapeHtml(summary)}</p>` : ''}
    <span class="news-card__cta">Читать <span aria-hidden="true">→</span></span>`;

  if (!link) return `<article class="news-card aero-panel">${body}</article>`;

  return `<a class="news-card aero-panel" href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">${body}</a>`;
}

function emptyMarkup() {
  const title = lastError ? 'Не удалось загрузить ленту' : 'Новостей нет';
  const text = lastError
    ? `Причина: ${escapeHtml(lastError)}. Проверьте интернет и повторите попытку.`
    : 'Выбранные ленты не вернули ни одной новости. Включите категории в настройках RSS или добавьте свою ссылку.';

  return `
    <div class="news-empty">
      <span class="news-empty__icon" aria-hidden="true">📡</span>
      <p class="news-empty__title">${title}</p>
      <p class="news-empty__text">${text}</p>
      <button type="button" class="aero-btn aero-btn--accent" data-news-retry>Повторить</button>
    </div>`;
}

/* ===== Сводка вслух ===== */

async function readSummary() {
  if (!refs || summarising) return;

  const list = filteredItems();
  if (!list.length) {
    showBrief('В ленте пока нет новостей для сводки.', { meta: 'Нет заголовков' });
    return;
  }

  summarising = true;
  setBusy(refs.speak, true, 'Готовлю…');

  try {
    let text = '';
    let meta = `Топ-${Math.min(SUMMARY_LIMIT, list.length)} заголовков · без ИИ`;

    try {
      // Внешний предел: даже зависший провайдер не блокирует кнопку
      const ai = await withTimeout(
        askAiTextDirect({
          systemPrompt: SUMMARY_PROMPT,
          userPrompt: `Свежие новости:\n${digestOf(list)}`,
          state: getState(),
        }),
        SUMMARY_TIMEOUT,
        'таймаут сводки',
      );

      if (ai?.ok && ai.text) {
        text = ai.text;
        meta = ai.usedModel ? `ИИ · ${ai.usedModel}` : 'ИИ';
      }
    } catch (error) {
      console.warn('[news-ui] ИИ-сводка недоступна:', error);
    }

    if (!text) text = localSummary(list);

    showBrief(text, { meta });
    const spoken = speak(text, { onEnd: syncStopButton });
    if (!spoken && refs.briefMeta) refs.briefMeta.textContent = `${meta} · озвучка недоступна`;
    syncStopButton();
  } finally {
    summarising = false;
    setBusy(refs.speak, false);
  }
}

function digestOf(list) {
  return list.slice(0, 10).map((item, index) => {
    const summary = item?.summary ? ` — ${String(item.summary).slice(0, 160)}` : '';
    return `${index + 1}. ${item?.title ?? ''}${summary} (${item?.source || 'RSS'})`;
  }).join('\n');
}

function localSummary(list) {
  const headlines = list.slice(0, SUMMARY_LIMIT)
    .map((item, index) => `${index + 1}. ${item?.title ?? ''}`)
    .join(' ');

  return `Свежие новости. ${headlines} Подробности — в ленте.`;
}

function showBrief(text, { meta = '' } = {}) {
  if (!refs?.brief) return;

  refs.brief.hidden = false;
  refs.brief.open = true;
  if (refs.briefText) refs.briefText.textContent = String(text ?? '');
  if (refs.briefMeta) refs.briefMeta.textContent = meta;
  syncStopButton();
}

function syncStopButton() {
  if (!refs?.briefStop) return;
  refs.briefStop.hidden = !isSpeaking();
}

/* ===== Навигация в настройки RSS ===== */

function openRssSettings() {
  if (typeof window === 'undefined') return;

  window.location.hash = '#settings';
  window.setTimeout(() => {
    const block = document.querySelector('#settings-news');
    block?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  }, 280);
}

/* ===== Утилиты ===== */

function isNewsViewActive() {
  if (refs?.view?.classList?.contains('is-active')) return true;
  if (typeof window === 'undefined' || !window.location) return false;
  return String(window.location.hash ?? '').replace('#', '') === 'news';
}

function setBusy(button, busy, busyLabel = 'Загрузка…') {
  if (!button) return;

  if (busy) {
    if (!button.dataset.idleHtml) button.dataset.idleHtml = button.innerHTML;
    button.disabled = true;
    button.textContent = busyLabel;
    return;
  }

  button.disabled = false;
  if (button.dataset.idleHtml) {
    button.innerHTML = button.dataset.idleHtml;
    delete button.dataset.idleHtml;
  }
}

function formatClock(timestamp) {
  const date = new Date(Number(timestamp) || Date.now());
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** «15 мин назад» / «Сегодня, 14:10» / «Вчера, 09:20» / «30 декабря». */
export function formatNewsTime(value) {
  const date = new Date(String(value ?? ''));
  if (!value || Number.isNaN(date.getTime())) return 'Без даты';

  const now = new Date();
  const minutes = Math.floor((now.getTime() - date.getTime()) / 60000);

  if (minutes >= 0 && minutes < 1) return 'только что';
  if (minutes >= 1 && minutes < 60) return `${minutes} мин назад`;

  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;

  if (date.toDateString() === now.toDateString()) return `Сегодня, ${time}`;

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return `Вчера, ${time}`;

  const year = date.getFullYear() === now.getFullYear() ? '' : ` ${date.getFullYear()}`;
  return `${date.getDate()} ${MONTHS_GENITIVE[date.getMonth()]}${year}`;
}

function pluralize(count, forms) {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return forms[0];
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return forms[1];
  return forms[2];
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
