/**
 * weather.js — живая погода через Open-Meteo (бесплатно, без API-ключа).
 * Живой виджет, кэш на 20 минут, поиск города и прогноз на 7 дней.
 */

import { getState, parseISODate, setCity, subscribe, todayISO } from './state.js';
import { setWeatherEffect } from './seasons.js';
import { openModal } from './modal.js';

export const WEATHER_PROVIDER = 'Open-Meteo';

const CACHE_KEY = 'aero_weather_cache_v1';
const CACHE_TTL = 20 * 60 * 1000;
const GEO_ENDPOINT = 'https://geocoding-api.open-meteo.com/v1/search';
const FORECAST_ENDPOINT = 'https://api.open-meteo.com/v1/forecast';

const QUICK_CITIES = [
  { name: 'Москва', lat: 55.7558, lon: 37.6173 },
  { name: 'Санкт-Петербург', lat: 59.9343, lon: 30.3351 },
  { name: 'Казань', lat: 55.7963, lon: 49.1088 },
  { name: 'Новосибирск', lat: 55.0084, lon: 82.9357 },
];

/* ===== Коды WMO ===== */

const WEATHER_CODES = {
  0: 'Ясно',
  1: 'Преимущественно ясно',
  2: 'Переменная облачность',
  3: 'Пасмурно',
  45: 'Туман',
  48: 'Изморозь',
  51: 'Слабая морось',
  53: 'Морось',
  55: 'Сильная морось',
  56: 'Ледяная морось',
  57: 'Сильная ледяная морось',
  61: 'Небольшой дождь',
  63: 'Дождь',
  65: 'Сильный дождь',
  66: 'Ледяной дождь',
  67: 'Сильный ледяной дождь',
  71: 'Небольшой снег',
  73: 'Снегопад',
  75: 'Сильный снегопад',
  77: 'Снежные зёрна',
  80: 'Небольшой ливень',
  81: 'Ливень',
  82: 'Сильный ливень',
  85: 'Снежный ливень',
  86: 'Сильный снежный ливень',
  95: 'Гроза',
  96: 'Гроза с градом',
  99: 'Сильная гроза с градом',
};

const ICON_PATHS = {
  sun: '<circle cx="12" cy="12" r="4.2" /><path d="M12 2.4v2M12 19.6v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2.4 12h2M19.6 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />',
  moon: '<path d="M20.2 14.5A8.2 8.2 0 1 1 9.5 3.8a6.6 6.6 0 0 0 10.7 10.7Z" />',
  partly: '<circle cx="8" cy="8" r="3" /><path d="M8 2.6v1.4M2.6 8h1.4M4.2 4.2l1 1M11.8 4.2l-1 1" /><path d="M17.5 19a4.5 4.5 0 0 0 .5-8.97A6 6 0 0 0 6.2 9.4 4.3 4.3 0 0 0 7 19h10.5Z" />',
  cloud: '<path d="M17.5 19a4.5 4.5 0 0 0 .5-8.97A6 6 0 0 0 6.2 9.4 4.3 4.3 0 0 0 7 19h10.5Z" />',
  fog: '<path d="M17 15.5a4 4 0 0 0 .4-8A5.4 5.4 0 0 0 6.9 6.6 3.9 3.9 0 0 0 7.6 15h9.4Z" /><path d="M4 19h16M6.5 22h11" />',
  drizzle: '<path d="M17.5 16a4.5 4.5 0 0 0 .5-8.97A6 6 0 0 0 6.2 6.4 4.3 4.3 0 0 0 7 16h10.5Z" /><path d="M9 19.5v1.4M13 18.5v1.4M17 19.5v1.4" />',
  rain: '<path d="M17.5 16a4.5 4.5 0 0 0 .5-8.97A6 6 0 0 0 6.2 6.4 4.3 4.3 0 0 0 7 16h10.5Z" /><path d="M8.5 18.5 7 22M12.5 18.5 11 22M16.5 18.5 15 22" />',
  snow: '<path d="M17.5 16a4.5 4.5 0 0 0 .5-8.97A6 6 0 0 0 6.2 6.4 4.3 4.3 0 0 0 7 16h10.5Z" /><path d="M8 19v3M6.7 20.5h2.6M11 22v.1M15 19v3M13.7 20.5h2.6M16.5 22v.1" />',
  storm: '<path d="M17.5 15a4.5 4.5 0 0 0 .5-8.97A6 6 0 0 0 6.2 5.4 4.3 4.3 0 0 0 7 15h10.5Z" /><path d="m12.5 17-2.2 4.2h2.6L11.7 25" />',
};

