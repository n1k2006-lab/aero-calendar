/**
 * season-music.js — фоновая музыка сезонов (Вивальди, «Времена года»).
 *
 * Две деки HTMLAudioElement (A и B) играют по кругу (loop) и перетекают друг
 * в друга при смене сезона: старая плавно уходит в 0 и встаёт на паузу, новая
 * нарастает до целевой громкости (кроссфейд 1200 мс). Файлы лежат в
 * public/audio/<сезон>.mp3 и грузятся по относительному пути ./audio/… —
 * точно как ./bg/… в seasons.js, поэтому работает и на Vite, и в APK
 * (vite.config.js: base = './').
 *
 * Модуль безопасен для импорта в Node: без window/Audio/HtmlAudioElement
 * все функции молча возвращают статус 'paused' и ничего не создают.
 * Состояние живёт в state.js (seasonMusicEnabled / seasonMusicVolume),
 * поэтому плеер переживает перезагрузку и подчиняется «Сбросить данные».
 */

import {
  getState,
  normalizeSeasonMusicVolume,
  setVisualSettings,
  subscribe,
} from './state.js';
import { SEASON_ORDER, getEffectiveSeason } from './seasons.js';

/** Каталог с mp3 внутри public/ — относительный путь, как у ./bg/*.jpg. */
export const SEASON_MUSIC_FOLDER = './audio';

/** Треки Вивальди: по одному концерту на сезон. */
export const SEASON_TRACKS = {
  winter: { title: 'Вивальди — «Зима»', subtitle: 'Концерт фа минор, RV 297', file: 'winter.mp3' },
  spring: { title: 'Вивальди — «Весна»', subtitle: 'Концерт ми мажор, RV 269', file: 'spring.mp3' },
  summer: { title: 'Вивальди — «Лето»', subtitle: 'Концерт соль минор, RV 315', file: 'summer.mp3' },
  autumn: { title: 'Вивальди — «Осень»', subtitle: 'Концерт фа мажор, RV 293', file: 'autumn.mp3' },
};

/** Кроссфейд при смене сезона (по ТЗ — 1200 мс). */
export const CROSSFADE_MS = 1200;

/** Длительности мягких фейдов для остальных сценариев. */
const TOGGLE_FADE_IN_MS = 600;
const TOGGLE_FADE_OUT_MS = 450;
const VOICE_FADE_MS = 200;
const RESUME_FADE_MS = 600;
/** Шаг интерполяции громкости: плавно, но без сотен вызовов в секунду. */
const FADE_STEP_MS = 40;

/** Возможные статусы плеера. */
export const SEASON_MUSIC_STATUSES = ['playing', 'paused', 'waiting', 'error'];

const DECK_KEYS = ['a', 'b'];

/* ===== Внутреннее состояние ===== */

const decks = { a: null, b: null };
const fadeTimers = { a: 0, b: 0 };

let activeKey = 'a';
let status = 'paused';
/** Сезон, который сейчас звучит (или звучал последним) на активной деке. */
let currentSeason = '';
/** «Живая» громкость во время движения ползунка (до сохранения в state.js). */
let liveVolume = null;
/** Музыка уступила микрофону: не запускаем её до resumeAfterVoice(). */
let voicePaused = false;
/** Вернуть музыку после возврата из фона. */
let resumeWhenVisible = false;
/** Длительность фейда, запрошенная вызывающим кодом (toggle: 600/450 мс). */
let pendingFadeMs = 0;

let lastEnabled = null;
let lastVolume = null;
let lastSeason = '';
let initialized = false;
let statusListener = null;
let gestureUnlockBound = false;

/* ===== Мелкие помощники ===== */

const clamp01 = (value) => Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));

function hasAudio() {
  return typeof Audio === 'function';
}

function isHidden() {
  return typeof document !== 'undefined' && document !== null && document.hidden === true;
}

/** Включена ли музыка в сохранённом состоянии. */
function isMusicEnabled() {
  try {
    return getState().seasonMusicEnabled === true;
  } catch (error) {
    return false;
  }
}

