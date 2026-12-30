/**
 * voice.js — голосовой контур Aero Calendar (Этап 4).
 *
 * STT: Web Speech API (SpeechRecognition) с оверлеем прослушивания,
 *      живым interim-текстом и кнопками «Отмена» / «Готово».
 * TTS: speechSynthesis с подбором русского голоса, скоростью из настроек,
 *      индикатором «Говорю…» и локальным брифингом дня.
 * Capacitor: тонкий адаптер — `detectVoiceBackend()`, `startWebListening()`,
 *      `speakWeb()` изолированы, чтобы на этапе APK подключить нативные плагины
 *      `@capacitor-community/speech-recognition` и `@capacitor-community/text-to-speech`.
 *      У нативной диктовки два режима (настройка aiNativePopup в state.js):
 *      A) системное окно Android (popup: true, partialResults: false);
 *      B) фоновый Aero-оверлей (popup: false, partialResults: true) — здесь
 *         start() резолвится сразу с пустым результатом, поэтому сессия
 *         завершается по partialResults / listeningState('stopped') / кнопкам.
 *
 * Экспорты Этапа 1 сохранены: isRecognitionSupported, isSynthesisSupported,
 * initVoice, startListening, stopListening, speak.
 */

import { getEventsByDate, getState, parseISODate, todayISO } from './state.js';
import { describeWeather, getWeather } from './weather.js';
import { askAssistant } from './ai-assistant.js';
import { triggerHaptic } from './haptics.js';
// Фоновая музыка сезона уступает микрофону и возвращается после диктовки
import { pauseForVoice, resumeAfterVoice } from './season-music.js';

/* ===== Константы ===== */

const WEATHER_CACHE_KEY = 'aero_weather_cache_v1';
const RECOGNITION_LANG = 'ru-RU';
const DEFAULT_SPEECH_RATE = 1;
const MIN_SPEECH_RATE = 0.5;
const MAX_SPEECH_RATE = 2;

const WEEKDAYS_FULL = [
  'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота', 'воскресенье',
];
const WEEKDAYS_SHORT = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const MONTHS_GENITIVE = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
];

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const VOICE_ERRORS = {
  unsupported: 'Голосовой ввод не поддерживается этим браузером. Введите команду текстом.',
  'not-allowed': 'Доступ к микрофону запрещён. Разрешите его в настройках браузера и попробуйте снова.',
  'service-not-allowed': 'Браузер запретил сервис распознавания речи. Проверьте разрешения микрофона.',
  'no-speech': 'Речь не распознана. Попробуйте сказать команду ещё раз.',
  'audio-capture': 'Микрофон не найден. Проверьте, что устройство подключено.',
  network: 'Нет связи с сервисом распознавания речи. Проверьте интернет-соединение.',
  'language-not-supported': 'Русский язык не поддерживается распознаванием в этом браузере.',
  'native-unavailable': 'На устройстве не установлен голосовой сервис Google. Установите «Google» или «Речевые сервисы Google» и повторите.',
  'bad-grammar': 'Не удалось разобрать речь. Попробуйте сформулировать команду иначе.',
  unknown: 'Не удалось распознать речь. Попробуйте ещё раз.',
};

const SPEAKING_ICON = `
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7"
    stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M11 5 6.5 9H3v6h3.5L11 19V5Z" /><path d="M15.5 8.5a5 5 0 0 1 0 7" /><path d="M18 6a8.5 8.5 0 0 1 0 12" />
  </svg>`;

const MIC_ICON = `
  <svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="1.6"
    stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <rect x="9" y="2" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0" /><path d="M12 18v4M8 22h8" />
  </svg>`;

/* ===== Состояние модуля ===== */

let recognition = null;
let listening = false;
let interimTranscript = '';
let finalTranscript = '';

let overlayEl = null;
let speakingEl = null;
let boundMicButton = null;
let globalEventsBound = false;

let speakingActive = false;
let voicesLoaded = false;
let commandHandler = null;

/* Нативные плагины Capacitor (загружаются лениво только на устройстве) */
let nativeSpeech = null;
let nativeTts = null;
/** Статус нативного TTS: unknown → проверяется, active → плагин найден, missing → нет. */
let nativeTtsState = 'unknown';
let nativeSpeechListeners = [];
let nativeDictationActive = false;
let nativeSpeechPromise = null;
let nativeTtsPromise = null;
let speechToken = 0;

/* Нативная диктовка (Android): сессия и тайминги аудиофокуса */
let dictationToken = 0;
let nativeSession = null;

/* Режим A — системное окно распознавания Android (popup: true) */
const NATIVE_POPUP_PROMPT = 'Говорите команду…';
const NATIVE_POPUP_RELEASE_MS = 120;

/* Режим B — фоновый Aero-оверлей (popup: false, partialResults: true) */
const NATIVE_AUDIO_RELEASE_MS = 150;
const NATIVE_RESTART_WAIT_MS = 250;
const NATIVE_DONE_WAIT_MS = 450;
const NATIVE_BUSY_RETRY_MS = 350;
const NATIVE_STOP_FALLBACK_MS = 900;
const NATIVE_SESSION_TIMEOUT_MS = 25000;

/* ===== Поддержка, бэкенд и инициализация ===== */

export function isRecognitionSupported() {
  if (typeof window === 'undefined') return false;
  return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
}

