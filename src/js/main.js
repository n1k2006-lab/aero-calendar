/**
 * main.js — точка входа Aero Calendar.
 * Подключает стили и связывает модули: сезоны, календарь, погоду,
 * будильники, ИИ-ассистента и голос. Логики рендера здесь минимум.
 */

import '../styles/aero.css';
import '../styles/seasons.css';
import '../styles/layout.css';

import {
  AI_PROVIDER_PRESETS,
  BG_STYLES,
  DAY_PHASE_OVERRIDES,
  DEFAULT_AI_BASE_URL,
  DEFAULT_AI_MODEL,
  GLASS_THEMES,
  WIDGET_STYLES,
  getEventsByDate,
  getState,
  normalizeSeasonMusicVolume,
  parseISODate,
  resetState,
  setAiSettings,
  setApiKey,
  setClockSettings,
  setNewsSettings,
  setVisualSettings,
  subscribe,
  todayISO,
} from './state.js';
import {
  DAY_PHASE_TITLES,
  SEASON_TITLES,
  applyBgStyle,
  getDayPhase,
  getEffectiveSeason,
  initSeasons,
} from './seasons.js';
import { initCalendar, getVisibleMonth } from './calendar.js';
import { initWeather, clearWeatherCache } from './weather.js';
import { initAlarms } from './alarms.js';
import { initAssistant, checkConnection } from './ai-assistant.js';
import { detectVoiceBackend, getRussianVoices, initVoice, onVoicesChanged, refreshTtsStatus, startListening } from './voice.js';
import { clearNewsCache, getFreshNews } from './news.js';
import { initNewsFeed } from './news-ui.js';
import { initWidgetBridge, syncWidgetSnapshot } from './widget-bridge.js';
import { initShiftTools } from './shifts.js';
import { triggerHaptic } from './haptics.js';
import { initGyroGlass, getGlassStatus } from './gyro-glass.js';
import {
  applyGlassTransparency,
  formatGlassTransparencyBadge,
  normalizeGlassTransparency,
} from './glass.js';
import {
  getSeasonMusicStatus,
  initSeasonMusic,
  setSeasonMusicVolumeLive,
  toggleSeasonMusic,
} from './season-music.js';

const WEEKDAYS_FULL = [
  'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота', 'воскресенье',
];

const MONTHS_GENITIVE = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
];

const VIEWS = ['calendar', 'alarms', 'news', 'ai', 'settings'];

/** Человеческие названия стилей виджета для строки статуса в настройках. */
const WIDGET_STYLE_TITLES = {
  glass: 'лёгкое стекло',
  solid: 'плотный Aero',
  floating: 'парящий',
};

/** Названия фонов приложения для строки статуса в настройках. */
const BG_STYLE_TITLES = {
  photo: 'пейзаж (Альпы)',
  gradient: 'градиент',
};

/* ===== Запуск ===== */

function init() {
  initNativeShell();
  // Стиль интерфейса читают aero.css и seasons.css: ставим атрибут до первой отрисовки
  applyGlassTheme(getState().glassTheme);
  // Прозрачность стекла: CSS-переменные пишутся до первой отрисовки,
  // чтобы карточки сразу были хрустальными, а не матовыми плитами
  applyGlassTransparency(getState().glassTransparency, getState().glassTheme);
  // «Живое стекло»: блики панелей реагируют на наклон устройства или указатель
  initGyroGlass();
  initHaptics();
  initSeasons();
  initWeather();
  initCalendar();
  // Режим «График»: кнопка над сеткой, панель-кисть Р/Д/Н/В и автозаполнение по циклу
  initShiftTools({ getVisibleMonth });
  initAlarms();
  initAssistant();
  initVoice();
  initClock();
  initHero();
  // Экран ленты новостей слушает aero:view-change, поэтому инициализируем до дока
  initNewsFeed();
  const setView = initDock();
  initSettingsForm();
  // Музыка сезонов: кнопка в шапке + подкарточка в «Внешний вид и ощущения»
  initSeasonMusicUI();

  // Виджет рабочего стола: микрофон и тело виджета открывают нужную вкладку
  initWidgetBridge({ onAction: (action) => handleWidgetAction(action, setView) });
}

/* ===== Тактильный отклик ===== */

/**
 * Делегированный отклик для всех тумблеров (.aero-switch): настройки ИИ,
 * системные «Часы», категории RSS и блок «Внешний вид и ощущения».
 * Собственные обработчики тумблеров при этом работают как раньше.
 */
function initHaptics() {
  document.addEventListener('click', (event) => {
    if (event.target.closest('.aero-switch')) triggerHaptic('medium');
  });
}

/* ===== Действия нативного виджета (клик по сфере микрофона / телу) ===== */

/**
 * action = 'voice'  → вкладка ИИ и системное окно микрофона через 180 мс;
 * action = 'calendar' → вкладка календаря.
 */
function handleWidgetAction(action, setView) {
  const navigate = (view) => {
    if (typeof setView === 'function') {
      setView(view);
      return;
    }
    window.location.hash = `#${view}`;
  };

  if (action === 'voice') {
    navigate('ai');
    window.setTimeout(() => {
      startListening();
    }, 180);
    return;
  }

  if (action === 'calendar') navigate('calendar');
}

/* ===== Нативная оболочка Android (Capacitor) ===== */

/**
 * Помечает <html> классом is-native, чтобы CSS добавил гарантированный
 * отступ сверху под системный статус-бар Android (см. src/styles/layout.css).
 * Сами значения безопасных зон приходят в env() и в --safe-area-inset-*
 * (их инжектит плагин SystemBars из @capacitor/android).
 */
function initNativeShell() {
  const capacitor = window.Capacitor;
  let native = false;
  try {
    native = Boolean(capacitor?.isNativePlatform?.());
  } catch (error) {
    native = false;
  }
  document.documentElement.classList.toggle('is-native', native);
}

/* ===== Стиль интерфейса (Воздушное Aero / Тёмное стекло) ===== */

/**
 * Пишет html[data-glass-theme] — единственный переключатель палитры стекла.
 * Атрибут меняется только при реальной смене стиля: лишние записи в dataset
 * заставляют Android WebView пересобирать слои с backdrop-filter.
 * Возвращает применённое значение.
 */
function applyGlassTheme(theme) {
  const next = GLASS_THEMES.includes(theme) ? theme : 'airy';
  const root = document.documentElement;
  if (root && root.dataset.glassTheme !== next) root.dataset.glassTheme = next;
  return next;
}