/* ===== Состояние модуля ===== */

let card = null;
let weather = null;
let status = 'empty'; // empty | loading | ready | error
let statusDetail = '';
let requestId = 0;
let weatherModalOpen = false;
let lastCityKey = '';

/* ===== Инициализация ===== */

export function initWeather() {
  card = document.querySelector('#weather-card');
  if (!card) return;

  card.addEventListener('click', openWeatherModal);
  card.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    openWeatherModal();
  });

  setupSettingsCitySearch();
  subscribe(handleStateChange);
  refreshFromState();

  window.setInterval(() => {
    const city = getState().city;
    if (hasCoords(city) && (!weather || Date.now() - weather.updatedAt > CACHE_TTL)) {
      loadWeather();
    }
  }, 5 * 60 * 1000);

  window.addEventListener('online', () => {
    if (hasCoords(getState().city)) loadWeather({ force: true });
  });
}

function refreshFromState() {
  const city = getState().city;
  lastCityKey = cityKey(city);

  const input = document.querySelector('#city-input');
  const cityStatus = document.querySelector('#city-search-status');
  if (input && document.activeElement !== input) input.value = hasCoords(city) ? city.name : '';
  if (cityStatus) {
    cityStatus.textContent = hasCoords(city)
      ? `Выбран город: ${city.name}`
      : 'Город не выбран — используйте поиск или GPS';
  }

  if (hasCoords(city)) {
    loadWeather();
  } else {
    requestId += 1;
    weather = null;
    status = 'empty';
    statusDetail = '';
    renderCard();
    renderModalLive();
    setWeatherEffect('clear');
  }
}

function handleStateChange() {
  const city = getState().city;
  const key = cityKey(city);
  if (key !== lastCityKey) {
    lastCityKey = key;
    refreshFromState();
    return;
  }
  renderCard();
}

/* ===== Загрузка и кэш ===== */

export async function loadWeather({ force = false } = {}) {
  const city = getState().city;
  if (!hasCoords(city)) return null;

  const token = ++requestId;
  const key = coordsKey(city.lat, city.lon);
  const cached = readCache();
  const hasCached = cached?.key === key && Boolean(cached.data);
  const fresh = hasCached && Date.now() - cached.updatedAt < CACHE_TTL;

  if (!force && fresh) {
    weather = { ...cached.data, city: city.name, cached: false };
    status = 'ready';
    statusDetail = '';
    renderCard();
    renderModalLive();
    applyEffect();
    notifyWeatherUpdated(weather);
    return weather;
  }

  if (hasCached) {
    weather = { ...cached.data, city: city.name, cached: true };
    status = 'ready';
    statusDetail = '';
    renderCard();
    renderModalLive();
    applyEffect();
  } else {
    weather = null;
    status = 'loading';
    statusDetail = '';
    renderCard();
    renderModalLive();
  }

  try {
    const payload = await fetchForecast(city);
    if (token !== requestId) return weather;

    weather = normalizeForecast(payload, city);
    status = 'ready';
    statusDetail = '';
    writeCache({ key, updatedAt: Date.now(), data: weather });
    renderCard();
    renderModalLive();
    applyEffect();
    notifyWeatherUpdated(weather);
    return weather;
  } catch (error) {
    if (token !== requestId) return weather;
    console.warn('[weather] Не удалось получить прогноз:', error);

    if (hasCached) {
      weather = { ...cached.data, city: city.name, cached: true };
      status = 'ready';
      statusDetail = 'Показаны сохранённые данные';
      notifyWeatherUpdated(weather);
    } else {
      weather = null;
      status = 'error';
      statusDetail = 'Проверьте интернет-соединение и попробуйте ещё раз';
    }
    renderCard();
    renderModalLive();
    return weather;
  }
}