/** Громкость из state.js (0..100) с защитой от битых значений. */
function readVolume() {
  try {
    return normalizeSeasonMusicVolume(getState().seasonMusicVolume);
  } catch (error) {
    return normalizeSeasonMusicVolume(undefined);
  }
}

/** Целевая громкость деки 0..1: живая (ползунок) или сохранённая. */
function targetVolume() {
  const percent = liveVolume === null ? readVolume() : liveVolume;
  return clamp01(percent / 100);
}

/** Активный сезон с учётом ручного режима (auto → по месяцу). */
function getActiveSeason() {
  try {
    const season = getEffectiveSeason();
    return SEASON_TRACKS[season] ? season : SEASON_ORDER[0];
  } catch (error) {
    return SEASON_ORDER[0];
  }
}

/** Трек сезона (объект с title/subtitle/file). */
export function getSeasonTrack(season = getActiveSeason()) {
  return SEASON_TRACKS[season] ?? SEASON_TRACKS[SEASON_ORDER[0]];
}

/** Относительный URL файла: ./audio/winter.mp3 — работает и в WebView (base ./). */
export function getSeasonTrackUrl(season = getActiveSeason()) {
  return `${SEASON_MUSIC_FOLDER}/${getSeasonTrack(season).file}`;
}

/* ===== Статус и уведомление UI ===== */

/**
 * Статус плеера для UI и тестов:
 *   playing — играет; paused — на паузе (или выключено);
 *   waiting — браузер заблокировал автозапуск, ждём касания;
 *   error   — файл не загрузился/не декодировался.
 */
export function getSeasonMusicStatus() {
  const season = currentSeason || getActiveSeason();
  return {
    status,
    season,
    track: SEASON_TRACKS[season] ?? null,
  };
}

function emitStatus() {
  const payload = getSeasonMusicStatus();

  if (typeof statusListener === 'function') {
    try {
      statusListener(payload);
    } catch (error) {
      console.warn('[season-music] Ошибка в обработчике статуса:', error);
    }
  }

  if (typeof document === 'undefined' || typeof CustomEvent !== 'function') return;
  if (typeof document.dispatchEvent !== 'function') return;

  try {
    document.dispatchEvent(new CustomEvent('aero:season-music', { detail: payload }));
  } catch (error) {
    // без DOM-события плеер продолжает работать
  }
}

function setStatus(next) {
  status = SEASON_MUSIC_STATUSES.includes(next) ? next : 'paused';
  emitStatus();
  return status;
}

/* ===== Деки и фейды ===== */

function createDeck() {
  const deck = new Audio();
  deck.loop = true;
  deck.preload = 'none';
  deck.volume = 0;

  if (typeof deck.addEventListener === 'function') {
    deck.addEventListener('error', () => {
      if (decks[activeKey] === deck) setStatus('error');
    });
    deck.addEventListener('playing', () => {
      if (decks[activeKey] === deck) setStatus('playing');
    });
  }

  return deck;
}

/** Создаёт обе деки один раз; в Node (без Audio) возвращает false. */
function ensureDecks() {
  if (!hasAudio()) return false;

  try {
    if (!decks.a) decks.a = createDeck();
    if (!decks.b) decks.b = createDeck();
  } catch (error) {
    console.warn('[season-music] Не удалось создать аудиодеки:', error);
    return false;
  }

  return true;
}

function clearFade(key) {
  const timer = fadeTimers[key];
  if (!timer) return;
  try {
    clearInterval(timer);
  } catch (error) {
    // таймер уже снят
  }
  fadeTimers[key] = 0;
}

/**
 * Плавно меняет громкость деки 0..1 за duration мс.
 * Интерполяция по Date.now(): работает и в фоне, когда requestAnimationFrame
 * останавливается, и в Node-тестах (setInterval доступен везде).
 */