export function isSynthesisSupported() {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

/**
 * Тонкий слой-адаптер: в нативной сборке Capacitor работаем через плагины
 * `@capacitor-community/speech-recognition` и `text-to-speech`,
 * иначе — через Web Speech API. Мок `window.Capacitor.Plugins` тоже считается нативом.
 */
export function detectVoiceBackend() {
  if (typeof window === 'undefined') return 'web';

  const capacitor = window.Capacitor;
  if (!capacitor) return 'web';

  try {
    if (typeof capacitor.isNativePlatform === 'function' && capacitor.isNativePlatform()) {
      return 'capacitor';
    }
  } catch (error) {
    // некорректный мок моста — продолжаем проверку по плагинам
  }

  const plugins = capacitor.Plugins;
  if (plugins && (plugins.SpeechRecognition || plugins.TextToSpeech)) return 'capacitor';
  return 'web';
}

function getCapacitorPlugin(name) {
  if (typeof window === 'undefined') return null;
  return window.Capacitor?.Plugins?.[name] ?? null;
}

function isNativePlatform() {
  if (typeof window === 'undefined') return false;
  const capacitor = window.Capacitor;
  if (!capacitor || typeof capacitor.isNativePlatform !== 'function') return false;
  try {
    return Boolean(capacitor.isNativePlatform());
  } catch (error) {
    return false;
  }
}

/** Нативные плагины: @capacitor/core + мост Capacitor, затем ленивый динамический импорт. */
let capacitorCorePromise = null;

async function getCapacitorCore() {
  if (capacitorCorePromise) return capacitorCorePromise;

  capacitorCorePromise = import('@capacitor/core')
    .then((module) => module.Capacitor ?? module.default ?? null)
    .catch((error) => {
      console.warn('[voice] @capacitor/core недоступен:', error);
      return null;
    });

  return capacitorCorePromise;
}

async function getNativeSpeechPlugin() {
  if (nativeSpeech) return nativeSpeech;

  const fromBridge = getCapacitorPlugin('SpeechRecognition');
  if (fromBridge?.start) {
    nativeSpeech = fromBridge;
    return nativeSpeech;
  }

  const core = await getCapacitorCore();
  const fromCore = core?.Plugins?.SpeechRecognition;
  if (fromCore?.start) {
    nativeSpeech = fromCore;
    return nativeSpeech;
  }

  if (!nativeSpeechPromise) {
    nativeSpeechPromise = import('@capacitor-community/speech-recognition')
      .then((module) => module.SpeechRecognition ?? module.default ?? null)
      .catch((error) => {
        console.warn('[voice] @capacitor-community/speech-recognition недоступен:', error);
        return null;
      });
  }

  const plugin = await nativeSpeechPromise;
  if (plugin && !nativeSpeech) nativeSpeech = plugin;
  return nativeSpeech;
}

async function getNativeTtsPlugin() {
  if (nativeTts) return nativeTts;

  const fromBridge = getCapacitorPlugin('TextToSpeech');
  if (fromBridge?.speak) {
    nativeTts = fromBridge;
    return nativeTts;
  }

  const core = await getCapacitorCore();
  const fromCore = core?.Plugins?.TextToSpeech;
  if (fromCore?.speak) {
    nativeTts = fromCore;
    return nativeTts;
  }

  if (!nativeTtsPromise) {
    nativeTtsPromise = import('@capacitor-community/text-to-speech')
      .then((module) => module.TextToSpeech ?? module.default ?? null)
      .catch((error) => {
        console.warn('[voice] @capacitor-community/text-to-speech недоступен:', error);
        return null;
      });
  }

  const plugin = await nativeTtsPromise;
  if (plugin && !nativeTts) nativeTts = plugin;
  return nativeTts;
}

/** Прогреваем плагины при старте, чтобы микрофон отвечал мгновенно. */
function preloadNativePlugins() {
  if (!isNativePlatform()) return;
  void getCapacitorCore();
  void getNativeSpeechPlugin();
  void getNativeTtsPlugin();
}

export function initVoice(options = {}) {
  if (typeof options?.onCommand === 'function') commandHandler = options.onCommand;
  bindGlobalEvents();
  bindMicButton();
  renderVoiceStatus();
  ensureVoicesLoaded();
  preloadNativePlugins();
  // На Android window.speechSynthesis может отсутствовать — проверяем плагин
  void refreshTtsStatus();
}

/**
 * STT-бейдж: на Android Web Speech API нет, зато есть нативный распознаватель.
 */
function sttStatusLabel(native) {
  if (isRecognitionSupported()) return 'поддерживается';
  if (native) return 'нативно';
  return 'нет';
}

/**
 * TTS-бейдж: на Android «нет» означало лишь отсутствие window.speechSynthesis.
 * Если найден @capacitor-community/text-to-speech — показываем «Android · активна».
 */
function ttsStatusLabel(native) {
  if (native && nativeTtsState === 'active') return 'Android · активна';
  if (isSynthesisSupported()) return 'активна';
  if (native && nativeTtsState === 'unknown') return 'проверяю…';
  return 'нет';
}

function renderVoiceStatus() {
  const root = query('#voice-status');
  if (!root) return;

  const native = detectVoiceBackend() === 'capacitor';
  const backendLabel = native ? 'Capacitor · нативно' : 'Web Speech API';

  root.innerHTML = `
    <span class="aero-badge aero-badge--soft">Микрофон (STT): ${sttStatusLabel(native)}</span>
    <span class="aero-badge aero-badge--soft">Озвучка (TTS): ${ttsStatusLabel(native)}</span>
    <span class="aero-badge aero-badge--soft">Бэкенд: ${backendLabel}</span>`;
}

/**
 * Проверяет доступность нативной озвучки и перерисовывает бейдж.
 * Возвращает true, если озвучка доступна (нативная или браузерная).
 */
export async function refreshTtsStatus() {
  if (detectVoiceBackend() !== 'capacitor') {
    nativeTtsState = 'unknown';
    renderVoiceStatus();
    return isSynthesisSupported();
  }

  let plugin = null;
  try {
    plugin = await getNativeTtsPlugin();
  } catch (error) {
    plugin = null;
  }

  // Мост Capacitor сам по себе означает, что нативная сторона подключена
  const bridged = getCapacitorPlugin('TextToSpeech');
  const available = Boolean(
    (plugin && typeof plugin.speak === 'function') || bridged,
  );

  nativeTtsState = available ? 'active' : 'missing';
  renderVoiceStatus();
  return available || isSynthesisSupported();
}

function bindGlobalEvents() {
  if (globalEventsBound) return;
  globalEventsBound = true;
  if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;

  document.addEventListener('aero:ai-mic', () => startListening());

  // Плагины Capacitor могут «доехать» позже старта — перепроверяем TTS на возврате
  document.addEventListener('visibilitychange', () => {
    if (document.hidden === false) void refreshTtsStatus();
  });

  document.addEventListener('keydown', (event) => {
    if (!listening) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      stopListening();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      finishListening();
    }
  });
}

function bindMicButton() {
  const button = query('#ai-mic-btn');
  if (!button || button === boundMicButton) return;
  boundMicButton = button;
  button.addEventListener('click', () => startListening());
  syncMicButton();
}

function syncMicButton() {
  if (!boundMicButton) return;
  boundMicButton.classList.toggle('is-listening', listening);
  boundMicButton.setAttribute('aria-pressed', String(listening));
  boundMicButton.setAttribute('aria-label', listening ? 'Слушаю… нажмите, чтобы остановить' : 'Голосовой ввод');
}

/* ===== Уведомления в статусе чата (#ai-status) ===== */

function notifyStatus(text, { error = false, hold = 7000 } = {}) {
  if (!text) return;
  if (typeof document === 'undefined' || typeof document.dispatchEvent !== 'function') return;
  document.dispatchEvent(new CustomEvent('aero:ai-status', { detail: { text, error, hold } }));
}

/* ===== DOM-хелперы: модуль работает и без DOM (смоук-тесты) ===== */

function query(selector) {
  if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return null;
  try {
    return document.querySelector(selector);
  } catch (error) {
    return null;
  }
}

function canUseDom() {
  return typeof document !== 'undefined'
    && typeof document.createElement === 'function'
    && Boolean(document.body)
    && typeof document.body.append === 'function';
}