async function fetchForecast(city) {
  const params = new URLSearchParams({
    latitude: String(city.lat),
    longitude: String(city.lon),
    current: 'temperature_2m,apparent_temperature,weather_code,wind_speed_10m,is_day',
    // sunrise/sunset нужны атмосфере времени суток (рассвет, закат, ночь)
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset',
    timezone: 'auto',
    forecast_days: '7',
    wind_speed_unit: 'ms',
  });

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 12000);

  try {
    const response = await fetch(`${FORECAST_ENDPOINT}?${params.toString()}`, { signal: controller.signal });
    if (!response.ok) throw new Error(`Open-Meteo HTTP ${response.status}`);
    return await response.json();
  } finally {
    window.clearTimeout(timeoutId);
  }
}

function normalizeForecast(payload, city) {
  const current = payload?.current ?? {};
  const daily = payload?.daily ?? {};
  const temperature = Number(current.temperature_2m);
  if (!Number.isFinite(temperature)) throw new Error('Некорректный ответ Open-Meteo');

  const dates = Array.isArray(daily.time) ? daily.time.slice(0, 7) : [];
  const isDay = Number(current.is_day) !== 0;

  return {
    city: city.name,
    lat: city.lat,
    lon: city.lon,
    updatedAt: Date.now(),
    // Атмосфера времени суток (Часть 2): ISO-строки рассвета и заката на сегодня
    sunrise: pickSunTime(daily.sunrise),
    sunset: pickSunTime(daily.sunset),
    isDay,
    current: {
      temp: Math.round(temperature),
      feels: Math.round(Number(current.apparent_temperature ?? temperature)),
      code: Number(current.weather_code) || 0,
      wind: Math.round(Number(current.wind_speed_10m) || 0),
      isDay,
    },
    daily: dates.map((date, index) => ({
      date,
      code: Number(daily.weather_code?.[index]) || 0,
      max: Math.round(Number(daily.temperature_2m_max?.[index])),
      min: Math.round(Number(daily.temperature_2m_min?.[index])),
    })).filter((day) => day.date && Number.isFinite(day.max) && Number.isFinite(day.min)),
  };
}

/** Первое валидное значение массива sunrise/sunset от Open-Meteo (ISO-строка). */
function pickSunTime(values) {
  if (!Array.isArray(values)) return '';
  const first = values.find((value) => typeof value === 'string' && value.trim());
  return first ? first.trim() : '';
}

function readCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !parsed.data) return null;
    return parsed;
  } catch (error) {
    console.warn('[weather] Не удалось прочитать кэш:', error);
    return null;
  }
}

/**
 * Сообщает остальным модулям (виджет рабочего стола, ассистент) о свежих данных.
 * Событие безопасно в Node: без window просто ничего не происходит.
 */
function notifyWeatherUpdated(data) {
  if (!data) return;
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  if (typeof CustomEvent !== 'function') return;

  try {
    window.dispatchEvent(new CustomEvent('aero:weather-updated', { detail: data }));
  } catch (error) {
    console.warn('[weather] Не удалось отправить событие погоды:', error);
  }
}

function writeCache(entry) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(entry));
  } catch (error) {
    console.warn('[weather] Не удалось сохранить кэш:', error);
  }
}

export function clearWeatherCache() {
  requestId += 1;
  try {
    localStorage.removeItem(CACHE_KEY);
  } catch (error) {
    console.warn('[weather] Не удалось очистить кэш:', error);
  }
  weather = null;
  status = 'empty';
  statusDetail = '';
  renderCard();
  renderModalLive();
  setWeatherEffect('clear');
}

export function getWeather() {
  return weather;
}

/* ===== Виджет в шапке ===== */

const CHEVRON_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg>';

/**
 * Короткое имя города для карточки погоды: «Гомель, Gomelskaya Oblast» → «Гомель».
 * Open-Meteo Geocoding возвращает название вместе с регионом — длинный хвост
 * не даёт заголовку карточки остаться в одной строке. Полное имя остаётся
 * в модалке погоды и в настройках.
 */