function fadeDeck(key, target, duration, done) {
  const deck = decks[key];
  if (!deck) return;

  clearFade(key);
  const to = clamp01(target);
  const ms = Number(duration) > 0 ? Number(duration) : 0;

  if (!ms || typeof setInterval !== 'function') {
    deck.volume = to;
    if (typeof done === 'function') done();
    return;
  }

  const from = Number.isFinite(deck.volume) ? deck.volume : 0;
  const startedAt = Date.now();

  fadeTimers[key] = setInterval(() => {
    const progress = Math.min(1, (Date.now() - startedAt) / ms);
    deck.volume = clamp01(from + (to - from) * progress);

    if (progress >= 1) {
      clearFade(key);
      if (typeof done === 'function') done();
    }
  }, FADE_STEP_MS);
}

/** Запуск деки. Возвращает false, если браузер заблокировал автозапуск. */
async function playDeck(key) {
  const deck = decks[key];
  if (!deck || typeof deck.play !== 'function') return false;

  try {
    await deck.play();
    return true;
  } catch (error) {
    return false;
  }
}

function pauseDeck(key, { keepVolume = false } = {}) {
  const deck = decks[key];
  if (!deck) return;

  clearFade(key);
  try {
    deck.pause();
  } catch (error) {
    // дека могла быть уже освобождена WebView
  }
  if (!keepVolume) deck.volume = 0;
}

/** Немедленная пауза обеих дек (сворачивание приложения, pagehide). */
function pauseAllImmediately() {
  DECK_KEYS.forEach((key) => pauseDeck(key, { keepVolume: true }));
}

/* ===== Воспроизведение ===== */

/**
 * Кроссфейд на трек сезона: новая дека стартует с нуля и нарастает,
 * старая уходит в 0 и встаёт на паузу.
 * @returns {Promise<boolean>} true, если воспроизведение реально началось
 */
async function startTrack(season, fadeMs = CROSSFADE_MS) {
  if (!ensureDecks()) return false;

  const nextSeason = SEASON_TRACKS[season] ? season : getActiveSeason();
  const target = targetVolume();

  // Этот же трек уже звучит — просто доводим громкость до целевой.
  if (status === 'playing' && currentSeason === nextSeason) {
    fadeDeck(activeKey, target, fadeMs);
    return true;
  }

  const fromKey = activeKey;
  const toKey = fromKey === 'a' ? 'b' : 'a';
  const fromDeck = decks[fromKey];
  const toDeck = decks[toKey];
  if (!toDeck) return false;

  toDeck.volume = 0;
  toDeck.src = getSeasonTrackUrl(nextSeason);
  try {
    toDeck.currentTime = 0;
  } catch (error) {
    // метаданные ещё не приехали — старт всё равно пройдёт с начала
  }

  const started = await playDeck(toKey);
  if (!started) {
    // Автозапуск заблокирован (WebView/браузер): ждём первого касания
    setStatus('waiting');
    armGestureUnlock();
    return false;
  }

  activeKey = toKey;
  currentSeason = nextSeason;
  fadeDeck(toKey, target, fadeMs);

  if (fromDeck) {
    fadeDeck(fromKey, 0, fadeMs, () => {
      try {
        fromDeck.pause();
      } catch (error) {
        // дека уже остановлена
      }
    });
  }

  setStatus('playing');
  return true;
}

/** Есть ли на активной деке уже загруженный трек (возврат с той же секунды). */
function hasActiveTrack() {
  const deck = decks[activeKey];
  return Boolean(deck && currentSeason && deck.src);
}

/** Возврат к уже игравшему треку без перезагрузки файла (пауза → игра). */
async function resumeActive(fadeMs = RESUME_FADE_MS) {
  if (!ensureDecks() || !hasActiveTrack()) return false;

  const started = await playDeck(activeKey);
  if (!started) {
    setStatus('waiting');
    armGestureUnlock();
    return false;
  }

  fadeDeck(activeKey, targetVolume(), fadeMs);
  setStatus('playing');
  return true;
}

/** Продолжить текущий трек либо кроссфейдом перейти на актуальный сезон. */
async function resumePlayback(fadeMs = RESUME_FADE_MS) {
  if (!isMusicEnabled() || voicePaused || isHidden()) return false;

  const season = getActiveSeason();
  if (currentSeason === season && hasActiveTrack()) return resumeActive(fadeMs);

  return startTrack(season, fadeMs);
}