function goToAiView() {
  if (typeof window === 'undefined' || !window.location) return;
  try {
    if (window.location.hash !== '#ai') window.location.hash = '#ai';
  } catch (error) {
    // в некоторых WebView запись hash запрещена — не критично
  }
}

function requestFrame(callback) {
  if (typeof window === 'undefined') return;
  const raf = window.requestAnimationFrame ?? ((handler) => window.setTimeout(handler, 0));
  raf(callback);
}

/* ===== Оверлей прослушивания ===== */

function ensureOverlay() {
  if (!canUseDom()) return null;
  if (overlayEl?.isConnected) return overlayEl;

  overlayEl = document.createElement('div');
  overlayEl.className = 'voice-overlay';
  overlayEl.hidden = true;
  overlayEl.setAttribute('role', 'dialog');
  overlayEl.setAttribute('aria-modal', 'true');
  overlayEl.setAttribute('aria-label', 'Голосовой ввод');
  overlayEl.innerHTML = `
    <div class="voice-overlay__backdrop" aria-hidden="true"></div>
    <div class="voice-overlay__card aero-panel">
      <div class="voice-overlay__mic" aria-hidden="true">
        <span class="voice-overlay__ring"></span>
        <span class="voice-overlay__ring"></span>
        ${MIC_ICON}
      </div>
      <p class="voice-overlay__state" data-role="state">Слушаю…</p>
      <p class="voice-overlay__transcript">
        <span class="voice-overlay__final" data-role="final"></span>
        <span class="voice-overlay__interim" data-role="interim"></span>
      </p>
      <p class="voice-overlay__hint">Например: «поставь будильник на семь утра по будням»</p>
      <div class="voice-overlay__actions">
        <button type="button" class="aero-btn aero-btn--ghost" data-voice-action="cancel">Отмена</button>
        <button type="button" class="aero-btn aero-btn--accent" data-voice-action="done">Готово</button>
      </div>
    </div>`;

  document.body.append(overlayEl);

  overlayEl.addEventListener('click', (event) => {
    const action = event.target.closest('[data-voice-action]');
    if (!action) return;
    if (action.dataset.voiceAction === 'cancel') stopListening();
    if (action.dataset.voiceAction === 'done') finishListening();
  });

  return overlayEl;
}

function openOverlay() {
  const element = ensureOverlay();
  if (!element) return;

  element.hidden = false;
  element.classList.add('is-active');
  document.body.classList.add('has-voice');
  updateOverlayText();

  requestFrame(() => {
    element.querySelector('[data-voice-action="done"]')?.focus({ preventScroll: true });
  });
}

function closeOverlay() {
  if (!overlayEl) return;
  overlayEl.hidden = true;
  overlayEl.classList.remove('is-active');
  if (typeof document !== 'undefined') document.body?.classList.remove('has-voice');
}

function updateOverlayText() {
  if (!overlayEl) return;

  const finalEl = overlayEl.querySelector('[data-role="final"]');
  const interimEl = overlayEl.querySelector('[data-role="interim"]');
  const stateEl = overlayEl.querySelector('[data-role="state"]');

  if (finalEl) finalEl.textContent = finalTranscript;
  if (interimEl) interimEl.textContent = interimTranscript ? ` ${interimTranscript}` : '';
  if (stateEl) {
    stateEl.textContent = (finalTranscript || interimTranscript).trim() ? 'Распознаю…' : 'Слушаю…';
  }
}

/* ===== Распознавание речи (STT) ===== */

export function isListening() {
  return listening;
}

/**
 * Запуск диктовки: оверлей + распознавание.
 * Источники вызова: кнопка #ai-mic-btn, умная кнопка дока, событие `aero:ai-mic`.
 *
 * На Android маршрут зависит от настройки aiNativePopup:
 *  - системное окно распознавания (по умолчанию) — Aero-оверлей не открывается;
 *  - фоновый Aero-оверлей — открывается сразу, сессию закрывает нативный слой.
 */
export function startListening() {
  if (listening) return true;

  const native = detectVoiceBackend() === 'capacitor';

  // Нативному плагину Web Speech API не нужен — проверяем его только для web
  if (!native && !isRecognitionSupported()) {
    notifyStatus(VOICE_ERRORS.unsupported, { error: true, hold: 8000 });
    return false;
  }

  // Старт диктовки: самый ощутимый тактильный отклик (heavy)
  triggerHaptic('heavy');

  // Музыка сезона мягко уходит в паузу (fadeOut 200 мс), чтобы микрофон
  // не писал её из динамика; resumeAfterVoice() вернёт её после диктовки
  pauseForVoice();

  finalTranscript = '';
  interimTranscript = '';

  if (native) {
    listening = true;
    syncMicButton();
    startCapacitorListening();
    return true;
  }

  stopSpeaking();
  openOverlay();

  const handlers = {
    onInterim: handleInterim,
    onFinal: handleFinal,
    onError: handleRecognitionError,
    onEnd: handleRecognitionEnd,
  };

  const started = startWebListening(handlers);

  if (!started) {
    closeOverlay();
    // Микрофон не запустился — сразу возвращаем музыку на место
    resumeAfterVoice();
    return false;
  }

  listening = true;
  syncMicButton();
  updateOverlayText();
  return true;
}

/** «Отмена»: оверлей закрывается, текст никуда не отправляется. */
export function stopListening() {
  // «Отмена» тоже завершает диктовку: музыка возвращается
  resumeAfterVoice();

  const session = nativeSession;
  if (session?.active) {
    session.active = false;
    void session.cancel();
    listening = false;
    finalTranscript = '';
    interimTranscript = '';
    syncMicButton();
    closeOverlay();
    return true;
  }

  const wasActive = listening || Boolean(recognition);
  // Режим системного окна Android: сессия отменяется, её промис больше не нужен
  if (nativeDictationActive) dictationToken += 1;
  releaseRecognition();
  listening = false;
  finalTranscript = '';
  interimTranscript = '';
  syncMicButton();
  closeOverlay();
  return wasActive;
}

/** «Готово»: досрочно завершает запись и отправляет уже распознанный текст. */
export function finishListening() {
  // «Готово»: диктовка закончилась — возвращаем музыку сезона
  resumeAfterVoice();

  const session = nativeSession;
  if (session?.active) {
    // Нативное «Готово»: stop() + 450 мс, чтобы доехал последний partialResults
    session.active = false;
    void session.finish();
    return true;
  }

  // Системное окно Android закрывает сам пользователь — вмешиваться не нужно
  if (listening && detectVoiceBackend() === 'capacitor' && !recognition) return true;

  if (!listening && !recognition) return false;

  const text = `${finalTranscript} ${interimTranscript}`.replace(/\s+/g, ' ').trim();
  releaseRecognition();
  listening = false;
  finalTranscript = '';
  interimTranscript = '';
  syncMicButton();
  closeOverlay();

  if (!text) {
    notifyStatus(VOICE_ERRORS['no-speech'], { error: true });
    return false;
  }

  submitTranscript(text);
  return true;
}