export function shortCityName(name) {
  const cleaned = String(name ?? '').trim();
  if (!cleaned) return '';
  const [city] = cleaned.split(',');
  const short = city.trim();
  return short || cleaned;
}

function renderCard() {
  if (!card) return;

  if (status === 'ready' && weather) {
    const current = weather.current;
    const condition = describeWeather(current.code);
    const updatedLabel = weather.cached
      ? `Кэш · ${formatTime(weather.updatedAt)}`
      : `Обновлено ${formatTime(weather.updatedAt)}`;

    card.innerHTML = `
      <div class="weather-card__icon" aria-hidden="true">${weatherIcon(current.code, current.isDay, 30)}</div>
      <div class="weather-card__body">
        <p class="weather-card__label">${escapeHtml(shortCityName(weather.city))}</p>
        <p class="weather-card__status">${formatTemp(current.temp)} · ${escapeHtml(condition)}</p>
        <p class="weather-card__hint">Ощущается ${formatTemp(current.feels)} · ветер ${current.wind} м/с · ${updatedLabel}</p>
      </div>
      <div class="weather-card__right">
        <span class="aero-badge aero-badge--soft">${current.isDay ? 'День' : 'Ночь'}</span>
        <span class="weather-card__chevron" aria-hidden="true">${CHEVRON_ICON}</span>
      </div>`;
    card.setAttribute('aria-label', `Погода: ${shortCityName(weather.city)}, ${formatTemp(current.temp)}, ${condition}. Открыть подробности`);
    return;
  }

  if (status === 'loading') {
    card.innerHTML = `
      <div class="weather-card__icon" aria-hidden="true">${weatherIcon(3, true, 30)}</div>
      <div class="weather-card__body">
        <p class="weather-card__label">Погода</p>
        <p class="weather-card__status">Загрузка погоды…</p>
        <p class="weather-card__hint">${WEATHER_PROVIDER} · ${escapeHtml(getState().city.name)}</p>
      </div>
      <div class="weather-card__right">
        <span class="aero-badge aero-badge--soft">— °C</span>
        <span class="weather-skeleton" aria-hidden="true"></span>
      </div>`;
    card.setAttribute('aria-label', 'Погода загружается');
    return;
  }

  if (status === 'error') {
    card.innerHTML = `
      <div class="weather-card__icon" aria-hidden="true">${weatherIcon(3, true, 30)}</div>
      <div class="weather-card__body">
        <p class="weather-card__label">Погода</p>
        <p class="weather-card__status">Нет данных</p>
        <p class="weather-card__hint">${escapeHtml(statusDetail || 'Проверьте соединение')}</p>
      </div>
      <div class="weather-card__right">
        <span class="aero-badge aero-badge--soft">Повторить</span>
        <span class="weather-card__chevron" aria-hidden="true">${CHEVRON_ICON}</span>
      </div>`;
    card.setAttribute('aria-label', 'Не удалось загрузить погоду. Открыть окно и повторить');
    return;
  }

  card.innerHTML = `
    <div class="weather-card__icon" aria-hidden="true">${weatherIcon(2, true, 30)}</div>
    <div class="weather-card__body">
      <p class="weather-card__label">Погода</p>
      <p class="weather-card__status">Город не выбран</p>
      <p class="weather-card__hint">Нажмите, чтобы найти город или определить GPS</p>
    </div>
    <div class="weather-card__right">
      <span class="aero-badge aero-badge--soft">Настроить</span>
      <span class="weather-card__chevron" aria-hidden="true">${CHEVRON_ICON}</span>
    </div>`;
  card.setAttribute('aria-label', 'Город не выбран. Открыть настройки погоды');
}

/* ===== Детали погоды в модалке ===== */

function renderModalLive() {
  const live = document.getElementById('weather-live');
  if (live) live.innerHTML = renderDetailHTML();
}