/** Мягкая остановка: обе деки уходят в 0 и встают на паузу. */
function stopPlayback(fadeMs = TOGGLE_FADE_OUT_MS) {
  voicePaused = false;
  resumeWhenVisible = false;

  if (!ensureDecks()) {
    setStatus('paused');
    return false;
  }

  DECK_KEYS.forEach((key) => {
    const deck = decks[key];
    if (!deck) return;
    fadeDeck(key, 0, fadeMs, () => {
      try {
        deck.pause();
      } catch (error) {
        // дека уже остановлена
      }
    });
  });

  setStatus('paused');
  return true;
}

/**
 * Политика автозапуска WebView: если play() отклонён, музыка ждёт первого
 * касания экрана и стартует ровно один раз ({ once: true }).
 */
function armGestureUnlock() {
  if (gestureUnlockBound) return;
  if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;

  gestureUnlockBound = true;

  const unlock = (event) => {
    gestureUnlockBound = false;
    if (typeof document.removeEventListener === 'function') {
      document.removeEventListener('pointerdown', unlock, true);
    }

    // Тап по самим элементам музыки обработает их собственный click-обработчик
    // (внутри жеста play() разрешён) — иначе музыка стартовала бы дважды.
    const target = event?.target ?? null;
    if (target && typeof target.closest === 'function'
      && target.closest('#topbar-music-btn, #visual-season-music')) {
      if (status === 'waiting') armGestureUnlock();
      return;
    }

    if (!isMusicEnabled() || voicePaused || isHidden()) return;
    void resumePlayback(TOGGLE_FADE_IN_MS);
  };

  try {
    document.addEventListener('pointerdown', unlock, { once: true, capture: true });
  } catch (error) {
    gestureUnlockBound = false;
  }
}

/* ===== Жизненный цикл: фон и возврат ===== */

function onVisibilityChange() {
  if (isHidden()) {
    // Сворачивание: сразу ставим обе деки на паузу, чтобы WebView не тянул
    // аудио в фоне и не терял батарею
    resumeWhenVisible = status === 'playing';
    pauseAllImmediately();
    if (status === 'playing') setStatus('paused');
    return;
  }

  if (!resumeWhenVisible) return;
  resumeWhenVisible = false;
  if (!isMusicEnabled() || voicePaused) return;
  void resumePlayback(RESUME_FADE_MS);
}

function bindLifecycle() {
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('pagehide', () => {
      resumeWhenVisible = status === 'playing';
      pauseAllImmediately();
    });
  }
}

/* ===== Реакция на state.js ===== */

/**
 * Сверяет состояние с последним применённым и доводит плеер:
 *  - выключили музыку → мягкий fadeOut (450 мс) и пауза;
 *  - включили → fadeIn (600 мс), запрошенный toggleSeasonMusic();
 *  - сменился сезон → кроссфейд 1200 мс;
 *  - изменилась громкость → мгновенная корректировка активной деки.
 */
async function applyState() {
  const enabled = isMusicEnabled();
  const volume = readVolume();
  const season = getActiveSeason();

  const enabledChanged = enabled !== lastEnabled;
  const volumeChanged = volume !== lastVolume;
  const seasonChanged = season !== lastSeason;

  lastEnabled = enabled;
  lastVolume = volume;
  lastSeason = season;

  // Сохранённая громкость — источник истины, живое значение ползунка сбрасываем
  if (volumeChanged) liveVolume = null;

  const fadeMs = pendingFadeMs;
  pendingFadeMs = 0;

  if (!enabled) {
    if (enabledChanged) stopPlayback(fadeMs || TOGGLE_FADE_OUT_MS);
    return;
  }

  if (voicePaused || isHidden()) return;

  if (enabledChanged || seasonChanged) {
    await startTrack(season, fadeMs || CROSSFADE_MS);
    return;
  }

  if (volumeChanged && status === 'playing') {
    fadeDeck(activeKey, targetVolume(), 0);
  }
}

/* ===== Публичный API ===== */

