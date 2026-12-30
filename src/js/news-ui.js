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

/* ===== Полноэкранные плитки (Часть 4) ===== */

/** Ключ localStorage с выбранным видом ленты. */
const VIEW_MODE_KEY = 'aero_news_view_mode';
/** immersive — полноэкранные плитки, compact — компактный список. */
const VIEW_MODES = ['immersive', 'compact'];
/** Радиус «магнита» фокуса: доля высоты окна. */
const FOCUS_RADIUS = 0.62;
/** Порог, с которого карточка считается центральной. */
const CENTERED_FOCUS = 0.65;
/** Предел параллакса фото в пикселях. */
const PARALLAX_LIMIT = 18;

/** Крупные полупрозрачные символы тем для градиентной подложки. */
const CATEGORY_GLYPHS = {
  world: '🌍',
  tech: '💻',
  auto: '🚗',
  finance: '📈',
  custom: '📰',
};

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
/** Вид ленты: immersive (плитки) или compact (список). */
let viewMode = 'immersive';
/** Движок увеличения активен только на открытой вкладке новостей. */
let immersiveActive = false;
let immersiveFrame = 0;
let scrollBound = false;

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
    modeButtons: Array.from(document.querySelectorAll('[data-news-mode]')),
  };

  viewMode = readViewMode();

  bindEvents();
  settingsKey = buildSettingsKey();
  renderFilters();
  renderStatus();
  syncViewMode({ rerender: false });
  renderFeed();

  document.addEventListener('aero:view-change', (event) => {
    if (event?.detail?.view !== 'news') return;
    // Свежий кэш (30 мин) отрисуется мгновенно, истёкший — подтянется из сети
    const force = stale;
    stale = false;
    void load({ force });
  });

  // Полноэкранный движок и scroll-snap живут только на вкладке новостей
  document.addEventListener('aero:view-change', (event) => {
    const view = String(event?.detail?.view ?? '');
    if (view === 'news') {
      syncSnapAttribute();
      syncImmersiveEngine();
      return;
    }

    stopImmersiveLoop();
    syncSnapAttribute();
  });

  if (typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) syncImmersiveEngine();
    });
  }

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

  // Переключатель вида: «Экран» (плитки) ↔ «Список» (компактные карточки)
  (refs.modeButtons ?? []).forEach((button) => {
    button.addEventListener('click', () => setViewMode(button.dataset.newsMode));
  });

  // Битые картинки плавно прячем: остаётся красивый градиент темы.
  // ВАЖНО: событие `error` у <img> в DOM не всплывает (bubbles: false), поэтому
  // делегированный слушатель обязан быть в фазе захвата (capture = true),
  // иначе .is-broken не поставится и битое фото останется висеть.
  refs.feed?.addEventListener('error', handleImageError, true);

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

  // Свежие узлы: сразу расставляем фокус, чтобы плитки не «прыгали» при входе
  if (viewMode === 'immersive') scheduleImmersiveUpdate();
}

function cardMarkup(item) {
  return viewMode === 'immersive' ? immersiveCardMarkup(item) : compactCardMarkup(item);
}