/**
 * Изолированный браузерный слой STT — только Web Speech API.
 * Возвращает true, если распознавание удалось запустить.
 */
export function startWebListening({ onInterim, onFinal, onError, onEnd } = {}) {
  if (!isRecognitionSupported()) {
    onError?.('unsupported');
    return false;
  }

  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;

  try {
    const instance = new Recognition();
    instance.lang = RECOGNITION_LANG;
    instance.interimResults = true;
    instance.continuous = false;
    instance.maxAlternatives = 1;

    instance.onresult = (event) => {
      let interim = '';
      let final = '';
      const results = event?.results ?? [];
      const startIndex = Number.isFinite(event?.resultIndex) ? event.resultIndex : 0;

      for (let index = startIndex; index < results.length; index += 1) {
        const result = results[index];
        const transcript = result?.[0]?.transcript ?? '';
        if (result?.isFinal) final += ` ${transcript}`;
        else interim += ` ${transcript}`;
      }

      if (interim.trim()) onInterim?.(interim.trim());
      if (final.trim()) onFinal?.(final.trim());
    };

    instance.onerror = (event) => onError?.(event?.error ?? 'unknown');
    instance.onend = () => onEnd?.();

    recognition = instance;
    instance.start();
    return true;
  } catch (error) {
    console.warn('[voice] Не удалось запустить распознавание речи:', error);
    onError?.(error?.name === 'NotAllowedError' ? 'not-allowed' : 'unknown');
    return false;
  }
}

/* ===== Нативная диктовка Android (Capacitor) ===== */

/**
 * Настройка aiNativePopup (state.js): true — системное окно распознавания
 * Android (стабильно, ничего не обрывает), false — фоновый Aero-оверлей.
 */
function readNativePopupMode() {
  return getState().aiNativePopup !== false;
}

/** Запуск нативной диктовки. Возвращает true синхронно — дальше всё асинхронно. */
function startCapacitorListening() {
  const token = ++dictationToken;
  const knownPlugin = getCapacitorPlugin('SpeechRecognition');
  const routine = readNativePopupMode()
    ? runNativePopupDictation(knownPlugin, token)
    : runNativeOverlayDictation(knownPlugin, token);

  void routine.catch((error) => {
    console.warn('[voice] Нативная диктовка завершилась ошибкой:', error);
  });

  return true;
}

/**
 * Общие шаги перед стартом: доступность системного распознавателя и права
 * на микрофон. Возвращает true, если можно вызывать start(); об ошибках
 * сообщает handleRecognitionError().
 */
async function ensureNativeSpeechReady(plugin, isCurrent) {
  try {
    if (typeof plugin.available === 'function') {
      const status = await plugin.available();
      if (status && status.available === false) {
        if (isCurrent()) handleRecognitionError('native-unavailable');
        return false;
      }
    }
  } catch (error) {
    console.warn('[voice] Не удалось проверить доступность распознавания:', error);
  }
  if (!isCurrent()) return false;

  const granted = await ensureNativeSpeechPermission(plugin);
  if (!granted) {
    if (isCurrent()) handleRecognitionError('not-allowed');
    return false;
  }

  return isCurrent();
}

/**
 * Запуск распознавания с одним автоповтором при занятости движка
 * (busy / already / client / код 5 / код 8). Бросает ошибку, если плагин
 * так и не запустился.
 */
async function startNativeRecognition(plugin, options, { resubscribe } = {}) {
  try {
    return await plugin.start(options);
  } catch (error) {
    if (!isBusyRecognitionError(error)) throw error;

    try {
      await plugin.stop?.();
    } catch (stopError) {
      // движок уже остановлен
    }

    if (typeof resubscribe === 'function') await resubscribe();
    await wait(NATIVE_BUSY_RETRY_MS);

    return plugin.start(options);
  }
}

/** Сброс нативной сессии: слушатели, флаги, оверлей, класс кнопки. */
async function disposeNativeSession(token, plugin) {
  if (nativeSession?.token === token) {
    nativeSession.active = false;
    nativeSession = null;
  }

  // Сессию заменила новая — её состояние и слушатели не трогаем
  if (token !== dictationToken) return;

  nativeDictationActive = false;

  try {
    await plugin?.removeAllListeners?.();
  } catch (error) {
    // слушатели уже сняты
  }
  nativeSpeechListeners = [];

  listening = false;
  syncMicButton();
  closeOverlay();
}

/**
 * РЕЖИМ A — системное окно микрофона Android (aiNativePopup: true).
 *
 * popup: true + partialResults: false → промис start() резолвится только по
 * окончании речи и отдаёт финальный текст в result.matches[0]. Свой оверлей
 * не нужен: окно прослушивания рисует сама система.
 */
async function runNativePopupDictation(knownPlugin, token) {
  const plugin = knownPlugin ?? await getNativeSpeechPlugin();
  const isCurrent = () => token === dictationToken;
  if (!isCurrent()) return;

  if (!plugin?.start) {
    if (isCurrent()) handleRecognitionError('unsupported');
    return;
  }
  nativeSpeech = plugin;
  nativeDictationActive = true;

  try {
    // 1. Освобождаем аудиофокус: озвучка не должна глушить микрофон
    await stopSpeaking();
    await wait(NATIVE_POPUP_RELEASE_MS);
    if (!isCurrent()) return;

    // 2. Доступность распознавателя и разрешение на микрофон
    if (!await ensureNativeSpeechReady(plugin, isCurrent)) return;

    // 3. Системный диалог Android сам рисует окно микрофона —
    //    Aero-оверлей прослушивания не открываем
    const result = await plugin.start({
      language: RECOGNITION_LANG,
      maxResults: 1,
      prompt: NATIVE_POPUP_PROMPT,
      partialResults: false,
      popup: true,
    });
    if (!isCurrent()) return;

    // 4. Пустой ответ = пользователь закрыл окно или промолчал: тихо выходим
    const text = firstTranscript(result?.matches?.[0] ?? result);
    if (!text) return;

    submitTranscript(text);
  } catch (error) {
    if (!isCurrent()) return;
    // Закрытое системное окно — не ошибка, диагностику в чат не выводим
    if (isSilentNativeStop(error)) return;
    notifyStatus(`Ошибка микрофона: ${describeNativeError(error)}`, { error: true, hold: 9000 });
  } finally {
    await disposeNativeSession(token, plugin);
  }
}

/**
 * РЕЖИМ B — фоновый Aero-оверлей (aiNativePopup: false).
 *
 * КРИТИЧЕСКИ ВАЖНО: на Android SpeechRecognition.start({ partialResults: true,
 * popup: false }) резолвится СРАЗУ при старте записи с пустым результатом.
 * Поэтому сессию нельзя завершать по промису start() — ждём partialResults,
 * listeningState('stopped') + 900 мс на последние слова, кнопки «Готово» /
 * «Отмена» либо общий защитный таймаут 25 с.
 */