/* ===== Музыка сезонов (Вивальди) ===== */

/**
 * Кнопка в шапке и подкарточка «Музыка сезонов (Вивальди)» в Настройках.
 *
 * Кнопка: клик → toggleSeasonMusic() прямо в обработчике (чтобы WebView
 * разрешил play()) + мягкий тактильный отклик; во время игры на ней висит
 * класс .is-playing с голубым свечением.
 *
 * Ползунок: input меняет громкость деки на лету (без записи в localStorage),
 * change фиксирует значение в state.js и даёт отклик.
 */
function initSeasonMusicUI() {
  const button = document.querySelector('#topbar-music-btn');
  const toggle = document.querySelector('#visual-season-music');
  const statusEl = document.querySelector('#visual-season-music-status');
  const volumeInput = document.querySelector('#visual-season-music-volume');
  const volumeValue = document.querySelector('#visual-season-music-volume-value');

  /** Текст строки статуса: играет / пауза / ожидание касания / ошибка. */
  const describeStatus = ({ status, track } = getSeasonMusicStatus()) => {
    if (status === 'playing' && track) return `Играет: ${track.title}`;
    if (status === 'waiting') return 'Ожидание касания…';
    if (status === 'error') return 'Не удалось воспроизвести трек';
    return 'На паузе';
  };

  const paintVolume = (level) => {
    volumeInput?.style.setProperty('--range-pct', `${level}%`);
    if (volumeValue) volumeValue.textContent = `${level}%`;
  };

  /** Синхронизация кнопки, тумблера, строки статуса и ползунка. */
  const paint = (info = getSeasonMusicStatus()) => {
    const state = getState();
    const enabled = state.seasonMusicEnabled === true;
    const playing = info?.status === 'playing';

    button?.classList.toggle('is-playing', playing);
    button?.setAttribute('aria-pressed', String(enabled));
    button?.setAttribute('aria-label', enabled ? 'Выключить музыку сезона' : 'Включить музыку сезона');
    if (button) button.title = enabled ? 'Выключить музыку сезона' : 'Включить музыку сезона';

    toggle?.setAttribute('aria-checked', String(enabled));

    if (statusEl) {
      statusEl.textContent = enabled ? describeStatus(info) : 'Выключено';
      statusEl.classList.toggle('is-playing', playing);
    }

    const level = normalizeSeasonMusicVolume(state.seasonMusicVolume);
    if (volumeInput && document.activeElement !== volumeInput) {
      volumeInput.value = String(level);
    }
    paintVolume(level);
  };

  // Кнопка в шапке: включение/выключение прямо в обработчике клика
  button?.addEventListener('click', () => {
    triggerHaptic('light');
    toggleSeasonMusic();
    paint();
  });

  // Тумблер в Настройках делает то же самое и сразу обновляет строку статуса
  toggle?.addEventListener('click', () => {
    toggleSeasonMusic();
    paint();
  });

  // input — палец ещё тянет: меняем только громкость активной деки и бейдж
  volumeInput?.addEventListener('input', () => {
    const level = setSeasonMusicVolumeLive(volumeInput.value);
    paintVolume(level);
  });

  // change — палец отпущен: фиксируем громкость в state.js и даём отклик
  volumeInput?.addEventListener('change', () => {
    const level = normalizeSeasonMusicVolume(volumeInput.value);
    setVisualSettings({ seasonMusicVolume: level });
    setSeasonMusicVolumeLive(level);
    triggerHaptic('light');
    paint();
  });

  // Смена сезона, автопауза в фоне и старт диктовки меняют статус плеера
  initSeasonMusic({ onStatusChange: paint });
  subscribe(() => paint());
  paint();
}

/* ===== Часы и дата в шапке ===== */

/**
 * Часы в капсуле рядом с «Aero Calendar» идут ровно по минуте: следующий тик
 * планируется на начало следующей минуты (60000 − Date.now() % 60000 + 50 мс),
 * а не «раз в 15 секунд». Так время не отстаёт на минуту после пробуждения
 * телефона, а DOM трогаем только когда текст HH:MM реально изменился.
 */
function initClock() {
  const clockEl = document.querySelector('#header-clock');
  const dateEl = document.querySelector('#header-date');
  let timerId = 0;
  let lastClockText = '';
  let lastDateText = '';
  // Смена календарного дня: виджет должен перерисовать полоску недели и «сегодня»
  let lastDayIso = todayISO();

  const tick = () => {
    const now = new Date();

    const currentDayIso = todayISO();
    if (currentDayIso !== lastDayIso) {
      lastDayIso = currentDayIso;
      void syncWidgetSnapshot({ force: true });
    }

    if (clockEl) {
      const text = now.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
      if (text !== lastClockText) {
        lastClockText = text;
        clockEl.textContent = text;
      }
    }

    if (dateEl) {
      const weekday = WEEKDAYS_FULL[(now.getDay() + 6) % 7];
      const text = `${weekday}, ${now.getDate()} ${MONTHS_GENITIVE[now.getMonth()]}`;
      if (text !== lastDateText) {
        lastDateText = text;
        dateEl.textContent = text;
      }
    }
  };

  const scheduleNextTick = () => {
    window.clearTimeout(timerId);
    tick();
    // 50 мс запаса: будильник таймера не гарантирует точность до миллисекунды
    timerId = window.setTimeout(scheduleNextTick, 60000 - (Date.now() % 60000) + 50);
  };

  scheduleNextTick();

  // Возврат из фона и фокус окна: время обновляется сразу, без ожидания тика
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) scheduleNextTick();
  });
  window.addEventListener('focus', scheduleNextTick);
}

/* ===== Карточка «Сегодня» ===== */

function initHero() {
  const dayEl = document.querySelector('#hero-day');
  const weekdayEl = document.querySelector('#hero-weekday');
  const monthEl = document.querySelector('#hero-month');
  const eventsEl = document.querySelector('#hero-events');
  const seasonEl = document.querySelector('#hero-season');

  if (!dayEl || !weekdayEl || !monthEl || !eventsEl) return;

  const render = () => {
    const today = todayISO();
    const date = parseISODate(today);
    const weekdayIndex = (date.getDay() + 6) % 7;
    const count = getEventsByDate(today).length;

    dayEl.textContent = String(date.getDate()).padStart(2, '0');
    weekdayEl.textContent = WEEKDAYS_FULL[weekdayIndex];
    monthEl.textContent = `${MONTHS_GENITIVE[date.getMonth()]} ${date.getFullYear()}`;
    eventsEl.textContent = count
      ? `${count} ${pluralize(count, ['событие', 'события', 'событий'])} сегодня`
      : 'На сегодня событий нет';
    if (seasonEl) seasonEl.textContent = SEASON_TITLES[getEffectiveSeason()] ?? 'Сезон';
  };

  render();
  subscribe(render);
  document.addEventListener('aero:season-change', render);
}