function renderDetailHTML() {
  if (status === 'ready' && weather) {
    const current = weather.current;
    const condition = describeWeather(current.code);
    const updatedLabel = weather.cached
      ? `Кэш · ${formatTime(weather.updatedAt)}`
      : `Обновлено ${formatTime(weather.updatedAt)}`;

    const days = weather.daily.map((day) => `
      <div class="forecast-day">
        <span class="forecast-day__name">${dayName(day.date)}</span>
        <span class="forecast-day__icon" aria-hidden="true">${weatherIcon(day.code, true, 26)}</span>
        <span class="forecast-day__max">${formatTemp(day.max)}</span>
        <span class="forecast-day__min">${formatTemp(day.min)}</span>
      </div>`).join('');

    return `
      <div class="weather-current">
        <div class="weather-current__main">
          <span class="weather-current__icon" aria-hidden="true">${weatherIcon(current.code, current.isDay, 62)}</span>
          <div class="weather-current__text">
            <span class="weather-current__temp">${formatTemp(current.temp)}</span>
            <span class="weather-current__cond">${escapeHtml(condition)}</span>
          </div>
        </div>
        <div class="weather-chips">
          <span class="aero-badge aero-badge--soft">Ощущается ${formatTemp(current.feels)}</span>
          <span class="aero-badge aero-badge--soft">Ветер ${current.wind} м/с</span>
          <span class="aero-badge aero-badge--soft">${updatedLabel}</span>
        </div>
      </div>
      <p class="forecast-title">Прогноз на 7 дней</p>
      <div class="forecast-grid">${days}</div>
      <p class="settings-note">${escapeHtml(weather.city)} · ${WEATHER_PROVIDER}${weather.cached ? ' · показаны сохранённые данные' : ''}</p>`;
  }

  if (status === 'loading') {
    return `<div class="empty-state">${weatherIcon(3, true, 40)}<p>Загружаем прогноз Open-Meteo…</p></div>`;
  }

  if (status === 'error') {
    return `
      <div class="empty-state">
        ${weatherIcon(3, true, 40)}
        <p>${escapeHtml(statusDetail || 'Не удалось загрузить погоду')}</p>
        <button type="button" class="aero-btn aero-btn--accent" data-weather-action="retry">Повторить</button>
      </div>`;
  }

  return `
    <div class="empty-state">
      ${weatherIcon(2, true, 40)}
      <p>Выберите город в поиске ниже или определите местоположение по GPS.</p>
    </div>`;
}

function applyEffect() {
  if (!weather) {
    setWeatherEffect('clear');
    return;
  }
  setWeatherEffect(effectFromCode(weather.current.code));
}

/* ===== Модалка погоды ===== */

const GPS_ICON = `
  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <circle cx="12" cy="12" r="3" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3" /><circle cx="12" cy="12" r="8" />
  </svg>`;