async function runNativeOverlayDictation(knownPlugin, token) {
  const plugin = knownPlugin ?? await getNativeSpeechPlugin();
  const isCurrent = () => token === dictationToken;
  if (!isCurrent()) return;

  if (!plugin?.start) {
    if (isCurrent()) handleRecognitionError('unsupported');
    return;
  }
  nativeSpeech = plugin;

  let lastTranscript = '';
  let stopped = false;
  let settled = false;
  let finishTimer = 0;
  let sessionTimer = 0;
  let resolveCompletion = null;

  /** Управляемый промис сессии: завершается finish(text) или cancel(). */
  const completionPromise = new Promise((resolve) => {
    resolveCompletion = resolve;
  });

  const clearFinishTimer = () => {
    if (finishTimer) {
      window.clearTimeout(finishTimer);
      finishTimer = 0;
    }
  };

  const clearSessionTimer = () => {
    if (sessionTimer) {
      window.clearTimeout(sessionTimer);
      sessionTimer = 0;
    }
  };

  const settle = (text, { cancelled = false } = {}) => {
    if (settled) return;
    settled = true;
    clearFinishTimer();
    clearSessionTimer();
    resolveCompletion({
      text: String(text ?? '').replace(/\s+/g, ' ').trim(),
      cancelled,
    });
  };

  const finish = (text) => settle(text ?? lastTranscript);
  const cancel = () => settle('', { cancelled: true });

  const stopPluginQuietly = async () => {
    try {
      await plugin.stop?.();
    } catch (error) {
      // движок уже остановлен
    }
  };

  /** «Готово»: stop() + 450 мс, чтобы доехал последний partialResults. */
  const finishManually = async () => {
    if (settled) return;
    await stopPluginQuietly();
    await wait(NATIVE_DONE_WAIT_MS);
    finish(lastTranscript);
  };

  /** «Отмена»: останавливаем движок и завершаем сессию без отправки в ИИ. */
  const cancelManually = async () => {
    if (settled) return;
    await stopPluginQuietly();
    cancel();
  };

  /** 900 мс на доезд последних слов в partialResults после 'stopped'. */
  const armStopTimer = () => {
    clearFinishTimer();
    finishTimer = window.setTimeout(() => finish(lastTranscript), NATIVE_STOP_FALLBACK_MS);
  };

  const onPartial = (data) => {
    if (settled) return;
    const text = firstTranscript(data);
    if (!text) return;

    lastTranscript = text;
    handleInterim(text); // живой текст в оверлее
    if (stopped) armStopTimer(); // слова ещё доезжают — перезапускаем ожидание
  };

  const onListeningState = (data) => {
    if (settled) return;

    const status = String(data?.status ?? '').toLowerCase();
    if (status === 'started') return; // старт записи игнорируем
    if (status !== 'stopped' && status !== 'stop') return;

    stopped = true;
    armStopTimer();
  };

  const subscribe = async () => {
    // Слушатели снимаются строго ДО подписки
    try {
      await plugin.removeAllListeners?.();
    } catch (error) {
      // слушателей ещё нет
    }

    nativeSpeechListeners = [];
    const partialHandle = await plugin.addListener?.('partialResults', onPartial);
    if (partialHandle) nativeSpeechListeners.push(partialHandle);
    const stateHandle = await plugin.addListener?.('listeningState', onListeningState);
    if (stateHandle) nativeSpeechListeners.push(stateHandle);
  };

  nativeSession = {
    token,
    active: true,
    finish: finishManually,
    cancel: cancelManually,
  };

  try {
    // 1. Освобождаем аудиофокус: останавливаем озвучку и ждём 150 мс
    await stopSpeaking();
    await wait(NATIVE_AUDIO_RELEASE_MS);
    if (!isCurrent()) return;

    // 2. Доступность распознавателя и разрешение на микрофон
    if (!await ensureNativeSpeechReady(plugin, isCurrent)) return;

    // 3. Движок мог остаться занятым после предыдущей сессии
    try {
      if (typeof plugin.isListening === 'function') {
        const state = await plugin.isListening();
        const alreadyListening = typeof state === 'object' && state !== null
          ? Boolean(state.listening ?? state.value)
          : Boolean(state);

        if (alreadyListening) {
          await stopPluginQuietly();
          await wait(NATIVE_RESTART_WAIT_MS);
        }
      }
    } catch (error) {
      console.warn('[voice] Не удалось проверить состояние микрофона:', error);
    }
    if (!isCurrent()) return;

    nativeDictationActive = true;

    // 4. Открываем Aero-оверлей и подписываемся на события плагина
    openOverlay();
    await subscribe();
    if (!isCurrent()) return;

    // Защитный общий таймаут: микрофон никогда не залипает
    sessionTimer = window.setTimeout(() => finish(lastTranscript), NATIVE_SESSION_TIMEOUT_MS);

    // 5. Старт. На Android промис резолвится сразу — это НЕ конец речи
    const startResult = await startNativeRecognition(plugin, {
      language: RECOGNITION_LANG,
      maxResults: 1,
      partialResults: true,
      popup: false,
    }, { resubscribe: subscribe });

    if (!isCurrent()) return;

    // 6. Некоторые версии плагина и моки отдают финал прямо из start()
    const immediate = firstTranscript(startResult?.matches?.[0] ?? startResult);
    if (immediate) finish(immediate);

    // 7. Пустой startResult — штатное поведение Android: сессию НЕ закрываем
    //    и оверлей НЕ прячем, ждём речь, кнопки или таймауты
    const outcome = await completionPromise;
    if (outcome.cancelled) return;

    const text = outcome.text || lastTranscript;
    if (!text) {
      notifyStatus(VOICE_ERRORS['no-speech'], { error: true });
      return;
    }

    finalTranscript = text;
    interimTranscript = '';
    updateOverlayText();
    submitTranscript(text);
  } catch (error) {
    if (!isCurrent()) return;
    // Пользователь остановил запись сам — это не сбой
    if (isSilentNativeStop(error)) return;
    notifyStatus(`Ошибка микрофона: ${describeNativeError(error)}`, { error: true, hold: 9000 });
  } finally {
    clearFinishTimer();
    clearSessionTimer();
    cancel(); // страховка: completionPromise всегда закрывается
    await disposeNativeSession(token, plugin);
    // Нативная сессия завершена (успех, отмена, таймаут или ошибка)
    resumeAfterVoice();
  }
}