/** Компактная карточка списка: прежний вид + миниатюра 72×72 при наличии фото. */
function compactCardMarkup(item) {
  const title = escapeHtml(String(item?.title ?? 'Без заголовка'));
  const summary = String(item?.summary ?? '').trim();
  const source = escapeHtml(String(item?.source ?? '').trim() || 'RSS');
  const category = escapeHtml(categoryLabel(item?.category));
  const time = escapeHtml(formatNewsTime(item?.publishedAt));
  const link = /^https?:\/\//i.test(String(item?.link ?? '')) ? String(item.link) : '';
  const image = newsImage(item);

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
    ${image ? `<img class="news-card__thumb" src="${escapeHtml(image)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : ''}
    <span class="news-card__cta">Читать <span aria-hidden="true">→</span></span>`;

  const classes = `news-card aero-panel${image ? ' news-card--thumb' : ''}`;
  if (!link) return `<article class="${classes}">${body}</article>`;

  return `<a class="${classes}" href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">${body}</a>`;
}

/** Полноэкранная плитка: фото во весь фон, Aero-шторка и крупный заголовок. */
function immersiveCardMarkup(item) {
  const title = escapeHtml(String(item?.title ?? 'Без заголовка'));
  const summary = String(item?.summary ?? '').trim();
  const source = escapeHtml(String(item?.source ?? '').trim() || 'RSS');
  const category = escapeHtml(categoryLabel(item?.category));
  const theme = categoryTheme(item?.category);
  const time = escapeHtml(formatNewsTime(item?.publishedAt));
  const link = /^https?:\/\//i.test(String(item?.link ?? '')) ? String(item.link) : '';
  const image = newsImage(item);

  const media = `
    <div class="news-card__media" aria-hidden="true">
      <div class="news-card__fallback" data-category="${theme}">
        <span class="news-card__glyph">${CATEGORY_GLYPHS[theme] ?? CATEGORY_GLYPHS.custom}</span>
      </div>
      ${image ? `<img class="news-card__img" src="${escapeHtml(image)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" data-news-image>` : ''}
    </div>`;

  const body = `
    ${media}
    <div class="news-card__topline">
      <span class="news-card__pill">${source}</span>
      <span class="news-card__pill news-card__pill--category">${category}</span>
      <span class="news-card__pill news-card__pill--time">${time}</span>
    </div>
    <div class="news-card__scrim">
      <p class="news-card__headline">${title}</p>
      ${summary ? `<p class="news-card__lead">${escapeHtml(summary)}</p>` : ''}
      <span class="news-card__more">Читать полностью <span aria-hidden="true">→</span></span>
    </div>`;

  const classes = `news-card news-card--immersive ${image ? 'news-card--photo' : 'news-card--gradient'}`;
  if (!link) return `<article class="${classes}">${body}</article>`;

  return `<a class="${classes}" href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">${body}</a>`;
}

/** Тема градиентной подложки: world | tech | auto | finance | custom. */
function categoryTheme(id) {
  const key = String(id ?? '').trim();
  return Object.prototype.hasOwnProperty.call(CATEGORY_GLYPHS, key) ? key : 'world';
}

/** Только http(s)-картинки: защита от data: и мусора из лент. */
function newsImage(item) {
  const value = String(item?.image ?? '').trim();
  return /^https?:\/\//i.test(value) ? value : '';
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

/* ===== Полноэкранные плитки: вид ленты и rAF-движок скролла ===== */

function readViewMode() {
  try {
    const raw = localStorage.getItem(VIEW_MODE_KEY);
    return VIEW_MODES.includes(raw) ? raw : 'immersive';
  } catch (error) {
    return 'immersive';
  }
}

function saveViewMode(mode) {
  try {
    localStorage.setItem(VIEW_MODE_KEY, mode);
  } catch (error) {
    // приватный режим — просто не сохраняем
  }
}

function prefersReducedMotion() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch (error) {
    return false;
  }
}

/** «Экран» ↔ «Список»: сохраняем выбор и перерисовываем ленту. */
function setViewMode(mode) {
  const next = VIEW_MODES.includes(mode) ? mode : 'immersive';
  if (next === viewMode) return;

  triggerHaptic('light');
  viewMode = next;
  saveViewMode(viewMode);
  syncViewMode();
}

/**
 * Синхронизирует кнопки-чипсы, класс ленты, scroll-snap и движок.
 * @param {{ rerender?: boolean }} options
 */
function syncViewMode({ rerender = true } = {}) {
  if (!refs) return;

  const immersive = viewMode === 'immersive';
  refs.feed?.classList.toggle('news-feed--immersive', immersive);

  (refs.modeButtons ?? []).forEach((button) => {
    const active = button.dataset.newsMode === viewMode;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  });

  if (rerender) renderFeed();

  // Магнитный доводчик: включён только для «Экрана» на открытой вкладке новостей
  syncSnapAttribute();
  syncImmersiveEngine();
}

/** Движок работает только на открытой вкладке новостей в режиме плиток. */
function syncImmersiveEngine() {
  const shouldRun = viewMode === 'immersive'
    && isNewsViewActive()
    && !prefersReducedMotion()
    && typeof document !== 'undefined'
    && document.hidden !== true;

  if (shouldRun) {
    startImmersiveLoop();
    return;
  }

  stopImmersiveLoop();
}

/**
 * Магнитный доводчик: scroll-snap только на открытом экране новостей,
 * чтобы не влиять на прокрутку Календаря, ИИ и Настроек.
 */
function syncSnapAttribute() {
  if (typeof document === 'undefined' || !document.documentElement) return;

  const active = viewMode === 'immersive' && isNewsViewActive() && !prefersReducedMotion();
  const root = document.documentElement;

  if (active) root.setAttribute('data-news-snap', 'true');
  else root.removeAttribute('data-news-snap');
}

function bindScrollListeners() {
  if (scrollBound || typeof window === 'undefined') return;

  window.addEventListener('scroll', scheduleImmersiveUpdate, { passive: true });
  window.addEventListener('resize', scheduleImmersiveUpdate, { passive: true });
  scrollBound = true;
}

function startImmersiveLoop() {
  if (typeof window === 'undefined') return;
  bindScrollListeners();
  immersiveActive = true;
  scheduleImmersiveUpdate();
}

function stopImmersiveLoop() {
  immersiveActive = false;

  if (immersiveFrame && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
    window.cancelAnimationFrame(immersiveFrame);
  }
  immersiveFrame = 0;
  resetCardsFocus();
}

/** Не чаще одного обновления за кадр. */
function scheduleImmersiveUpdate() {
  if (!immersiveActive) return;
  if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
    updateImmersiveCards();
    return;
  }
  if (immersiveFrame) return;

  immersiveFrame = window.requestAnimationFrame(() => {
    immersiveFrame = 0;
    updateImmersiveCards();
  });
}