/* ===== Док-навигация ===== */

function initDock() {
  const dock = document.querySelector('#dock');
  if (!dock) return null;

  const panels = Array.from(document.querySelectorAll('[data-view-panel]'));
  const buttons = Array.from(dock.querySelectorAll('[data-view]'));
  let currentView = '';

  const setView = (view, { updateHash = true } = {}) => {
    const target = VIEWS.includes(view) ? view : 'calendar';
    const prevView = currentView;

    // Чистое переключение: только hidden / .is-active. Никаких opacity: 0,
    // scale(), принудительного reflow и таймеров — в Android WebView любая
    // анимация прозрачности на секции с backdrop-filter сбрасывает текстуры
    // размытия и даёт однократное моргание стеклянных карточек.
    panels.forEach((panel) => {
      const active = panel.dataset.viewPanel === target;
      panel.classList.toggle('is-active', active);
      // Активная панель всегда видима, остальные убираем из потока и из a11y-дерева
      panel.hidden = !active;
    });

    buttons.forEach((button) => {
      const active = button.dataset.view === target;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
      if (active) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });

    if (updateHash) {
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#${target}`);
    }

    // Повторный клик по активной вкладке и обычные обновления state.js
    // не должны ничего перерисовывать
    if (prevView === target) return;

    currentView = target;

    // CSS знает активную вкладку: у ленты новостей свой отступ под док
    document.body.dataset.view = target;

    // Модули вкладок (например, лента новостей) узнают о переключении экрана
    document.dispatchEvent(new CustomEvent('aero:view-change', { detail: { view: target } }));
  };

  dock.addEventListener('click', (event) => {
    const button = event.target.closest('[data-view]');
    if (!button) return;
    // Центральная Aero-сфера «Новости» — более ощутимый отклик, вкладки — лёгкий
    triggerHaptic(button.classList.contains('dock__orb') ? 'medium' : 'light');
    setView(button.dataset.view);
  });

  setupSmartMic(dock, setView, () => {
    const active = panels.find((panel) => panel.classList.contains('is-active'));
    return active?.dataset.viewPanel ?? 'calendar';
  });

  const initial = window.location.hash.replace('#', '');
  setView(VIEWS.includes(initial) ? initial : 'calendar', { updateHash: false });

  window.addEventListener('hashchange', () => {
    const view = window.location.hash.replace('#', '');
    if (VIEWS.includes(view)) setView(view, { updateHash: false });
  });

  // Возвращаем наружу: виджету нужен прямой доступ к переключению вкладок
  return setView;
}

/* ===== Умная кнопка «ИИ-Микрофон» в доке ===== */

const LONG_PRESS_MS = 500;

/**
 * Клик с другой вкладки — переход на #ai,
 * повторный клик на #ai или удержание 500 мс — мгновенная диктовка.
 */
function setupSmartMic(dock, setView, getActiveView) {
  const button = dock.querySelector('.dock__btn--mic') ?? dock.querySelector('[data-view="ai"]');
  if (!button) return;

  let longPressTimer = 0;
  let longPressFired = false;

  const clearTimer = () => window.clearTimeout(longPressTimer);
  const startDictation = () => {
    // Старт диктовки — самый ощутимый тактильный отклик
    triggerHaptic('heavy');
    setView('ai');
    // Голосовой модуль подписан на это событие и запускает STT
    document.dispatchEvent(new CustomEvent('aero:ai-mic', { detail: { source: 'dock' } }));
  };

  button.addEventListener('pointerdown', () => {
    longPressFired = false;
    clearTimer();
    longPressTimer = window.setTimeout(() => {
      longPressFired = true;
      startDictation();
    }, LONG_PRESS_MS);
  });

  ['pointerup', 'pointercancel', 'pointerleave'].forEach((type) => {
    button.addEventListener(type, clearTimer);
  });

  button.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    clearTimer();
  });

  button.addEventListener('click', (event) => {
    // Док-навигация не должна перехватывать клик по микрофону
    event.stopPropagation();
    clearTimer();

    if (longPressFired) {
      longPressFired = false;
      return;
    }

    if (getActiveView() === 'ai') startDictation();
    else setView('ai');
  });

  button.setAttribute('title', 'ИИ-микрофон: клик — чат, повторный клик или удержание — диктовка');
}

/* ===== Настройки ===== */