function openWeatherModal() {
  if (weatherModalOpen) return;
  weatherModalOpen = true;

  const city = getState().city;
  const cityValue = hasCoords(city) ? city.name : '';
  const quickCities = QUICK_CITIES.map((item) => `
    <button type="button" class="city-chip" data-weather-action="pin-city"
      data-name="${escapeHtml(item.name)}" data-lat="${item.lat}" data-lon="${item.lon}">
      ${escapeHtml(item.name)}
    </button>`).join('');

  const content = `
    <div class="weather-detail">
      <div id="weather-live"></div>
      <section class="weather-city-block" aria-label="Город для прогноза">
        <p class="field__label">Город для прогноза</p>
        <div class="city-search">
          <input class="aero-input" id="weather-city-input" type="text" autocomplete="off" spellcheck="false"
            placeholder="Найти город…" value="${escapeHtml(cityValue)}"
            aria-autocomplete="list" aria-controls="weather-city-suggestions" />
          <button type="button" class="aero-btn aero-btn--icon aero-btn--ghost city-search__geo" id="weather-city-geo"
            aria-label="Авто (GPS): определить местоположение" title="Авто (GPS)">${GPS_ICON}</button>
          <ul class="city-suggestions" id="weather-city-suggestions" role="listbox" aria-label="Подсказки городов"></ul>
        </div>
        <p class="settings-note" id="weather-city-status">${hasCoords(city) ? `Выбран город: ${escapeHtml(city.name)}` : 'Город не выбран — используйте поиск или GPS'}</p>
        <div class="city-quick">${quickCities}</div>
      </section>
    </div>`;

  const footer = `
    <button type="button" class="aero-btn aero-btn--ghost" data-weather-action="refresh">Обновить</button>
    <span class="modal-footer-spacer"></span>
    <button type="button" class="aero-btn aero-btn--accent" data-role="close-weather">Закрыть</button>`;

  openModal({
    kicker: 'Open-Meteo · прогноз',
    title: 'Погода',
    content,
    footer,
    size: 'wide',
    onMount(body, close) {
      const windowEl = body.closest('.aero-modal__window');
      const live = body.querySelector('#weather-live');
      if (live) live.innerHTML = renderDetailHTML();

      const input = body.querySelector('#weather-city-input');
      const list = body.querySelector('#weather-city-suggestions');
      const geo = body.querySelector('#weather-city-geo');
      const cityStatus = body.querySelector('#weather-city-status');

      setupCitySearch({
        input,
        list,
        geo,
        statusEl: cityStatus,
        onApply: (choice) => applyCityChoice(choice, input, cityStatus),
      });

      windowEl.addEventListener('click', (event) => {
        if (event.target.closest('[data-role="close-weather"]')) {
          close();
          return;
        }

        const action = event.target.closest('[data-weather-action]');
        if (!action) return;

        if (action.dataset.weatherAction === 'refresh' || action.dataset.weatherAction === 'retry') {
          loadWeather({ force: true });
        }

        if (action.dataset.weatherAction === 'pin-city') {
          const choice = {
            name: action.dataset.name,
            lat: Number(action.dataset.lat),
            lon: Number(action.dataset.lon),
          };
          applyCityChoice(choice, input, cityStatus);
        }
      });
    },
    onClose() {
      weatherModalOpen = false;
    },
  });
}

/* ===== Поиск города и GPS ===== */

function setupSettingsCitySearch() {
  const input = document.querySelector('#city-input');
  const list = document.querySelector('#city-suggestions');
  const geo = document.querySelector('#city-geo');
  const statusEl = document.querySelector('#city-search-status');
  if (!input || !list) return;

  setupCitySearch({
    input,
    list,
    geo,
    statusEl,
    onApply: (choice) => applyCityChoice(choice, input, statusEl),
  });
}

function applyCityChoice(choice, input, statusEl) {
  if (!Number.isFinite(choice.lat) || !Number.isFinite(choice.lon)) return;

  setCity({ name: choice.name, lat: choice.lat, lon: choice.lon });
  if (input) input.value = choice.name;
  if (statusEl) statusEl.textContent = `Город: ${choice.name}`;
}

function setupCitySearch({ input, list, geo, statusEl, onApply }) {
  if (!input || !list) return;

  let timer = 0;
  let controller = null;

  const setStatus = (text) => {
    if (statusEl) statusEl.textContent = text;
  };

  const closeList = () => {
    list.classList.remove('is-open');
    list.innerHTML = '';
  };

  const runSearch = async (query) => {
    controller?.abort();
    controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 9000);
    setStatus('Ищем город…');

    try {
      const params = new URLSearchParams({
        name: query,
        count: '5',
        language: 'ru',
        format: 'json',
      });
      const response = await fetch(`${GEO_ENDPOINT}?${params.toString()}`, { signal: controller.signal });
      if (!response.ok) throw new Error(`Geocoding HTTP ${response.status}`);
      const data = await response.json();
      const results = Array.isArray(data.results) ? data.results.slice(0, 5) : [];

      if (!results.length) {
        closeList();
        setStatus('Ничего не найдено');
        return;
      }

      list.innerHTML = results.map((result) => {
        const admin = result.admin1 && result.admin1 !== result.name ? result.admin1 : '';
        const shortName = [result.name, admin].filter(Boolean).join(', ');
        const details = [admin, result.country].filter(Boolean).join(', ');
        return `
          <li role="option">
            <button type="button" class="city-suggestion" data-lat="${result.latitude}" data-lon="${result.longitude}" data-name="${escapeHtml(shortName)}">
              <strong>${escapeHtml(result.name)}</strong>
              <span>${escapeHtml(details)}</span>
            </button>
          </li>`;
      }).join('');
      list.classList.add('is-open');
      setStatus('Выберите город из списка');
    } catch (error) {
      if (error.name !== 'AbortError') {
        closeList();
        setStatus('Не удалось найти город');
      }
    } finally {
      window.clearTimeout(timeoutId);
    }
  };

  input.addEventListener('input', () => {
    window.clearTimeout(timer);
    const query = input.value.trim();
    if (query.length < 2) {
      closeList();
      return;
    }
    timer = window.setTimeout(() => runSearch(query), 350);
  });

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      closeList();
      return;
    }
    if (event.key === 'Enter') {
      const first = list.querySelector('[data-lat]');
      if (first) {
        event.preventDefault();
        first.click();
      }
    }
  });

  input.addEventListener('blur', () => {
    window.setTimeout(closeList, 160);
  });

  list.addEventListener('click', (event) => {
    const option = event.target.closest('[data-lat]');
    if (!option) return;

    const choice = {
      name: option.dataset.name,
      lat: Number(option.dataset.lat),
      lon: Number(option.dataset.lon),
    };

    closeList();
    if (input) input.value = choice.name;
    if (typeof onApply === 'function') onApply(choice);
  });

  geo?.addEventListener('click', () => requestGeolocation({ input, statusEl, onApply }));
}