async function ensureNativeSpeechPermission(plugin) {
  try {
    if (typeof plugin.checkPermissions === 'function') {
      const status = await plugin.checkPermissions();
      if (isSpeechPermissionGranted(status)) return true;
    }

    if (typeof plugin.requestPermissions === 'function') {
      const requested = await plugin.requestPermissions();
      if (requested === undefined) return true;
      return isSpeechPermissionGranted(requested);
    }

    return true;
  } catch (error) {
    console.warn('[voice] Не удалось получить разрешение микрофона:', error);
    return false;
  }
}

function isSpeechPermissionGranted(status) {
  if (!status) return false;
  return status.speechRecognition === 'granted'
    || status.permission === 'granted'
    || status.microphone === 'granted';
}

function mapNativeSpeechError(error) {
  const message = String(error?.message ?? error ?? '').toLowerCase();
  if (message.includes('permission') || message.includes('denied')) return 'not-allowed';
  if (message.includes('no match') || message.includes('no speech') || message.includes('no result')) return 'no-speech';
  if (message.includes('not available') || message.includes('unavailable')) return 'native-unavailable';
  return 'unknown';
}

/**
 * Пользователь закрыл окно распознавания, нажал «Отмена» или промолчал —
 * это не сбой: такие ответы плагина в чат как ошибку не выводим.
 */
function isSilentNativeStop(error) {
  const text = `${error?.code ?? ''} ${error?.message ?? (typeof error === 'string' ? error : '')}`.toLowerCase();
  return /cancel|abort|no ?match|no ?speech|no ?result|speech ?timeout|timeout|client/.test(text);
}

/**
 * Понятная причина сбоя микрофона ВМЕСТЕ с реальным текстом ошибки плагина —
 * чтобы диагностика на устройстве не пряталась в консоли WebView.
 */
function describeNativeError(error) {
  const raw = error?.message ?? (typeof error === 'string' ? error : '');
  const message = String(raw ?? '').trim();
  if (message) return message;

  const code = error?.code;
  if (code !== undefined && code !== null && String(code).trim()) return String(code);

  return VOICE_ERRORS[mapNativeSpeechError(error)] ?? VOICE_ERRORS.unknown;
}

/** Пауза без unref: промис всегда разрешается, состояние не залипает. */
function wait(ms) {
  return new Promise((resolve) => {
    window.setTimeout(resolve, Math.max(0, Number(ms) || 0));
  });
}

/** Ошибки занятости движка: busy / already / client / код 5 / код 8. */
function isBusyRecognitionError(error) {
  const text = `${error?.code ?? ''} ${error?.message ?? (typeof error === 'string' ? error : '')}`.toLowerCase();
  if (text.includes('busy') || text.includes('already') || text.includes('client')) return true;
  return /(^|\D)[58](\D|$)/.test(text);
}

/** Останавливает нативное распознавание и снимает все слушатели плагина. */
async function releaseNativeRecognition({ stopPlugin = true } = {}) {
  const plugin = nativeSpeech;
  const listeners = nativeSpeechListeners;
  nativeSpeechListeners = [];
  nativeDictationActive = false;

  if (stopPlugin && plugin?.stop) {
    try {
      await plugin.stop();
    } catch (error) {
      // распознавание уже остановлено системой
    }
  }

  if (typeof plugin?.removeAllListeners === 'function') {
    try {
      await plugin.removeAllListeners();
    } catch (error) {
      // слушателей не осталось
    }
    return;
  }

  listeners.forEach((listener) => {
    try {
      listener?.remove?.();
    } catch (error) {
      // слушатель уже снят
    }
  });
}

function firstTranscript(payload) {
  if (!payload) return '';
  if (typeof payload === 'string') return payload.trim();
  const value = payload.matches?.[0] ?? payload.match ?? payload.text ?? payload.transcript ?? '';
  return String(value ?? '').trim();
}

function handleInterim(text) {
  interimTranscript = text;
  finalTranscript = '';
  updateOverlayText();
}

function handleFinal(text) {
  finalTranscript = text;
  interimTranscript = '';
  updateOverlayText();

  releaseRecognition();
  listening = false;
  syncMicButton();
  closeOverlay();
  resumeAfterVoice();
  submitTranscript(text);
}

function handleRecognitionEnd() {
  if (!listening) return;

  listening = false;
  recognition = null;
  syncMicButton();
  closeOverlay();
  resumeAfterVoice();

  const text = `${finalTranscript} ${interimTranscript}`.replace(/\s+/g, ' ').trim();
  finalTranscript = '';
  interimTranscript = '';

  if (text) submitTranscript(text);
  else notifyStatus(VOICE_ERRORS['no-speech'], { error: true });
}

function handleRecognitionError(code) {
  releaseRecognition();
  listening = false;
  syncMicButton();
  closeOverlay();
  resumeAfterVoice();

  const message = VOICE_ERRORS[code] ?? VOICE_ERRORS.unknown;
  notifyStatus(message, { error: true, hold: 8000 });
}

function releaseRecognition() {
  const instance = recognition;
  recognition = null;

  if (instance) {
    try {
      instance.onresult = null;
      instance.onerror = null;
      instance.onend = null;
    } catch (error) {
      // экземпляр мог быть уже уничтожен браузером
    }

    try {
      instance.abort?.();
    } catch (error) {
      // abort() бросает, если распознавание не стартовало
    }
  }

  if (nativeDictationActive || nativeSpeechListeners.length) {
    nativeDictationActive = false;
    void releaseNativeRecognition({ stopPlugin: true });
  }
}

/**
 * Текст диктовки уходит в ассистента: переключаем вкладку #ai
 * и вызываем askAssistant(transcript, { fromVoice: true }).
 */
function submitTranscript(text) {
  const transcript = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!transcript) return;

  goToAiView();

  const handler = commandHandler ?? defaultCommandHandler;
  Promise.resolve()
    .then(() => handler(transcript, { fromVoice: true }))
    .catch((error) => {
      console.warn('[voice] Не удалось обработать голосовую команду:', error);
      notifyStatus('Не удалось обработать голосовую команду. Попробуйте ещё раз.', { error: true });
    });
}

/** По умолчанию — прямой вызов ассистента с флагом fromVoice (озвучка ответа). */
async function defaultCommandHandler(text) {
  return askAssistant(text, { fromVoice: true });
}

/* ===== Озвучка (TTS) ===== */

/** Русские голоса браузера (может быть пусто до события voiceschanged). */
export function getRussianVoices() {
  if (!isSynthesisSupported()) return [];
  return safeGetVoices().filter((voice) => /^ru/i.test(String(voice?.lang ?? '')));
}

/** Подписка на появление/обновление голосов. Возвращает функцию отписки. */
export function onVoicesChanged(handler) {
  if (typeof handler !== 'function' || !isSynthesisSupported()) return () => {};
  const synth = window.speechSynthesis;
  const listener = () => {
    voicesLoaded = true;
    handler(getRussianVoices());
  };

  if (typeof synth.addEventListener === 'function') {
    synth.addEventListener('voiceschanged', listener);
    return () => synth.removeEventListener?.('voiceschanged', listener);
  }

  synth.onvoiceschanged = listener;
  return () => {
    if (synth.onvoiceschanged === listener) synth.onvoiceschanged = null;
  };
}