/** Сбрасывает инлайн-переменные: карточки остаются полноразмерными (--focus: 1). */
function resetCardsFocus() {
  if (!refs?.feed) return;

  refs.feed.querySelectorAll('.news-card--immersive').forEach((card) => {
    card.style.removeProperty('--focus');
    card.style.removeProperty('--parallax');
    card.classList.remove('is-centered');
  });
}

/**
 * Лёгкий 60 FPS контроллер: близость центра карточки к центру окна.
 * Пишет --focus (0..1), --parallax (−18..18px) и класс .is-centered.
 * @returns {number} сколько плиток обработано
 */
export function updateImmersiveCards() {
  if (!refs?.feed || typeof window === 'undefined') return 0;
  if (!immersiveActive || viewMode !== 'immersive' || prefersReducedMotion()) return 0;

  const cards = Array.from(refs.feed.querySelectorAll('.news-card--immersive'));
  if (!cards.length) return 0;

  const viewportHeight = window.innerHeight || 1;
  const viewportCenter = viewportHeight / 2;
  let best = null;

  cards.forEach((card) => {
    const rect = card.getBoundingClientRect();
    const height = rect.height || 1;

    // Далеко за пределами экрана — не трогаем стили и не считаем фокус
    if (rect.bottom < -height * 0.3 || rect.top > viewportHeight + height * 0.3) {
      card.classList.remove('is-centered');
      return;
    }

    const center = rect.top + height / 2;
    const distance = Math.abs(center - viewportCenter);
    const focus = Math.max(0, Math.min(1, 1 - distance / (viewportHeight * FOCUS_RADIUS)));
    const rawParallax = ((center - viewportCenter) / (viewportHeight / 2)) * PARALLAX_LIMIT;
    const parallax = Math.max(-PARALLAX_LIMIT, Math.min(PARALLAX_LIMIT, rawParallax));

    card.style.setProperty('--focus', focus.toFixed(3));
    card.style.setProperty('--parallax', `${parallax.toFixed(1)}px`);

    if (!best || focus > best.focus) best = { card, focus };
  });

  cards.forEach((card) => card.classList.remove('is-centered'));
  if (best && best.focus >= CENTERED_FOCUS) best.card.classList.add('is-centered');

  return cards.length;
}

/** Битое фото плавно скрываем — остаётся градиентная подложка категории. */
function handleImageError(event) {
  const target = event?.target;
  if (!target || typeof target.classList?.add !== 'function') return;
  if (typeof target.matches === 'function' && !target.matches('.news-card__img, .news-card__thumb')) return;

  target.classList.add('is-broken');
  if (typeof target.setAttribute === 'function') target.setAttribute('aria-hidden', 'true');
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