function requestGeolocation({ input, statusEl, onApply }) {
  const setStatus = (text) => {
    if (statusEl) statusEl.textContent = text;
  };

  if (!navigator.geolocation) {
    setStatus('Геолокация не поддерживается');
    return;
  }

  setStatus('Определяем местоположение…');

  navigator.geolocation.getCurrentPosition(
    (position) => {
      const choice = {
        name: 'Моё местоположение',
        lat: position.coords.latitude,
        lon: position.coords.longitude,
      };
      if (input) input.value = choice.name;
      if (typeof onApply === 'function') onApply(choice);
      setStatus('Местоположение определено');
    },
    (error) => {
      setStatus(error.code === error.PERMISSION_DENIED
        ? 'Доступ к геолокации запрещён'
        : 'Не удалось определить местоположение');
    },
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 300000 },
  );
}

/* ===== Вспомогательные функции ===== */

function hasCoords(city) {
  return Boolean(city) && Number.isFinite(city.lat) && Number.isFinite(city.lon);
}

function coordsKey(lat, lon) {
  return `${Number(lat).toFixed(3)},${Number(lon).toFixed(3)}`;
}

function cityKey(city) {
  return `${city?.name ?? ''}|${hasCoords(city) ? coordsKey(city.lat, city.lon) : 'none'}`;
}

function formatTime(timestamp) {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

function formatTemp(value) {
  const rounded = Math.round(Number(value));
  if (!Number.isFinite(rounded)) return '—';
  return rounded < 0 ? `−${Math.abs(rounded)}°` : `${rounded}°`;
}

export function describeWeather(code) {
  return WEATHER_CODES[code] ?? 'Переменная облачность';
}

function iconTypeFor(code, isDay) {
  if (code >= 95) return 'storm';
  if ([71, 73, 75, 77, 85, 86].includes(code)) return 'snow';
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return 'rain';
  if (code >= 51 && code <= 57) return 'drizzle';
  if (code === 45 || code === 48) return 'fog';
  if (code === 0 || code === 1) return isDay ? 'sun' : 'moon';
  if (code === 2) return 'partly';
  return 'cloud';
}

function effectFromCode(code) {
  if (code >= 95) return 'storm';
  if ([71, 73, 75, 77, 85, 86].includes(code)) return 'snow';
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return 'rain';
  if ([2, 3, 45, 48].includes(code)) return 'cloudy';
  return 'clear';
}

function weatherIcon(code, isDay = true, size = 26) {
  const type = iconTypeFor(code, isDay);
  const paths = ICON_PATHS[type] ?? ICON_PATHS.cloud;
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}

function dayName(iso) {
  if (iso === todayISO()) return 'Сегодня';
  const date = parseISODate(iso);
  return date.toLocaleDateString('ru-RU', { weekday: 'short' });
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[character]));
}