function safeGetVoices() {
  if (!isSynthesisSupported()) return [];
  try {
    return Array.from(window.speechSynthesis.getVoices?.() ?? []);
  } catch (error) {
    return [];
  }
}

function ensureVoicesLoaded() {
  if (!isSynthesisSupported()) return;
  if (!voicesLoaded && safeGetVoices().length) voicesLoaded = true;
}

/**
 * Озвучка: маршрутизация на нативный плагин Capacitor или Web Speech API.
 * Возвращает true, если воспроизведение запущено.
 */
export function speak(text, options = {}) {
  if (detectVoiceBackend() === 'capacitor') return speakCapacitor(text, options);
  return speakWeb(text, options);
}

/** Изолированный браузерный слой TTS — только speechSynthesis. */
export function speakWeb(text, options = {}) {
  if (!isSynthesisSupported()) return false;

  const prepared = prepareSpeechText(text);
  if (!prepared) return false;

  const Utterance = window.SpeechSynthesisUtterance ?? window.SynthesisUtterance;
  if (typeof Utterance !== 'function') return false;

  const synth = window.speechSynthesis;
  stopSpeaking();

  const utterance = new Utterance(prepared);
  utterance.lang = RECOGNITION_LANG;
  utterance.rate = resolveSpeechRate(options.rate);
  utterance.pitch = 1;

  const voice = pickRussianVoice(options.voiceUri);
  if (voice) utterance.voice = voice;

  const finish = () => {
    speakingActive = false;
    hideSpeakingIndicator();
    if (typeof options.onEnd === 'function') options.onEnd();
  };

  utterance.onstart = () => {
    speakingActive = true;
    showSpeakingIndicator();
  };
  utterance.onend = finish;
  utterance.onerror = finish;

  try {
    synth.speak(utterance);
  } catch (error) {
    console.warn('[voice] Не удалось озвучить текст:', error);
    speakingActive = false;
    hideSpeakingIndicator();
    return false;
  }

  // Часть браузеров не присылает onstart — индикатор показываем сразу.
  speakingActive = true;
  showSpeakingIndicator();
  return true;
}

/** Нативная озвучка Capacitor (@capacitor-community/text-to-speech). */
function speakCapacitor(text, options = {}) {
  const prepared = prepareSpeechText(text);
  if (!prepared) return false;

  stopSpeaking();

  const token = ++speechToken;
  speakingActive = true;
  showSpeakingIndicator();
  void runNativeSpeak(prepared, options, token);
  return true;
}

async function runNativeSpeak(text, options = {}, token = speechToken) {
  const plugin = await getNativeTtsPlugin();

  if (!plugin?.speak) {
    // Нативный плагин недоступен — пробуем Web Speech API внутри WebView
    if (token === speechToken) {
      speakingActive = false;
      hideSpeakingIndicator();
      speakWeb(text, options);
    }
    return;
  }

  const rate = resolveSpeechRate(options.rate);

  try {
    await plugin.stop?.();
  } catch (error) {
    // нечего останавливать
  }

  try {
    await plugin.speak({
      text,
      lang: RECOGNITION_LANG,
      rate,
      pitch: 1.0,
      volume: 1.0,
      queueStrategy: 0,
    });
  } catch (error) {
    console.warn('[voice] Не удалось озвучить текст нативно:', error);
  } finally {
    if (token === speechToken) {
      speakingActive = false;
      hideSpeakingIndicator();
      if (typeof options.onEnd === 'function') options.onEnd();
    }
  }
}

async function stopNativeSpeech() {
  const plugin = nativeTts ?? getCapacitorPlugin('TextToSpeech');
  if (!plugin?.stop) return;

  try {
    await plugin.stop();
  } catch (error) {
    // речь уже остановлена
  }
}

/** Останавливает текущую фразу (web и нативную) и прячет индикатор «Говорю…». */
export function stopSpeaking() {
  speechToken += 1;
  speakingActive = false;
  hideSpeakingIndicator();

  if (nativeTts || detectVoiceBackend() === 'capacitor') {
    void stopNativeSpeech();
  }

  if (!isSynthesisSupported()) return false;

  try {
    window.speechSynthesis.cancel();
  } catch (error) {
    // некоторые WebView не поддерживают cancel
  }
  return true;
}

export function isSpeaking() {
  if (speakingActive) return true;
  if (!isSynthesisSupported()) return false;
  try {
    return Boolean(window.speechSynthesis.speaking);
  } catch (error) {
    return false;
  }
}

/* ===== Индикатор «Говорю…» ===== */

function ensureSpeakingIndicator() {
  if (!canUseDom()) return null;
  if (speakingEl?.isConnected) return speakingEl;

  speakingEl = document.createElement('div');
  speakingEl.className = 'voice-speaking';
  speakingEl.hidden = true;
  speakingEl.setAttribute('role', 'status');
  speakingEl.setAttribute('aria-live', 'polite');
  speakingEl.innerHTML = `
    <span class="voice-speaking__icon" aria-hidden="true">${SPEAKING_ICON}</span>
    <span class="voice-speaking__text">Говорю…</span>
    <button type="button" class="voice-speaking__stop" data-voice-action="stop" aria-label="Остановить озвучку">Стоп</button>`;

  document.body.append(speakingEl);
  speakingEl.querySelector('[data-voice-action="stop"]')?.addEventListener('click', () => stopSpeaking());
  return speakingEl;
}

function showSpeakingIndicator() {
  const element = ensureSpeakingIndicator();
  if (!element) return;
  element.hidden = false;
  element.classList.add('is-active');
}

function hideSpeakingIndicator() {
  if (!speakingEl) return;
  speakingEl.hidden = true;
  speakingEl.classList.remove('is-active');
}

/* ===== Подбор голоса и подготовка текста ===== */

function pickRussianVoice(voiceUri) {
  const voices = getRussianVoices();
  if (!voices.length) return null;

  const preferred = voiceUri ?? getState().aiVoiceUri;
  if (preferred) {
    const exact = voices.find((voice) => voice.voiceURI === preferred || voice.name === preferred);
    if (exact) return exact;
  }

  return [...voices].sort((a, b) => scoreVoice(b) - scoreVoice(a))[0] ?? null;
}

/** Приоритет: ru-RU → Natural → Google → Microsoft → остальные русские голоса. */
function scoreVoice(voice) {
  const lang = String(voice?.lang ?? '').toLowerCase();
  const name = String(voice?.name ?? '').toLowerCase();
  let score = 0;

  if (lang === 'ru-ru') score += 40;
  else if (lang.startsWith('ru')) score += 25;

  if (name.includes('natural')) score += 30;
  if (name.includes('google')) score += 28;
  if (name.includes('microsoft')) score += 22;
  if (/yandex|алиса/.test(name)) score += 15;
  if (voice?.default) score += 5;
  if (voice?.localService === false) score += 2;

  return score;
}