/**
 * Подключение плеера к UI и state.js.
 * @param {{ onStatusChange?: (payload: { status: string, season: string, track: object|null }) => void }} options
 * @returns {() => void} функция очистки (таймеры, деки, подписка)
 */
export function initSeasonMusic({ onStatusChange } = {}) {
  statusListener = typeof onStatusChange === 'function' ? onStatusChange : null;

  if (initialized) {
    emitStatus();
    return () => {};
  }
  initialized = true;

  lastEnabled = isMusicEnabled();
  lastVolume = readVolume();
  lastSeason = getActiveSeason();
  currentSeason = SEASON_TRACKS[lastSeason] ? lastSeason : '';

  bindLifecycle();
  const unsubscribe = subscribe(() => {
    void applyState();
  });

  if (lastEnabled) {
    // Музыка была включена до перезагрузки: пробуем старт, а если WebView
    // заблокирует автозапуск — ждём первого касания и играем плавно
    void resumePlayback(RESUME_FADE_MS).then((started) => {
      if (started || !hasAudio()) return;
      setStatus('waiting');
      armGestureUnlock();
    });
  } else {
    setStatus('paused');
  }

  emitStatus();

  return () => {
    unsubscribe();
    pendingFadeMs = 0;
    initialized = false;
    statusListener = null;
    stopPlayback(0);
  };
}

/**
 * Быстрая кнопка в шапке и тумблер в Настройках.
 * Воспроизведение стартует/останавливается здесь же — прямо в обработчике
 * клика, поэтому политика автозапуска WebView разрешает play().
 * @returns {boolean} новое значение seasonMusicEnabled
 */
export function toggleSeasonMusic() {
  const enabled = isMusicEnabled();

  // Музыка включена, но воспроизведение ещё ни разу не стартовало (WebView
  // заблокировал автозапуск): первый клик запускает трек, а не выключает музыку.
  if (enabled && status === 'waiting') {
    pendingFadeMs = TOGGLE_FADE_IN_MS;
    void resumePlayback(TOGGLE_FADE_IN_MS);
    return true;
  }

  const next = !enabled;

  // Длительность фейда передаём в applyState() через pendingFadeMs:
  // 600 мс на включение и 450 мс на выключение
  pendingFadeMs = next ? TOGGLE_FADE_IN_MS : TOGGLE_FADE_OUT_MS;
  setVisualSettings({ seasonMusicEnabled: next });

  return next;
}

/**
 * Живая громкость во время движения ползунка: сразу меняет громкость
 * активной деки, без записи в localStorage и перерисовок.
 * @param {number|string} value 0..100
 * @returns {number} применённое значение
 */
export function setSeasonMusicVolumeLive(value) {
  const percent = normalizeSeasonMusicVolume(value);
  liveVolume = percent;

  const deck = decks[activeKey];
  if (deck) {
    clearFade(activeKey);
    deck.volume = clamp01(percent / 100);
  }

  return percent;
}

/**
 * Старт диктовки: музыка мягко уступает микрофону (fadeOut 200 мс).
 * Флаг voicePaused запоминает, что вернуть музыку нужно после диктовки.
 * @returns {boolean} true, если музыка действительно была поставлена на паузу
 */
export function pauseForVoice() {
  if (status !== 'playing') return false;

  voicePaused = true;

  if (!ensureDecks()) return false;

  // Вторая дека может ещё доигрывать кроссфейд — гасим её сразу
  const otherKey = activeKey === 'a' ? 'b' : 'a';
  pauseDeck(otherKey);

  const deck = decks[activeKey];
  fadeDeck(activeKey, 0, VOICE_FADE_MS, () => {
    try {
      deck?.pause();
    } catch (error) {
      // дека уже остановлена
    }
  });

  setStatus('paused');
  return true;
}

/**
 * Диктовка закончилась: возвращаем музыку, только если она играла до этого
 * и пользователь не выключил её сам.
 * @returns {boolean} true, если воспроизведение возобновлено
 */
export function resumeAfterVoice() {
  if (!voicePaused) return false;

  voicePaused = false;
  if (!isMusicEnabled() || isHidden()) return false;

  void resumePlayback(RESUME_FADE_MS);
  return true;
}