function initSettingsForm() {
  const form = document.querySelector('#settings-form');
  if (!form) return;

  const keyInput = form.querySelector('#deepseek-key');
  const keyToggle = form.querySelector('#deepseek-key-toggle');
  const baseUrlInput = form.querySelector('#ai-base-url');
  const modelInput = form.querySelector('#ai-model');
  const fallbackModelsInput = form.querySelector('#ai-fallback-models');
  const backupBaseUrlInput = form.querySelector('#ai-backup-base-url');
  const backupKeyInput = form.querySelector('#ai-backup-key');
  const backupKeyToggle = form.querySelector('#ai-backup-key-toggle');
  const backupModelInput = form.querySelector('#ai-backup-model');
  const backupDetails = form.querySelector('#ai-backup');
  const presetButtons = Array.from(form.querySelectorAll('[data-ai-preset]'));
  const autoSpeakSwitch = form.querySelector('#ai-auto-speak');
  const rateSelect = form.querySelector('#ai-speech-rate');
  const voiceSelect = form.querySelector('#ai-voice');
  const nativePopupSwitch = form.querySelector('#ai-native-popup');
  const offlineParserSwitch = form.querySelector('#ai-offline-parser');
  const testButton = form.querySelector('#ai-test-connection');
  const useSystemClockSwitch = form.querySelector('#use-system-clock');
  const skipUiSwitch = form.querySelector('#system-clock-skip-ui');
  // Внешний вид и ощущения (Часть 2): атмосфера, живое стекло, тактильный отклик
  const dayPhaseSwitch = form.querySelector('#visual-day-phase');
  const dayPhaseChips = Array.from(form.querySelectorAll('#day-phase-chips [data-day-phase]'));
  const dayPhaseStatus = document.querySelector('#day-phase-status');
  const liveGlassSwitch = form.querySelector('#visual-live-glass');
  const liveGlassStatus = document.querySelector('#visual-live-glass-status');
  const hapticsSwitch = form.querySelector('#visual-haptics');
  // Стиль прозрачности нативного виджета (Часть 3)
  const widgetStyleButtons = Array.from(form.querySelectorAll('[data-widget-style]'));
  // Стиль интерфейса: «Воздушное Aero» / «Тёмное стекло» (стеклянный сегмент-переключатель)
  const glassThemeButtons = Array.from(form.querySelectorAll('[data-glass-theme]'));
  // Фон приложения: «Пейзаж (Альпы)» / «Градиент» (фото-пейзажи или сезонные градиенты)
  const bgStyleButtons = Array.from(form.querySelectorAll('[data-bg-style]'));
  // Прозрачность стекла: живой ползунок, бейдж и три пресета-подписи
  const glassTransparencyInput = form.querySelector('#visual-glass-transparency');
  const glassTransparencyValue = form.querySelector('#visual-glass-transparency-value');
  const glassPresetButtons = Array.from(form.querySelectorAll('[data-glass-preset]'));
  const resetButton = document.querySelector('#reset-data');
  const statusEl = document.querySelector('#settings-status');
  const newsSwitches = {
    world: form.querySelector('#news-cat-world'),
    tech: form.querySelector('#news-cat-tech'),
    auto: form.querySelector('#news-cat-auto'),
    finance: form.querySelector('#news-cat-finance'),
  };
  const newsUrlInput = form.querySelector('#news-custom-url');
  const newsAddButton = form.querySelector('#news-custom-add');
  const newsList = form.querySelector('#news-custom-list');
  const newsRefreshButton = form.querySelector('#news-refresh');
  const newsStatusEl = form.querySelector('#news-status');
  let statusTimer = 0;
  let autoSpeak = false;
  let keyVisible = false;
  let newsStatusTimer = 0;
  // true, пока значения формы пишутся в state.js: sync() в этот момент не трогает инпуты
  let applying = false;

  const showStatus = (message, { error = false, hold = 3200 } = {}) => {
    if (!statusEl) return;
    statusEl.textContent = message;
    statusEl.classList.toggle('is-error', error);
    statusEl.classList.add('is-visible');
    window.clearTimeout(statusTimer);
    statusTimer = window.setTimeout(() => statusEl.classList.remove('is-visible'), hold);
  };

  // Статус блока RSS-новостей: короче и без класса is-visible у формы
  const showNewsStatus = (message, { error = false, hold = 4200 } = {}) => {
    if (!newsStatusEl) return;
    newsStatusEl.textContent = message;
    newsStatusEl.classList.toggle('is-error', error);
    window.clearTimeout(newsStatusTimer);
    newsStatusTimer = window.setTimeout(() => {
      newsStatusEl.textContent = '';
      newsStatusEl.classList.remove('is-error');
    }, hold);
  };

  // Тумблеры категорий новостей живут в state.js и сохраняются сразу
  const syncNewsSwitches = () => {
    const categories = getState().newsCategories ?? {};
    Object.entries(newsSwitches).forEach(([id, button]) => {
      if (!button) return;
      button.setAttribute('aria-checked', String(categories[id] !== false));
    });
  };

  // Список своих RSS-ссылок с кнопкой удаления
  const renderNewsUrls = () => {
    if (!newsList) return;

    const urls = Array.isArray(getState().customRssUrls) ? getState().customRssUrls : [];
    newsList.innerHTML = '';

    if (!urls.length) {
      const empty = document.createElement('li');
      empty.className = 'news-urls__empty';
      empty.textContent = 'Свои ленты не добавлены';
      newsList.append(empty);
      return;
    }

    urls.forEach((url) => {
      const item = document.createElement('li');
      item.className = 'news-url-item';

      const label = document.createElement('span');
      label.className = 'news-url-item__url';
      label.textContent = url;

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'aero-btn aero-btn--icon aero-btn--ghost news-url-item__remove';
      remove.dataset.newsUrl = url;
      remove.setAttribute('aria-label', `Удалить ${url}`);
      remove.title = 'Удалить ленту';
      remove.textContent = '✕';

      item.append(label, remove);
      newsList.append(item);
    });
  };

  const syncAutoSpeak = () => {
    if (!autoSpeakSwitch) return;
    autoSpeakSwitch.setAttribute('aria-checked', String(autoSpeak));
  };

  // Системные «Часы» Android: два тумблера живут в state.js и сохраняются сразу
  const syncClockSwitches = () => {
    const state = getState();
    useSystemClockSwitch?.setAttribute('aria-checked', String(state.useSystemClock !== false));
    skipUiSwitch?.setAttribute('aria-checked', String(state.systemClockSkipUi !== false));
  };

  // Режим микрофона Android: системное окно или фоновый Aero-оверлей
  const syncNativePopupSwitch = () => {
    if (!nativePopupSwitch) return;
    nativePopupSwitch.setAttribute('aria-checked', String(getState().aiNativePopup !== false));
  };

  // Офлайн-парсер быстрых команд: таймеры, будильники, события и погода без сети
  const syncOfflineParserSwitch = () => {
    if (!offlineParserSwitch) return;
    offlineParserSwitch.setAttribute('aria-checked', String(getState().aiOfflineParser !== false));
  };

  /**
   * Живая отрисовка ползунка «Прозрачность стекла»: бейдж («60% · Кристалл»),
   * заливка левой части трека (--range-pct) и подсветка ближайшего пресета.
   * Вызывается и на input (без сохранения), и после change (с сохранением).
   */
  const paintGlassTransparency = (value) => {
    const level = normalizeGlassTransparency(value);
    if (glassTransparencyValue) glassTransparencyValue.textContent = formatGlassTransparencyBadge(level);
    glassTransparencyInput?.style.setProperty('--range-pct', `${level}%`);
    glassPresetButtons.forEach((button) => {
      const active = normalizeGlassTransparency(button.dataset.glassPreset) === level;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    });
    return level;
  };

  // Атмосфера времени суток, живое стекло и тактильный отклик
  const syncVisualSwitches = () => {
    const state = getState();
    dayPhaseSwitch?.setAttribute('aria-checked', String(state.dayPhaseEnabled !== false));
    liveGlassSwitch?.setAttribute('aria-checked', String(state.liveGlassEnabled !== false));
    hapticsSwitch?.setAttribute('aria-checked', String(state.hapticsEnabled !== false));

    // Чипсы предпросмотра фазы: подсвечиваем сохранённый вариант
    const override = DAY_PHASE_OVERRIDES.includes(state.dayPhaseOverride) ? state.dayPhaseOverride : 'auto';
    dayPhaseChips.forEach((button) => {
      const active = button.dataset.dayPhase === override;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    });

    // Строка статуса: «Сейчас: Ночь», «Выключено» или пометка предпросмотра
    if (dayPhaseStatus) {
      if (state.dayPhaseEnabled === false) {
        dayPhaseStatus.textContent = DAY_PHASE_TITLES.off;
      } else {
        const label = DAY_PHASE_TITLES[getDayPhase()] ?? DAY_PHASE_TITLES.auto;
        dayPhaseStatus.textContent = override === 'auto'
          ? `Сейчас: ${label}`
          : `Сейчас: ${label} · предпросмотр`;
      }
    }

    // Живой статус датчика наклона под тумблером «Живое стекло»
    if (liveGlassStatus) {
      liveGlassStatus.textContent = glassSensorText(getGlassStatus(), state.liveGlassEnabled !== false);
    }

    // Чипсы стиля виджета: подсвечиваем сохранённый в state.js вариант
    const widgetStyle = WIDGET_STYLES.includes(state.widgetStyle) ? state.widgetStyle : 'glass';
    widgetStyleButtons.forEach((button) => {
      const active = button.dataset.widgetStyle === widgetStyle;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    });

    // Стиль интерфейса: html[data-glass-theme] + подсветка активного сегмента
    const glassTheme = applyGlassTheme(state.glassTheme);
    glassThemeButtons.forEach((button) => {
      const active = button.dataset.glassTheme === glassTheme;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    });

    // Фон приложения: html[data-bg-style] + подсветка сегмента «Пейзаж / Градиент»
    const bgStyle = applyBgStyle(state.bgStyle);
    bgStyleButtons.forEach((button) => {
      const active = button.dataset.bgStyle === bgStyle;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    });

    // Прозрачность стекла: переменные в :root + бейдж, ползунок и пресеты.
    // Пока палец тянет ползунок, его value не перезаписываем.
    const transparency = paintGlassTransparency(state.glassTransparency);
    applyGlassTransparency(transparency, glassTheme);
    if (glassTransparencyInput && document.activeElement !== glassTransparencyInput) {
      glassTransparencyInput.value = String(transparency);
    }
  };

  // Поля, которые пользователь уже правил, не перезаписываем из state.js:
  // иначе введённые Base URL и модель затираются старыми значениями.
  const canFill = (input) => Boolean(
    input
    && document.activeElement !== input
    && input.dataset.dirty !== 'true',
  );

  const markDirty = (input) => {
    if (input) input.dataset.dirty = 'true';
  };

  const clearDirty = () => {
    [keyInput, baseUrlInput, modelInput, fallbackModelsInput, backupBaseUrlInput, backupKeyInput, backupModelInput]
      .forEach((input) => {
        if (input) delete input.dataset.dirty;
      });
  };

  // Подсветка чипса-пресета, который сейчас сохранён в state.js
  const syncPresetChips = () => {
    const state = getState();
    presetButtons.forEach((button) => {
      const preset = AI_PROVIDER_PRESETS[button.dataset.aiPreset ?? ''];
      const active = Boolean(preset) && state.aiBaseUrl === preset.baseUrl;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    });
  };

  const sync = () => {
    if (applying) return;

    const state = getState();
    if (canFill(keyInput)) keyInput.value = state.deepseekApiKey ?? '';
    if (canFill(baseUrlInput)) baseUrlInput.value = state.aiBaseUrl ?? DEFAULT_AI_BASE_URL;
    if (canFill(modelInput)) modelInput.value = state.aiModel ?? DEFAULT_AI_MODEL;
    if (canFill(fallbackModelsInput)) {
      fallbackModelsInput.value = Array.isArray(state.aiFallbackModels) ? state.aiFallbackModels.join('\n') : '';
    }
    if (canFill(backupBaseUrlInput)) backupBaseUrlInput.value = state.aiBackupBaseUrl ?? '';
    if (canFill(backupKeyInput)) backupKeyInput.value = state.aiBackupApiKey ?? '';
    if (canFill(backupModelInput)) backupModelInput.value = state.aiBackupModel ?? '';
    if (backupDetails && state.aiBackupBaseUrl) backupDetails.open = true;
    if (rateSelect && document.activeElement !== rateSelect) {
      rateSelect.value = String(state.aiSpeechRate ?? 1);
    }
    autoSpeak = Boolean(state.aiAutoSpeak);
    syncAutoSpeak();
    syncClockSwitches();
    syncNativePopupSwitch();
    syncOfflineParserSwitch();
    syncVisualSwitches();
    syncPresetChips();
    syncNewsSwitches();
    renderNewsUrls();
  };

  /** Считывает ВСЕ поля формы в локальные переменные — источник истины при сохранении. */
  const readFormValues = () => ({
    apiKey: (keyInput?.value ?? '').trim(),
    baseUrl: (baseUrlInput?.value ?? '').trim(),
    model: (modelInput?.value ?? '').trim(),
    fallbackModels: fallbackModelsInput?.value ?? '',
    backupBaseUrl: (backupBaseUrlInput?.value ?? '').trim(),
    backupApiKey: (backupKeyInput?.value ?? '').trim(),
    backupModel: (backupModelInput?.value ?? '').trim(),
    autoSpeak,
    speechRate: Number(rateSelect?.value ?? 1),
    voiceUri: voiceSelect?.value ?? '',
  });

  /**
   * Атомарное сохранение: сначала значения формы фиксируются в locals,
   * и только потом уходят в state.js одним проходом. Пока идёт запись,
   * sync() не перерисовывает инпуты, поэтому Base URL и модель не сбрасываются.
   */
  const saveFormValues = () => {
    const values = readFormValues();

    applying = true;
    try {
      setApiKey(values.apiKey);
      setAiSettings({
        baseUrl: values.baseUrl,
        model: values.model,
        fallbackModels: values.fallbackModels,
        backupBaseUrl: values.backupBaseUrl,
        backupApiKey: values.backupApiKey,
        backupModel: values.backupModel,
        autoSpeak: values.autoSpeak,
        speechRate: values.speechRate,
        voiceUri: values.voiceUri,
      });
    } finally {
      applying = false;
    }

    clearDirty();
    sync();
    return values;
  };

  // Список русских голосов зависит от браузера и приходит асинхронно (voiceschanged)
  const syncVoiceOptions = () => {
    if (!voiceSelect || typeof document.createElement !== 'function') return;

    const voices = getRussianVoices();
    const native = detectVoiceBackend() === 'capacitor';
    voiceSelect.innerHTML = '';

    const autoOption = document.createElement('option');
    autoOption.value = '';
    autoOption.textContent = !voices.length && native
      ? 'Авто — системный голос Android'
      : 'Авто — лучший русский голос';
    voiceSelect.append(autoOption);

    voices.forEach((voice) => {
      const option = document.createElement('option');
      option.value = voice.voiceURI || voice.name;
      option.textContent = `${voice.name}${voice.lang ? ` · ${voice.lang}` : ''}`;
      voiceSelect.append(option);
    });

    const stored = getState().aiVoiceUri || '';
    const exists = voices.some((voice) => (voice.voiceURI || voice.name) === stored);
    voiceSelect.value = exists ? stored : '';
    voiceSelect.disabled = voices.length === 0;
    voiceSelect.title = voices.length
      ? 'Выберите голос озвучки'
      : native
        ? 'На Android озвучка идёт через системный голос устройства'
        : 'Русские голоса ещё не загрузились';

    // Бейдж «Озвучка (TTS)» перепроверяет нативный плагин на Android
    void refreshTtsStatus();
  };

  // Показ/скрытие API-ключа
  keyToggle?.addEventListener('click', () => {
    keyVisible = !keyVisible;
    if (keyInput) keyInput.type = keyVisible ? 'text' : 'password';
    keyToggle.setAttribute('aria-pressed', String(keyVisible));
    keyToggle.setAttribute('aria-label', keyVisible ? 'Скрыть ключ' : 'Показать ключ');
    keyToggle.title = keyVisible ? 'Скрыть ключ' : 'Показать ключ';
    keyInput?.focus({ preventScroll: true });
  });

  // Отдельный глаз для ключа резервного шлюза
  let backupKeyVisible = false;
  backupKeyToggle?.addEventListener('click', () => {
    backupKeyVisible = !backupKeyVisible;
    if (backupKeyInput) backupKeyInput.type = backupKeyVisible ? 'text' : 'password';
    backupKeyToggle.setAttribute('aria-pressed', String(backupKeyVisible));
    backupKeyToggle.setAttribute('aria-label', backupKeyVisible ? 'Скрыть ключ резервного шлюза' : 'Показать ключ резервного шлюза');
    backupKeyToggle.title = backupKeyVisible ? 'Скрыть ключ' : 'Показать ключ';
    backupKeyInput?.focus({ preventScroll: true });
  });

  // Правка текстовых полей делает их источником истины до сохранения:
  // subscribe()->sync() не затрёт введённые Base URL, модель и ключи.
  [keyInput, baseUrlInput, modelInput, fallbackModelsInput, backupBaseUrlInput, backupKeyInput, backupModelInput]
    .forEach((input) => {
      input?.addEventListener('input', () => markDirty(input));
    });

  // Чипсы-пресеты: подставляют Base URL, модель и список резервных моделей,
  // не трогая ключ и настройки резервного шлюза.
  presetButtons.forEach((button) => {
    button.addEventListener('click', () => {
      const preset = AI_PROVIDER_PRESETS[button.dataset.aiPreset ?? ''];
      if (!preset) return;

      if (baseUrlInput) {
        baseUrlInput.value = preset.baseUrl;
        markDirty(baseUrlInput);
      }
      if (modelInput) {
        modelInput.value = preset.model;
        markDirty(modelInput);
      }
      if (fallbackModelsInput) {
        fallbackModelsInput.value = preset.fallbackModels.join('\n');
        markDirty(fallbackModelsInput);
      }

      presetButtons.forEach((chip) => {
        const active = chip === button;
        chip.classList.toggle('is-active', active);
        chip.setAttribute('aria-pressed', String(active));
      });

      showStatus(`Пресет «${preset.label}» подставлен — нажмите «Сохранить»`, { hold: 6000 });
    });
  });

  // Тумблер автоозвучки сохраняется сразу — так понятнее обратная связь
  autoSpeakSwitch?.addEventListener('click', () => {
    autoSpeak = !autoSpeak;
    setAiSettings({ autoSpeak });
    syncAutoSpeak();
    showStatus(autoSpeak ? 'Ответы ассистента будут озвучиваться' : 'Автоозвучка выключена');
  });

  // Системные «Часы» Android
  useSystemClockSwitch?.addEventListener('click', () => {
    const next = getState().useSystemClock === false;
    setClockSettings({ useSystemClock: next });
    syncClockSwitches();
    showStatus(next
      ? 'Будильники и таймеры уходят в системные «Часы»'
      : 'Системные «Часы» отключены — всё работает внутри Aero Calendar');
  });

  skipUiSwitch?.addEventListener('click', () => {
    const next = getState().systemClockSkipUi === false;
    setClockSettings({ systemClockSkipUi: next });
    syncClockSwitches();
    showStatus(next
      ? 'Будильники ставятся тихо, без открытия «Часов»'
      : 'После добавления откроется экран «Часов» телефона');
  });

  // Режим микрофона Android: системный диалог стабильнее, Aero-оверлей — фоновый
  nativePopupSwitch?.addEventListener('click', () => {
    const next = getState().aiNativePopup === false;
    setAiSettings({ nativePopup: next });
    syncNativePopupSwitch();
    showStatus(next
      ? 'Микрофон откроет системное окно Android — слова не обрываются'
      : 'Микрофон работает в фоновом Aero-оверлее поверх календаря');
  });

  // Офлайн-парсер: быстрые команды работают даже без ключа и интернета
  offlineParserSwitch?.addEventListener('click', () => {
    const next = getState().aiOfflineParser === false;
    setAiSettings({ offlineParser: next });
    syncOfflineParserSwitch();
    showStatus(next
      ? 'Офлайн-парсер включён — таймеры и будильники срабатывают мгновенно'
      : 'Офлайн-парсер выключен — все команды уходят в ИИ');
  });

  // ===== Внешний вид и ощущения =====
  // Тумблеры сохраняются сразу: эффект виден мгновенно, без кнопки «Сохранить»

  dayPhaseSwitch?.addEventListener('click', () => {
    const next = getState().dayPhaseEnabled === false;
    setVisualSettings({ dayPhaseEnabled: next });
    syncVisualSwitches();
    showStatus(next
      ? 'Атмосфера времени суток включена — рассвет, закат и звёздная ночь'
      : 'Атмосфера времени суток выключена — остаётся только сезонный фон');
  });

  // Мини-чипсы предпросмотра фазы: выбранная фаза применяется мгновенно
  dayPhaseChips.forEach((button) => {
    button.addEventListener('click', () => {
      const next = button.dataset.dayPhase;
      if (!DAY_PHASE_OVERRIDES.includes(next)) return;
      if (getState().dayPhaseOverride === next && getState().dayPhaseEnabled !== false) return;

      triggerHaptic('light');
      // Выбор конкретной фазы сразу включает атмосферу, чтобы её было видно
      setVisualSettings({
        dayPhaseOverride: next,
        dayPhaseEnabled: next === 'auto' ? getState().dayPhaseEnabled !== false : true,
      });
      syncVisualSwitches();
      showStatus(next === 'auto'
        ? 'Фаза суток определяется по реальному времени'
        : `Предпросмотр: ${DAY_PHASE_TITLES[next] ?? next} — так экран будет выглядеть в эту фазу`);
    });
  });

  liveGlassSwitch?.addEventListener('click', () => {
    const next = getState().liveGlassEnabled === false;
    setVisualSettings({ liveGlassEnabled: next });
    syncVisualSwitches();
    showStatus(next
      ? 'Живое стекло включено — наклоните телефон'
      : 'Живое стекло выключено — блики статичны');
  });

  hapticsSwitch?.addEventListener('click', () => {
    const next = getState().hapticsEnabled === false;
    setVisualSettings({ hapticsEnabled: next });
    syncVisualSwitches();
    showStatus(next ? 'Тактильный отклик включён' : 'Тактильный отклик выключен');
  });

  // Стиль прозрачности виджета: state.js меняется сразу, мост перерисовывает
  // виджет на рабочем столе без дебаунса и дедупликации снимка.
  widgetStyleButtons.forEach((button) => {
    button.addEventListener('click', () => {
      const style = button.dataset.widgetStyle;
      if (!WIDGET_STYLES.includes(style)) return;
      if (getState().widgetStyle === style) return;

      triggerHaptic('light');
      setVisualSettings({ widgetStyle: style });
      syncVisualSwitches();
      showStatus(`Стиль виджета: ${WIDGET_STYLE_TITLES[style] ?? style}`);
    });
  });

  // Стиль интерфейса: state.js + html[data-glass-theme] меняются сразу, без «Сохранить»
  glassThemeButtons.forEach((button) => {
    button.addEventListener('click', () => {
      const theme = button.dataset.glassTheme;
      if (!GLASS_THEMES.includes(theme)) return;
      if (getState().glassTheme === theme) return;

      triggerHaptic('light');
      setVisualSettings({ glassTheme: theme });
      applyGlassTheme(theme);
      // Палитра стекла сменилась — переменные прозрачности пересчитываем сразу:
      // у «Тёмного стекла» свои тёмные альфы при том же положении ползунка
      applyGlassTransparency(getState().glassTransparency, theme);
      syncVisualSwitches();
      showStatus(theme === 'dark'
        ? 'Стиль интерфейса: Тёмное стекло'
        : 'Стиль интерфейса: Воздушное Aero');
    });
  });

  // Фон приложения: «Пейзаж (Альпы)» / «Градиент».
  // state.js сохраняет выбор, html[data-bg-style] меняется сразу — seasons.css
  // плавно (0.55s) гасит или проявляет слой .seasons-photos без перезагрузки.
  bgStyleButtons.forEach((button) => {
    button.addEventListener('click', () => {
      const style = button.dataset.bgStyle;
      if (!BG_STYLES.includes(style)) return;
      if (getState().bgStyle === style) return;

      triggerHaptic('light');
      setVisualSettings({ bgStyle: style });
      applyBgStyle(style);
      syncVisualSwitches();
      showStatus(`Фон приложения: ${BG_STYLE_TITLES[style] ?? style}`);
    });
  });

  // Ползунок «Прозрачность стекла».
  // input — палец ещё тянет: обновляем ТОЛЬКО переменные в :root, --range-pct и
  // бейдж. Ни localStorage, ни перерисовок — иначе WebView дёргался бы на кадр.
  glassTransparencyInput?.addEventListener('input', () => {
    const level = paintGlassTransparency(glassTransparencyInput.value);
    applyGlassTransparency(level, getState().glassTheme);
  });

  // change — палец отпущен: фиксируем значение в state.js и даём тактильный отклик
  glassTransparencyInput?.addEventListener('change', () => {
    const level = normalizeGlassTransparency(glassTransparencyInput.value);
    paintGlassTransparency(level);
    applyGlassTransparency(level, getState().glassTheme);
    setVisualSettings({ glassTransparency: level });
    triggerHaptic('light');
    showStatus(`Прозрачность стекла: ${formatGlassTransparencyBadge(level)}`);
  });

  // Пресеты под ползунком: подпись сразу прыгает на 20% / 60% / 95%
  glassPresetButtons.forEach((button) => {
    button.addEventListener('click', () => {
      const level = normalizeGlassTransparency(button.dataset.glassPreset);
      triggerHaptic('light');
      if (glassTransparencyInput) glassTransparencyInput.value = String(level);
      paintGlassTransparency(level);
      applyGlassTransparency(level, getState().glassTheme);
      setVisualSettings({ glassTransparency: level });
      showStatus(`Прозрачность стекла: ${formatGlassTransparencyBadge(level)}`);
    });
  });

  // ===== RSS-новости и утренний брифинг =====

  Object.entries(newsSwitches).forEach(([id, button]) => {
    button?.addEventListener('click', () => {
      const enabled = getState().newsCategories?.[id] !== false;
      setNewsSettings({ newsCategories: { [id]: !enabled } });
      syncNewsSwitches();
      showNewsStatus(enabled ? 'Категория выключена' : 'Категория включена');
    });
  });

  const addNewsUrl = () => {
    const raw = (newsUrlInput?.value ?? '').trim();
    if (!/^https?:\/\//i.test(raw)) {
      showNewsStatus('Введите полный http(s)-адрес RSS-ленты', { error: true });
      newsUrlInput?.focus();
      return;
    }

    const current = Array.isArray(getState().customRssUrls) ? getState().customRssUrls : [];
    setNewsSettings({ customRssUrls: [...current, raw] });
    if (newsUrlInput) newsUrlInput.value = '';
    renderNewsUrls();
    showNewsStatus('RSS-лента добавлена');
  };

  newsAddButton?.addEventListener('click', addNewsUrl);
  newsUrlInput?.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    addNewsUrl();
  });

  newsList?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-news-url]');
    if (!button) return;

    const url = button.dataset.newsUrl;
    const current = Array.isArray(getState().customRssUrls) ? getState().customRssUrls : [];
    setNewsSettings({ customRssUrls: current.filter((item) => item !== url) });
    renderNewsUrls();
    showNewsStatus('Лента удалена');
  });

  newsRefreshButton?.addEventListener('click', async () => {
    if (newsRefreshButton.disabled) return;

    // Кнопка обязана вернуться в исходное состояние при любом исходе
    const defaultLabel = 'Обновить новости сейчас';
    const label = (newsRefreshButton.textContent ?? '').trim() || defaultLabel;
    newsRefreshButton.disabled = true;
    newsRefreshButton.textContent = 'Обновляем…';
    showNewsStatus('Загружаем свежие заголовки…', { hold: 20000 });

    try {
      clearNewsCache();
      const result = await getFreshNews({ forceRefresh: true, maxItems: 14 });

      // Компактный отчёт для телефона: сразу видно, какая лента ответила, а какая нет
      showNewsStatus(describeNewsReport(result), {
        error: !result.items.length,
        hold: result.items.length ? 12000 : 9000,
      });
    } catch (error) {
      const reason = String(error?.message ?? '').trim();
      showNewsStatus(`Не удалось загрузить новости${reason ? `: ${reason}` : ': проверьте интернет'}`, {
        error: true,
        hold: 9000,
      });
    } finally {
      newsRefreshButton.disabled = false;
      newsRefreshButton.textContent = label;
    }
  });

  rateSelect?.addEventListener('change', () => {
    setAiSettings({ speechRate: Number(rateSelect.value) });
    showStatus(`Скорость озвучки: ${String(rateSelect.value).replace('.', ',')}×`);
  });

  voiceSelect?.addEventListener('change', () => {
    setAiSettings({ voiceUri: voiceSelect.value });
    const label = voiceSelect.selectedOptions?.[0]?.textContent ?? '';
    showStatus(label ? `Голос озвучки: ${label}` : 'Голос озвучки: авто');
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    saveFormValues();
    showStatus('Настройки сохранены локально');
  });

  testButton?.addEventListener('click', async () => {
    if (testButton.disabled) return;

    // Сначала фиксируем все поля формы (включая Base URL и модель),
    // потом проверяем именно сохранённые значения.
    const values = saveFormValues();

    if (!values.apiKey && !values.backupApiKey) {
      showStatus('Сначала укажите ключ DeepSeek API или ключ резервного шлюза', { error: true });
      keyInput?.focus();
      return;
    }

    const label = testButton.textContent;
    testButton.disabled = true;
    testButton.textContent = 'Проверяем…';
    showStatus('Проверяем подключение к ИИ…', { hold: 20000 });

    try {
      const result = await checkConnection();
      showStatus(result.message, { error: !result.ok, hold: 6000 });
    } finally {
      testButton.disabled = false;
      testButton.textContent = label;
    }
  });

  resetButton?.addEventListener('click', () => {
    const confirmed = window.confirm('Удалить все события, будильники и настройки? Действие необратимо.');
    if (!confirmed) return;
    resetState();
    clearWeatherCache();
    clearNewsCache();
    clearDirty();
    sync();
    syncVoiceOptions();
    showStatus('Данные сброшены к исходным');
  });

  // Фаза суток и статус датчика обновляют подписи сразу после смены
  document.addEventListener('aero:day-phase', () => syncVisualSwitches());
  document.addEventListener('aero:glass-status', () => syncVisualSwitches());

  subscribe(sync);
  sync();
  syncVoiceOptions();
  onVoicesChanged(syncVoiceOptions);
}