function resolveSpeechRate(explicit) {
  const requested = Number(explicit);
  const stored = Number(getState().aiSpeechRate);

  const value = Number.isFinite(requested) && requested > 0
    ? requested
    : (Number.isFinite(stored) && stored > 0 ? stored : DEFAULT_SPEECH_RATE);

  return Math.min(MAX_SPEECH_RATE, Math.max(MIN_SPEECH_RATE, value));
}

/** Убираем эмодзи и служебные символы, которые синтезатор читает некрасиво. */
function prepareSpeechText(text) {
  const EMOJI_RE = /[\u{1F000}-\u{1FAFF}\u{2190}-\u{21FF}\u{2300}-\u{23FF}\u{25A0}-\u{25FF}\u{2600}-\u{27BF}\u{2930}-\u{293F}\u{2B00}-\u{2BFF}\u{3030}-\u{303D}\u{3290}-\u{329F}\u{FE0F}\u{200D}\u{20E3}]/gu;

  return String(text ?? '')
    .replace(EMOJI_RE, ' ')
    .replace(/[*_`#>|~^{}[\]]/g, ' ')
    .replace(/[«»"]/g, '')
    .replace(/[·•]/g, ', ')
    .replace(/[—–]/g, ', ')
    .replace(/…/g, '.')
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,!?;:])/g, '$1')
    .trim();
}

/* ===== Брифинг дня (локально, без DeepSeek) ===== */

/**
 * Собирает естественный текст для озвучки дня: дата, погода из кэша weather.js,
 * количество и список дел, ближайший активный будильник.
 * Токены DeepSeek не тратятся — всё считается локально.
 */
export function buildDayBriefingText(date = getState().selectedDate) {
  const iso = ISO_DATE_RE.test(String(date ?? '')) ? String(date) : todayISO();
  const day = parseISODate(iso);
  const weekday = WEEKDAYS_FULL[(day.getDay() + 6) % 7];
  const isToday = iso === todayISO();
  const dateLabel = `${isToday ? 'Сегодня' : capitalize(weekday)}, ${day.getDate()} ${MONTHS_GENITIVE[day.getMonth()]}`;

  const parts = [`${dateLabel}.`];

  const weather = readWeatherCache();
  if (weather?.current) {
    const city = weather.city || getState().city.name || 'городе';
    parts.push(`Погода: ${city}, ${degreesText(weather.current.temp)}, ${describeWeather(weather.current.code).toLowerCase()}.`);
  }

  const events = getEventsByDate(iso);
  if (!events.length) {
    parts.push(isToday
      ? 'На сегодня дел не запланировано, день свободен.'
      : 'На этот день дел нет, расписание свободно.');
  } else {
    parts.push(`Запланировано ${events.length} ${pluralize(events.length, ['дело', 'дела', 'дел'])}.`);
    events.forEach((event) => {
      const type = event.type === 'reminder' ? 'напоминание' : 'встреча';
      const when = event.time ? `В ${event.time}` : 'Без времени';
      const status = event.completed ? ', уже выполнено' : '';
      parts.push(`${when} — ${type} «${event.title}»${status}.`);
    });
  }

  const alarm = pickNextAlarm(getState().alarms);
  if (alarm) {
    parts.push(`Ближайший будильник: ${alarm.time}, ${alarm.label}, ${alarmScheduleText(alarm)}.`);
  }

  return parts.join(' ');
}

/** Озвучивает брифинг дня — кнопка «Озвучить день» в панели выбранного дня. */
export function speakDayBriefing(date = getState().selectedDate) {
  return speak(buildDayBriefingText(date));
}

/* ===== Погода и будильники для брифинга ===== */

function readWeatherCache() {
  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(WEATHER_CACHE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.data?.current) return parsed.data;
      }
    } catch (error) {
      console.warn('[voice] Не удалось прочитать кэш погоды:', error);
    }
  }

  const live = getWeather();
  return live?.current ? live : null;
}

function pickNextAlarm(alarms = [], now = new Date()) {
  let best = null;

  alarms
    .filter((alarm) => alarm?.enabled)
    .forEach((alarm) => {
      const minutes = minutesUntilNext(alarm, now);
      if (minutes === null || minutes < 0) return;
      if (!best || minutes < best.minutes) best = { ...alarm, minutes };
    });

  return best;
}

function minutesUntilNext(alarm, now) {
  const [hours, minutes] = String(alarm?.time ?? '').split(':').map(Number);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null;

  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const todayNumber = ((now.getDay() + 6) % 7) + 1;

  if (Array.isArray(alarm.days) && alarm.days.length) {
    let best = Infinity;
    alarm.days.forEach((dayNumber) => {
      const deltaDays = (dayNumber - todayNumber + 7) % 7;
      let diff = deltaDays * 24 * 60 + hours * 60 + minutes - nowMinutes;
      if (diff < 0) diff += 7 * 24 * 60;
      best = Math.min(best, diff);
    });
    return Number.isFinite(best) ? best : null;
  }

  if (alarm.date) {
    const target = new Date(`${alarm.date}T${pad(hours)}:${pad(minutes)}:00`);
    if (Number.isNaN(target.getTime())) return null;
    return Math.round((target.getTime() - now.getTime()) / 60000);
  }

  const daily = hours * 60 + minutes - nowMinutes;
  return daily >= 0 ? daily : 1440 + daily;
}

function alarmScheduleText(alarm) {
  const days = Array.isArray(alarm?.days) ? alarm.days : [];

  if (days.length === 7) return 'каждый день';
  if (days.length === 5 && [1, 2, 3, 4, 5].every((dayNumber) => days.includes(dayNumber))) return 'по будням';
  if (days.length) return `по дням: ${days.map((dayNumber) => WEEKDAYS_SHORT[dayNumber - 1]).join(', ')}`;
  if (alarm?.date) return `разово, ${humanDate(alarm.date)}`;
  return 'каждый день';
}

/* ===== Вспомогательные функции ===== */

function pad(value) {
  return String(value).padStart(2, '0');
}

function capitalize(value) {
  const text = String(value ?? '');
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

function pluralize(count, forms) {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return forms[0];
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return forms[1];
  return forms[2];
}

function degreesText(value) {
  const number = Math.round(Number(value));
  if (!Number.isFinite(number)) return 'температура неизвестна';

  const abs = Math.abs(number);
  const word = pluralize(abs, ['градус', 'градуса', 'градусов']);
  return number < 0 ? `минус ${abs} ${word}` : `${abs} ${word}`;
}

function humanDate(iso) {
  const date = parseISODate(iso);
  return `${date.getDate()} ${MONTHS_GENITIVE[date.getMonth()]}`;
}