/* ===== Вспомогательные функции ===== */

/** Подпись датчика наклона под тумблером «Живое стекло». */
function glassSensorText(status, enabled) {
  if (!enabled) return 'Датчик наклона: выключен';
  if (status === 'active') return 'Датчик наклона: активен';
  return 'Датчик наклона: ожидание наклона…';
}

function pluralize(count, forms) {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return forms[0];
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return forms[1];
  return forms[2];
}

/**
 * Компактный отчёт об обновлении RSS для телефона:
 * «Загружено 12 заголовков (источники: Google News 5, Хабр 4). Недоступно: 2 (РБК: таймаут, Onliner: HTTP 403).»
 */
function describeNewsReport(result) {
  const sources = (Array.isArray(result?.sources) ? result.sources : [])
    .filter((entry) => entry && Number(entry.count) > 0);
  const loadedTotal = sources.reduce((sum, entry) => sum + Number(entry.count || 0), 0);
  const total = Array.isArray(result?.items) && result.items.length ? result.items.length : loadedTotal;

  const shownSources = sources.slice(0, 4).map((entry) => `${entry.source} ${entry.count}`);
  if (sources.length > shownSources.length) shownSources.push('…');

  const failed = (Array.isArray(result?.failedSources) ? result.failedSources : [])
    .map((entry) => {
      if (typeof entry === 'string') return { source: entry, reason: 'недоступно' };
      return {
        source: String(entry?.source || entry?.url || 'лента').trim() || 'лента',
        reason: String(entry?.reason || 'недоступно').trim() || 'недоступно',
      };
    });

  const head = `Загружено ${total} ${pluralize(total, ['заголовок', 'заголовка', 'заголовков'])}`;
  const list = shownSources.length ? ` (источники: ${shownSources.join(', ')})` : '';

  if (!failed.length) return `${head}${list}.`;

  const shownFailures = failed.slice(0, 4).map((entry) => `${entry.source}: ${entry.reason}`);
  const hidden = failed.length - shownFailures.length;
  const tail = hidden > 0 ? `, ещё ${hidden}` : '';

  return `${head}${list}. Недоступно: ${failed.length} (${shownFailures.join(', ')}${tail}).`;
}

init();
