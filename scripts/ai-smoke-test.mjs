/**
 * ai-smoke-test.mjs — автономная проверка ИИ-ассистента (Этап 3) без браузера.
 * Подменяет localStorage/DOM/fetch и проверяет: системный промпт, JSON-контракт,
 * применение действий в state.js и откат «Отменить изменения».
 *
 * Запуск: node scripts/ai-smoke-test.mjs
 */

/* ===== Заглушки браузерного окружения ===== */

const storage = new Map();

globalThis.localStorage = {
  getItem: (key) => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key),
  clear: () => storage.clear(),
};

globalThis.CustomEvent = class CustomEvent {
  constructor(type, options = {}) {
    this.type = type;
    this.detail = options.detail;
  }
};

globalThis.document = {
  hidden: false,
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent: () => true,
  querySelector: () => null,
};

globalThis.window = globalThis;

/* Озвучка (TTS): нужна, чтобы проверить speak() в текстовом режиме ИИ */
const spokenTexts = [];

globalThis.speechSynthesis = {
  speaking: false,
  getVoices: () => [{ name: 'Google русский', lang: 'ru-RU', voiceURI: 'google-ru', default: true, localService: false }],
  speak(utterance) {
    spokenTexts.push(utterance.text);
    this.speaking = true;
    utterance.onstart?.();
  },
  cancel() {
    this.speaking = false;
  },
};

globalThis.SpeechSynthesisUtterance = class SpeechSynthesisUtterance {
  constructor(text) {
    this.text = text;
    this.lang = '';
    this.rate = 1;
    this.pitch = 1;
    this.voice = null;
  }
};

let lastRequest = null;
let nextResponse = null;
let fetchCalls = 0;

globalThis.fetch = async (url, options = {}) => {
  fetchCalls += 1;
  lastRequest = { url, options };
  return typeof nextResponse === 'function' ? nextResponse(url, options) : nextResponse;
};

const okResponse = (content) => ({
  ok: true,
  status: 200,
  json: async () => ({ choices: [{ message: { content } }] }),
});

const failResponse = (status) => ({
  ok: false,
  status,
  json: async () => ({}),
});

/* ===== Импорт модулей после заглушек ===== */

const state = await import('../src/js/state.js');
const assistant = await import('../src/js/ai-assistant.js');

/**
 * Офлайн-парсер включён по умолчанию и перехватывает быстрые команды.
 * Тесты ИИ-слоя проверяют сетевой путь, поэтому просят forceAi: true.
 * Офлайн-слой проверяется отдельно в тесте 10 обычным askAssistant().
 */
const askAssistant = (text, options = {}) => assistant.askAssistant(text, { forceAi: true, ...options });

/* ===== Мини-фреймворк ===== */

let passed = 0;
let failed = 0;

function check(label, condition, extra = '') {
  if (condition) {
    passed += 1;
    console.log(`  + ${label}`);
  } else {
    failed += 1;
    console.error(`  - ${label}${extra ? ` — ${extra}` : ''}`);
  }
}

function isoOffset(days) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return state.formatISODate(date);
}

function systemPromptOf(request) {
  try {
    return JSON.parse(request.options.body).messages[0].content;
  } catch (error) {
    return '';
  }
}

const today = isoOffset(0);
const tomorrow = isoOffset(1);

/* ===== Тест 1: команда с будильником и напоминанием ===== */

console.log('\nТест 1 — «будильник на 06:45 по будням + напомни завтра в 14:00»');

state.resetState();
state.setApiKey('sk-test-key');
state.setAiSettings({ baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', autoSpeak: false });

const mainPayload = {
  reply: 'Ставлю будильник на 06:45 по будням и напоминание на завтра в 14:00.',
  actions: [
    { type: 'add_alarm', data: { time: '06:45', label: 'Подъём', days: [1, 2, 3, 4, 5], date: null, melody: 'chord' } },
    {
      type: 'add_event',
      data: { title: 'Проверить почту', date: tomorrow, time: '14:00', eventType: 'reminder', notes: 'после обеда' },
    },
  ],
};

nextResponse = okResponse('```json\n' + JSON.stringify(mainPayload) + '\n```');

const result = await askAssistant('Поставь будильник на 06:45 по будням и напомни завтра в 14:00 проверить почту');

check('ответ получен', result.ok === true, JSON.stringify(result));
check('URL содержит /chat/completions', String(lastRequest?.url).endsWith('/v1/chat/completions'), String(lastRequest?.url));
check('Authorization: Bearer', lastRequest?.options?.headers?.Authorization === 'Bearer sk-test-key');

const body = JSON.parse(lastRequest.options.body);
check('response_format = json_object', body.response_format?.type === 'json_object');
check('temperature = 0.3', body.temperature === 0.3);
check('model = deepseek-chat', body.model === 'deepseek-chat');

const systemPrompt = body.messages[0];
check('system-промпт первый', systemPrompt.role === 'system');
check('в промпте текущая дата', systemPrompt.content.includes(today), today);
check('в промпте день недели по-русски', /понедельник|вторник|среда|четверг|пятница|суббота|воскресенье/.test(systemPrompt.content));
check('в промпте правило про «завтра»', systemPrompt.content.includes('«завтра»'));
check('в промпте правило actions: []', systemPrompt.content.includes('actions: []'));
check('в промпте контракт add_event', systemPrompt.content.includes('add_event'));
check('в промпте контракт set_season', systemPrompt.content.includes('set_season'));
check('последнее сообщение — команда пользователя', body.messages.at(-1).content.includes('06:45'));

const alarmsAfter = state.getState().alarms;
check('будильник добавлен в state.js', alarmsAfter.length === 1, JSON.stringify(alarmsAfter));
check('время будильника 06:45', alarmsAfter[0]?.time === '06:45');
check('дни повторения Пн–Пт', JSON.stringify(alarmsAfter[0]?.days) === '[1,2,3,4,5]', JSON.stringify(alarmsAfter[0]?.days));
check('мелодия chord -> soft', alarmsAfter[0]?.melody === 'soft', alarmsAfter[0]?.melody);

const reminder = state.getState().events.find((event) => event.title === 'Проверить почту');
check('напоминание добавлено', Boolean(reminder), JSON.stringify(state.getState().events));
check('напоминание на завтра', reminder?.date === tomorrow, reminder?.date);
check('время 14:00', reminder?.time === '14:00');
check('тип reminder', reminder?.type === 'reminder', reminder?.type);
check('заметка сохранена', reminder?.notes === 'после обеда');

check('бейджи действий в ответе', result.badges.length === 2, JSON.stringify(result.badges));
check('бейдж будильника', result.badges.some((badge) => badge.includes('⏰ Будильник 06:45') && badge.includes('Пн–Пт')));
check('бейдж напоминания', result.badges.some((badge) => badge.includes('📌 Напоминание') && badge.includes(tomorrow)));

const storedChat = JSON.parse(storage.get('aero_ai_chat_v1') ?? '[]');
check('история чата в localStorage', storedChat.length === 2, JSON.stringify(storedChat.map((item) => item.role)));
check('в истории есть бейджи', Array.isArray(storedChat[1]?.badges) && storedChat[1].badges.length === 2);

/* ===== Тест 2: «Отменить изменения» ===== */

console.log('\nТест 2 — откат изменений (кнопка «Отменить изменения»)');

const undone = assistant.undoAssistantChanges(result.messageId);
check('откат вернул true', undone === true);
check('будильники удалены', state.getState().alarms.length === 0, JSON.stringify(state.getState().alarms));
check('напоминание удалено', !state.getState().events.some((event) => event.title === 'Проверить почту'));
check('демо-события этапа 1 на месте', state.getState().events.length >= 2, String(state.getState().events.length));
check('повторный откат недоступен', assistant.undoAssistantChanges(result.messageId) === false);
check('откат сохранён в localStorage', JSON.parse(storage.get('aero_calendar_v1')).alarms.length === 0);

/* ===== Тест 3: валидация опасных действий ===== */

console.log('\nТест 3 — валидация дат/времени и неизвестных id');

state.resetState();
state.setApiKey('sk-test-key');

nextResponse = okResponse(JSON.stringify({
  reply: 'Проверяю данные.',
  actions: [
    { type: 'add_event', data: { title: 'Кривая дата', date: '2026-13-45', time: '10:00', eventType: 'event' } },
    { type: 'add_event', data: { title: 'Кривое время', date: tomorrow, time: '25:99', eventType: 'event' } },
    { type: 'add_alarm', data: { time: '7:00', label: 'Кривой будильник' } },
    { type: 'delete_event', id: 'evt_does_not_exist' },
    { type: 'set_season', mode: 'monsoon' },
    { type: 'add_event', data: { title: 'Нормальная запись', date: tomorrow, time: '09:15', eventType: 'event' } },
  ],
}));

const invalid = await askAssistant('добавь запись');

check('невалидные id/сезон/формат отброшены (2 изменения)', invalid.changes === 2, JSON.stringify(invalid.badges));
check('кривая дата не создана', !state.getState().events.some((event) => event.title === 'Кривая дата'));
const brokenTime = state.getState().events.find((event) => event.title === 'Кривое время');
check('невалидное время не записано как есть', brokenTime?.time === '', JSON.stringify(brokenTime));
check('кривой будильник не создан', state.getState().alarms.length === 0);
check('неизвестный id не удалил запись', state.getState().events.length >= 2, String(state.getState().events.length));
check('сезон не изменён', state.getState().seasonMode === 'auto', state.getState().seasonMode);
const normal = state.getState().events.find((event) => event.title === 'Нормальная запись');
check('валидная запись добавлена', normal?.time === '09:15' && normal?.date === tomorrow, JSON.stringify(normal));

/* ===== Тест 4: вопрос без действий ===== */

console.log('\nТест 4 — вопрос про погоду не меняет данные');

state.resetState();
state.setApiKey('sk-test-key');
storage.set('aero_weather_cache_v1', JSON.stringify({
  key: '55.756,37.617',
  updatedAt: Date.now(),
  data: {
    city: 'Москва',
    current: { temp: -4, feels: -8, code: 73, wind: 3, isDay: true },
    daily: [
      { date: today, code: 73, max: -2, min: -7 },
      { date: tomorrow, code: 3, max: -1, min: -6 },
    ],
  },
}));

const eventsBefore = JSON.stringify(state.getState().events);
nextResponse = okResponse(JSON.stringify({ reply: 'Сегодня в Москве минус четыре, снегопад.', actions: [] }));

const question = await askAssistant('Мой день и погода');
const weatherPrompt = systemPromptOf(lastRequest);
check('вопрос не изменил события', JSON.stringify(state.getState().events) === eventsBefore);
check('нет бейджей и изменений', question.changes === 0 && question.badges.length === 0);
check('в промпте город из кэша погоды', weatherPrompt.includes('Москва'));
check('в промпте погодные условия', weatherPrompt.includes('снег'));
check('в промпте прогноз на 7 дней', weatherPrompt.includes('прогноз на 7 дней'));
check('в промпте есть события из state.js', weatherPrompt.includes('Планёрка команды'));
check('в промпте пустой список будильников', weatherPrompt.includes('БУДИЛЬНИКИ: список пуст'));

/* ===== Тест 5: ошибки сети и статусов ===== */

console.log('\nТест 5 — обработка ошибок');

state.resetState();
state.setApiKey('sk-test-key');

nextResponse = failResponse(401);
const unauthorized = await askAssistant('привет');
check('401 распознан', unauthorized.error === 'unauthorized', unauthorized.error);
check('401 сообщение по-русски', unauthorized.reply.includes('401') && unauthorized.reply.includes('ключ'));

nextResponse = failResponse(402);
const payment = await askAssistant('привет');
check('402 распознан', payment.error === 'payment', payment.error);
check('402 сообщение про баланс', payment.reply.toLowerCase().includes('баланс'));

nextResponse = failResponse(429);
const limited = await askAssistant('привет');
check('429 распознан', limited.error === 'rate-limit', limited.error);
check('429 сообщение про лимит', limited.reply.includes('Слишком много'));

nextResponse = () => { throw new TypeError('Failed to fetch'); };
const offline = await askAssistant('привет');
check('сеть: понятное сообщение', offline.error === 'network' && offline.reply.includes('интернет'));

nextResponse = okResponse('Извините, я не могу ответить в JSON.');
const broken = await askAssistant('привет');
check('не-JSON не падает (parse)', broken.error === 'parse', broken.error);
check('сырой текст показан как есть', broken.reply.includes('Извините'));
const rawChat = JSON.parse(storage.get('aero_ai_chat_v1'));
check('сырой пузырь помечен raw', rawChat[rawChat.length - 1].raw === true);

nextResponse = okResponse(JSON.stringify({ reply: 'Всё готово.', actions: [] }));
state.setApiKey('');
const noKey = await askAssistant('поставь будильник');
check('без ключа — no-key', noKey.error === 'no-key', noKey.error);

/* ===== Тест 6: лимит истории и контекст из 10 сообщений ===== */

console.log('\nТест 6 — лимит истории и контекст из 10 сообщений');

state.resetState();
state.setApiKey('sk-test-key');
storage.delete('aero_ai_chat_v1');
nextResponse = okResponse(JSON.stringify({ reply: 'Понял.', actions: [] }));

for (let index = 0; index < 23; index += 1) {
  await askAssistant(`сообщение ${index}`);
}

const trimmed = JSON.parse(storage.get('aero_ai_chat_v1'));
check('в localStorage не больше 40 сообщений', trimmed.length === 40, String(trimmed.length));

const historyRequest = JSON.parse(lastRequest.options.body);
check('в API уходит system + 10 + текущее', historyRequest.messages.length === 12, String(historyRequest.messages.length));
check('первое сообщение — system', historyRequest.messages[0].role === 'system');
check('история начинается с user', historyRequest.messages[1].role === 'user');
check('предпоследнее сообщение — assistant', historyRequest.messages[10].role === 'assistant');

/* ===== Тест 7: настройки ИИ не сбрасываются (Base URL и модель) ===== */

console.log('\nТест 7 — сохранение https://ai.starimg.ru/v1 и deepseek-v4.1-flash-1214');

const CUSTOM_BASE_URL = 'https://ai.starimg.ru/v1';
const CUSTOM_MODEL = 'deepseek-v4.1-flash-1214';

state.resetState();
state.setApiKey('sk-test-key');

check('дефолтный Base URL — шлюз ai.starimg.ru', state.getState().aiBaseUrl === CUSTOM_BASE_URL, state.getState().aiBaseUrl);
check('дефолтная модель — deepseek-v4.1-flash-1214', state.getState().aiModel === CUSTOM_MODEL, state.getState().aiModel);

// Значения приходят из формы как есть: с пробелами и завершающим слэшем
state.setAiSettings({ baseUrl: `  ${CUSTOM_BASE_URL}/  `, model: `  ${CUSTOM_MODEL}  ` });
check('Base URL сохранён без пробелов и завершающего /', state.getState().aiBaseUrl === CUSTOM_BASE_URL, state.getState().aiBaseUrl);
check('модель сохранена без пробелов', state.getState().aiModel === CUSTOM_MODEL, state.getState().aiModel);

const persisted = JSON.parse(storage.get('aero_calendar_v1'));
check('Base URL в localStorage', persisted.aiBaseUrl === CUSTOM_BASE_URL, persisted.aiBaseUrl);
check('модель в localStorage', persisted.aiModel === CUSTOM_MODEL, persisted.aiModel);

// Повторный normalizeState при загрузке из localStorage не откатывает значения
const reloaded = await import('../src/js/state.js?reload=custom-ai-settings');
check('после перезагрузки Base URL не сброшен', reloaded.getState().aiBaseUrl === CUSTOM_BASE_URL, reloaded.getState().aiBaseUrl);
check('после перезагрузки модель не сброшена', reloaded.getState().aiModel === CUSTOM_MODEL, reloaded.getState().aiModel);

check(
  'buildApiUrl: /chat/completions без /v1/v1',
  assistant.buildApiUrl(CUSTOM_BASE_URL, '/chat/completions') === `${CUSTOM_BASE_URL}/chat/completions`,
  assistant.buildApiUrl(CUSTOM_BASE_URL, '/chat/completions'),
);
check(
  'buildApiUrl: /models без /v1/v1 (со слэшем на конце)',
  assistant.buildApiUrl(`${CUSTOM_BASE_URL}/`, '/models') === `${CUSTOM_BASE_URL}/models`,
  assistant.buildApiUrl(`${CUSTOM_BASE_URL}/`, '/models'),
);

nextResponse = okResponse(JSON.stringify({ reply: 'Готово.', actions: [] }));
await askAssistant('привет');
check('запрос идёт на /v1/chat/completions', lastRequest?.url === `${CUSTOM_BASE_URL}/chat/completions`, lastRequest?.url);
const customBody = JSON.parse(lastRequest.options.body);
check('в запросе кастомная модель', customBody.model === CUSTOM_MODEL, customBody.model);

// checkConnection: обычный GET /models
nextResponse = (url, options = {}) => (options.method === 'GET'
  ? { ok: true, status: 200, json: async () => ({ data: [{ id: CUSTOM_MODEL }] }) }
  : failResponse(500));
const modelsCheck = await assistant.checkConnection();
check('checkConnection: GET /v1/models', lastRequest?.url === `${CUSTOM_BASE_URL}/models`, lastRequest?.url);
check('checkConnection: модели прочитаны', modelsCheck.ok === true && modelsCheck.message.includes(CUSTOM_MODEL), modelsCheck.message);

// checkConnection: прокси без GET /models (404) → лёгкий POST /chat/completions
nextResponse = (url, options = {}) => (options.method === 'GET'
  ? failResponse(404)
  : okResponse(JSON.stringify({ reply: 'pong' })));
const fallback404 = await assistant.checkConnection();
check('checkConnection: 404 /models → POST /chat/completions', lastRequest?.url === `${CUSTOM_BASE_URL}/chat/completions`, lastRequest?.url);
check('checkConnection: fallback успешен', fallback404.ok === true, fallback404.message);
const probe = JSON.parse(lastRequest.options.body);
check('тестовый POST: max_tokens = 5', probe.max_tokens === 5, String(probe.max_tokens));
check('тестовый POST: та же модель', probe.model === CUSTOM_MODEL, probe.model);

// 405 Method Not Allowed тоже уводит в fallback
nextResponse = (url, options = {}) => (options.method === 'GET'
  ? failResponse(405)
  : okResponse(JSON.stringify({ reply: 'pong' })));
const fallback405 = await assistant.checkConnection();
check('checkConnection: 405 /models → fallback', fallback405.ok === true, fallback405.message);

// Пользователь может сохранить любой другой шлюз и модель
state.setAiSettings({ baseUrl: 'https://example.com/openai/v1/', model: 'vendor/model-2.5_x' });
check('кастомный шлюз сохранён как есть', state.getState().aiBaseUrl === 'https://example.com/openai/v1', state.getState().aiBaseUrl);
check('модель со слэшем и подчёркиванием сохранена', state.getState().aiModel === 'vendor/model-2.5_x', state.getState().aiModel);

// Битые значения откатываются к дефолтам шлюза, а не к официальному DeepSeek
state.setAiSettings({ baseUrl: 'ftp://bad.host', model: 'модель с пробелом' });
check('невалидный URL → дефолт', state.getState().aiBaseUrl === CUSTOM_BASE_URL, state.getState().aiBaseUrl);
check('невалидная модель → дефолт', state.getState().aiModel === CUSTOM_MODEL, state.getState().aiModel);

/* ===== Тест 8: таймеры и системные «Часы» Android ===== */

console.log('\nТест 8 — set_timer и настройки системных «Часов»');

state.resetState();
state.setApiKey('sk-test-key');

nextResponse = okResponse(JSON.stringify({
  reply: 'Таймер на 15 минут запущен.',
  actions: [{ type: 'set_timer', data: { seconds: 900, label: 'Проверить духовку' } }],
}));

const timerResult = await askAssistant('поставь таймер на 15 минут — проверить духовку');

check('set_timer: ответ ok', timerResult.ok === true, JSON.stringify(timerResult));
check(
  'set_timer: секунды 900 сохранены',
  timerResult.actions.length === 1 && timerResult.actions[0].data.seconds === 900,
  JSON.stringify(timerResult.actions),
);
check(
  'set_timer: бейдж «⏱ Таймер 15 мин · Проверить духовку»',
  timerResult.badges.some((badge) => badge.includes('⏱ Таймер 15 мин') && badge.includes('Проверить духовку')),
  JSON.stringify(timerResult.badges),
);
check('set_timer: данные календаря не менялись', timerResult.changes === 0, String(timerResult.changes));
check('set_timer: будильник не создан', state.getState().alarms.length === 0, String(state.getState().alarms.length));

// Некорректные длительности отбрасываются, minutes переводится в секунды
nextResponse = okResponse(JSON.stringify({
  reply: 'Проверяю таймеры.',
  actions: [
    { type: 'set_timer', data: { seconds: 0, label: 'Ноль' } },
    { type: 'set_timer', data: { seconds: -10, label: 'Минус' } },
    { type: 'set_timer', data: { seconds: 86401, label: 'Слишком долго' } },
    { type: 'set_timer', data: { minutes: 5, label: 'Пять минут' } },
  ],
}));

const invalidTimers = await askAssistant('поставь таймер');
check('seconds <= 0 и > 86400 отброшены', invalidTimers.actions.length === 1, JSON.stringify(invalidTimers.actions));
check('minutes 5 → 300 секунд', invalidTimers.actions[0]?.data?.seconds === 300, JSON.stringify(invalidTimers.actions[0]));

const timerPrompt = systemPromptOf(lastRequest);
check('в промпте есть контракт set_timer', timerPrompt.includes('set_timer'));
check('в промпте правило про лимит 86400', timerPrompt.includes('86400'));

// Настройки системных «Часов»: дефолты, сохранение и миграция
state.resetState();
check('useSystemClock по умолчанию включён', state.getState().useSystemClock === true, String(state.getState().useSystemClock));
check('systemClockSkipUi по умолчанию выключен', state.getState().systemClockSkipUi === false, String(state.getState().systemClockSkipUi));

state.setClockSettings({ useSystemClock: false, systemClockSkipUi: false });
check(
  'setClockSettings сохраняет оба поля',
  state.getState().useSystemClock === false && state.getState().systemClockSkipUi === false,
  JSON.stringify(state.getState()),
);

const clockStored = JSON.parse(storage.get('aero_calendar_v1'));
check('useSystemClock в localStorage', clockStored.useSystemClock === false, String(clockStored.useSystemClock));
check('systemClockSkipUi в localStorage', clockStored.systemClockSkipUi === false, String(clockStored.systemClockSkipUi));

const clockReloaded = await import('../src/js/state.js?reload=clock-settings');
check(
  'после перезагрузки настройки «Часов» не сброшены',
  clockReloaded.getState().useSystemClock === false && clockReloaded.getState().systemClockSkipUi === false,
  JSON.stringify({
    useSystemClock: clockReloaded.getState().useSystemClock,
    systemClockSkipUi: clockReloaded.getState().systemClockSkipUi,
  }),
);

// Миграция старого сохранения: полей нет — системные «Часы» включаются
storage.set('aero_calendar_v1', JSON.stringify({ events: [], alarms: [] }));
const migrated = await import('../src/js/state.js?reload=clock-migration');
check('миграция: useSystemClock = true', migrated.getState().useSystemClock === true, String(migrated.getState().useSystemClock));
check('миграция: systemClockSkipUi = false', migrated.getState().systemClockSkipUi === false, String(migrated.getState().systemClockSkipUi));

state.resetState();

/* ===== Тест 9: JSON-история и автоповтор при не-JSON ===== */

console.log('\nТест 9 — история диалога в JSON и тихий повтор при не-JSON');

state.resetState();
state.setApiKey('sk-test-key');
storage.delete('aero_ai_chat_v1');

// 9.1 — второй запрос несёт прошлый ответ ассистента валидным JSON
nextResponse = okResponse(JSON.stringify({ reply: 'Первый ответ.', actions: [] }));
await askAssistant('первое сообщение');

nextResponse = okResponse(JSON.stringify({ reply: 'Второй ответ.', actions: [] }));
await askAssistant('второе сообщение');

const secondBody = JSON.parse(lastRequest.options.body);
const assistantHistory = secondBody.messages.filter((message) => message.role === 'assistant');
check('в history есть ответ ассистента', assistantHistory.length >= 1, JSON.stringify(secondBody.messages.map((m) => m.role)));

let parsedHistory = null;
try {
  parsedHistory = JSON.parse(assistantHistory.at(-1).content);
} catch (error) {
  parsedHistory = null;
}
check('прошлый ответ уходит валидным JSON, а не текстом', Boolean(parsedHistory), String(assistantHistory.at(-1)?.content));
check('в JSON-истории есть reply', parsedHistory?.reply === 'Первый ответ.', JSON.stringify(parsedHistory));
check('в JSON-истории есть массив actions', Array.isArray(parsedHistory?.actions), JSON.stringify(parsedHistory));

// 9.2 — голый текст → один автоповтор → JSON с set_timer
let retryCalls = 0;
const retryRequests = [];

nextResponse = (url, options = {}) => {
  retryCalls += 1;
  try {
    retryRequests.push(JSON.parse(options.body));
  } catch (error) {
    retryRequests.push(null);
  }

  if (retryCalls === 1) return okResponse('Сейчас поставлю таймер, секунду.');

  return okResponse(JSON.stringify({
    reply: 'Таймер на 15 минут запущен.',
    actions: [{ type: 'set_timer', data: { seconds: 900, label: 'Проверить духовку' } }],
  }));
};

const retried = await askAssistant('поставь таймер на 15');

check('сделан ровно один автоповтор', retryCalls === 2, String(retryCalls));
check(
  'автоповтор содержит подсказку про JSON',
  String(retryRequests[1]?.messages?.at(-1)?.content ?? '').includes('валидным JSON'),
  JSON.stringify(retryRequests[1]?.messages?.at(-1)),
);
check('после повтора ответ ok', retried.ok === true, JSON.stringify(retried));
check(
  'после повтора action set_timer выполнен',
  retried.actions.some((action) => action.type === 'set_timer' && action.data.seconds === 900),
  JSON.stringify(retried.actions),
);
check(
  'бейдж таймера в ответе',
  retried.badges.some((badge) => badge.includes('⏱ Таймер 15 мин')),
  JSON.stringify(retried.badges),
);

/* ===== Тест 10: офлайн-парсер без API-ключа ===== */

console.log('\nТест 10 — офлайн-парсер команд без ключа и без fetch');

state.resetState();
state.setApiKey('');
state.setAiSettings({ offlineParser: true });
storage.delete('aero_ai_chat_v1');

const fetchBefore = fetchCalls;
const offlineTimer = await assistant.askAssistant('поставь таймер на 5 минут кофе');

check('офлайн: fetch не вызывался', fetchCalls === fetchBefore, `${fetchBefore} → ${fetchCalls}`);
check('офлайн: ответ ok и offline', offlineTimer.ok === true && offlineTimer.offline === true, JSON.stringify(offlineTimer));
check('офлайн: intent set_timer', offlineTimer.intent === 'set_timer', String(offlineTimer.intent));
check('офлайн: таймер 300 секунд', offlineTimer.actions?.[0]?.data?.seconds === 300, JSON.stringify(offlineTimer.actions));
check('офлайн: подпись «Кофе»', offlineTimer.actions?.[0]?.data?.label === 'Кофе', JSON.stringify(offlineTimer.actions));
check(
  'офлайн: бейдж таймера в ответе',
  offlineTimer.badges.some((badge) => badge.includes('⏱ Таймер 5 мин')),
  JSON.stringify(offlineTimer.badges),
);

const offlineChat = JSON.parse(storage.get('aero_ai_chat_v1') ?? '[]');
check('офлайн: история чата сохранена', offlineChat.length >= 2 && offlineChat.at(-2)?.role === 'user', JSON.stringify(offlineChat.slice(-2)));
check('офлайн: флаг offline в истории', offlineChat.at(-1)?.offline === true, JSON.stringify(offlineChat.at(-1)));
check(
  'офлайн: appliedActions сохранены для истории',
  Array.isArray(offlineChat.at(-1)?.appliedActions) && offlineChat.at(-1).appliedActions[0]?.type === 'set_timer',
  JSON.stringify(offlineChat.at(-1)?.appliedActions),
);

const alarmsBefore = state.getState().alarms.length;
const offlineAlarm = await assistant.askAssistant('поставь будильник на 7 30');
check('офлайн: будильник добавлен в state.js', state.getState().alarms.length === alarmsBefore + 1, String(state.getState().alarms.length));
check('офлайн: время будильника 07:30', state.getState().alarms.at(-1)?.time === '07:30', JSON.stringify(state.getState().alarms.at(-1)));
check('офлайн: fetch по-прежнему не вызывался', fetchCalls === fetchBefore, String(fetchCalls));
check(
  'офлайн: будильник прошёл через applyActions',
  offlineAlarm.badges.some((badge) => badge.includes('⏰ Будильник 07:30')),
  JSON.stringify(offlineAlarm.badges),
);

const eventsBeforeCount = state.getState().events.length;
const offlineEvent = await assistant.askAssistant('добавь завтра в 9:15 зарядка');
const createdEvent = state.getState().events.find((event) => event.title === 'Зарядка');
check('офлайн: событие добавлено', Boolean(createdEvent), JSON.stringify(offlineEvent));
check('офлайн: время события 09:15', createdEvent?.time === '09:15', JSON.stringify(createdEvent));
check('офлайн: событий стало больше', state.getState().events.length === eventsBeforeCount + 1);
check('офлайн: напоминание (есть время)', createdEvent?.type === 'reminder', String(createdEvent?.type));

// Сложная фраза не перехвачена офлайн-парсером; новости — отдельный слой Части 3,
// поэтому здесь берём разговорный вопрос, который идёт в ИИ и требует ключа.
const complex = await assistant.askAssistant('объясни, почему небо голубое');
check('офлайн: сложная фраза не перехвачена (no-key)', complex.error === 'no-key', String(complex.error));

state.setAiSettings({ offlineParser: false });
const disabled = await assistant.askAssistant('поставь таймер на 5 минут');
check('офлайн: выключенный парсер → no-key', disabled.error === 'no-key', String(disabled.error));
state.setAiSettings({ offlineParser: true });
check('офлайн: настройка aiOfflineParser в state', state.getState().aiOfflineParser === true);

const undoOk = assistant.undoAssistantChanges(offlineAlarm.messageId);
check(
  'офлайн: «Отменить изменения» работает',
  undoOk === true && !state.getState().alarms.some((alarm) => alarm.time === '07:30'),
  JSON.stringify(state.getState().alarms),
);

/* ===== Тест 11: автопереключение моделей (429 → резервная модель) ===== */

console.log('\nТест 11 — 429 на первой модели → переключение на резервную');

state.resetState();
state.setApiKey('sk-openrouter');
state.setAiSettings({
  baseUrl: 'https://openrouter.ai/api/v1',
  model: 'openrouter/free',
  fallbackModels: ['google/gemma-3-27b-it:free', 'meta-llama/llama-3.3-70b-instruct:free'],
  backupBaseUrl: '',
  backupApiKey: '',
  backupModel: '',
});

const fallbackCalls = [];
nextResponse = (url, options = {}) => {
  const body = JSON.parse(options.body);
  fallbackCalls.push({
    model: body.model,
    url,
    referer: options.headers?.['HTTP-Referer'],
    title: options.headers?.['X-Title'],
  });

  if (body.model === 'openrouter/free') return failResponse(429);
  return okResponse(JSON.stringify({ reply: 'Перенёс планёрку на час позже.', actions: [] }));
};

const fallbackResult = await assistant.askAssistant('перенеси планёрку на час позже');

check('429: ответ ok', fallbackResult.ok === true, JSON.stringify(fallbackResult));
check('429: первый запрос — openrouter/free', fallbackCalls[0]?.model === 'openrouter/free', JSON.stringify(fallbackCalls));
check('429: второй запрос — резервная модель', fallbackCalls[1]?.model === 'google/gemma-3-27b-it:free', JSON.stringify(fallbackCalls));
check('429: ровно два запроса', fallbackCalls.length === 2, String(fallbackCalls.length));
check('429: usedModel — вторая модель', fallbackResult.usedModel === 'google/gemma-3-27b-it:free', String(fallbackResult.usedModel));
check('429: usedProvider = fallback', fallbackResult.usedProvider === 'fallback', String(fallbackResult.usedProvider));
check('429: attempts[0].status = 429', fallbackResult.attempts?.[0]?.status === 429, JSON.stringify(fallbackResult.attempts));
check('429: 401-путь не тронут (attempts[1].ok)', fallbackResult.attempts?.[1]?.ok === true, JSON.stringify(fallbackResult.attempts));
check('OpenRouter: HTTP-Referer', fallbackCalls[0]?.referer === 'https://aero-calendar.local', String(fallbackCalls[0]?.referer));
check('OpenRouter: X-Title', fallbackCalls[0]?.title === 'Aero Calendar', String(fallbackCalls[0]?.title));

const fallbackChat = JSON.parse(storage.get('aero_ai_chat_v1'));
check(
  '429: тег модели сохранён в истории',
  fallbackChat.at(-1)?.model === 'google/gemma-3-27b-it:free',
  JSON.stringify(fallbackChat.at(-1)),
);

/* ===== Тест 12: 401 → пропуск fallback-моделей и переход на backup ===== */

console.log('\nТест 12 — 401 основного ключа → сразу резервный провайдер');

state.resetState();
state.setApiKey('sk-broken-primary');
state.setAiSettings({
  baseUrl: 'https://openrouter.ai/api/v1',
  model: 'openrouter/free',
  fallbackModels: ['google/gemma-3-27b-it:free', 'qwen/qwen3-32b:free'],
  backupBaseUrl: 'https://ai.starimg.ru/v1',
  backupApiKey: 'sk-backup',
  backupModel: 'deepseek-v4.1-flash-1214',
});

const authCalls = [];
nextResponse = (url, options = {}) => {
  authCalls.push({ url, auth: options.headers?.Authorization, body: JSON.parse(options.body) });
  if (String(url).includes('ai.starimg.ru')) {
    return okResponse(JSON.stringify({ reply: 'Резервный шлюз на связи.', actions: [] }));
  }
  return failResponse(401);
};

const authResult = await assistant.askAssistant('перенеси планёрку на час позже');

check('401: два запроса (primary + backup)', authCalls.length === 2, JSON.stringify(authCalls.map((item) => item.body.model)));
check('401: fallback-модели пропущены', authCalls[0].body.model === 'openrouter/free' && authCalls[1].body.model === 'deepseek-v4.1-flash-1214', JSON.stringify(authCalls.map((item) => item.body.model)));
check('401: резервный ключ в Authorization', authCalls[1].auth === 'Bearer sk-backup', String(authCalls[1].auth));
check('401: usedProvider = backup', authResult.usedProvider === 'backup', String(authResult.usedProvider));
check('401: ответ получен', authResult.ok === true && authResult.reply === 'Резервный шлюз на связи.', JSON.stringify(authResult));
check('401: attempts содержат auth', authResult.attempts?.[0]?.reason === 'auth', JSON.stringify(authResult.attempts));

const authChat = JSON.parse(storage.get('aero_ai_chat_v1'));
check('401: тег «резерв» в истории', authChat.at(-1)?.provider === 'backup', JSON.stringify(authChat.at(-1)));
check('401: резервная модель в истории', authChat.at(-1)?.model === 'deepseek-v4.1-flash-1214', JSON.stringify(authChat.at(-1)));

/* ===== Тест 13: текстовый режим ИИ (без JSON) и JSON-история ===== */

console.log('\nТест 13 — информационный вопрос идёт в текстовый режим');

state.resetState();
state.setApiKey('sk-text-mode');
state.setAiSettings({
  baseUrl: 'https://api.starimg.ru/v1',
  model: 'deepseek-v4.1-flash-1214',
  fallbackModels: [],
  autoSpeak: true,
  backupBaseUrl: '',
  backupApiKey: '',
  backupModel: '',
});

spokenTexts.length = 0;

const photoAnswer = '**Фотосинтез** — процесс, в котором растения превращают свет в энергию.\n'
  + '- Углекислый газ и вода превращаются в глюкозу и кислород.';

nextResponse = okResponse(photoAnswer);
const textResult = await assistant.askAssistant('объясни как работает фотосинтез');
const textRequestBody = JSON.parse(lastRequest.options.body);
const textChat = JSON.parse(storage.get('aero_ai_chat_v1'));

check('text: mode = text', textResult.mode === 'text', String(textResult.mode));
check('text: ответ без markdown', !/[*#`]/u.test(textResult.reply) && textResult.reply.includes('Фотосинтез'), textResult.reply);
check('text: нет JSON-обёртки', !textResult.reply.trim().startsWith('{'), textResult.reply);
check('text: пузырь не raw', textChat.at(-1)?.raw === false && textChat.at(-1)?.error === false, JSON.stringify(textChat.at(-1)));
check('text: озвучка вызвана', spokenTexts.some((item) => item.includes('Фотосинтез')), JSON.stringify(spokenTexts));
check('text: запрос без response_format', textRequestBody.response_format === undefined, JSON.stringify(textRequestBody.response_format));
check('text: temperature 0.7', textRequestBody.temperature === 0.7, String(textRequestBody.temperature));
check(
  'text: системный промпт без JSON-контракта',
  textRequestBody.messages[0].content.includes('БЕЗ JSON')
    && !textRequestBody.messages[0].content.includes('"actions"'),
  textRequestBody.messages[0].content.slice(0, 160),
);
check('text: модель в истории', textChat.at(-1)?.model === 'deepseek-v4.1-flash-1214', JSON.stringify(textChat.at(-1)?.model));

// Следующий запрос календаря снова идёт в JSON-режиме и видит текст прошлого ответа
nextResponse = okResponse(JSON.stringify({ reply: 'Перенёс планёрку на час позже.', actions: [] }));
const afterText = await assistant.askAssistant('перенеси планёрку на час позже');
const afterTextBody = JSON.parse(lastRequest.options.body);
const textModeAssistantHistory = afterTextBody.messages.filter((message) => message.role === 'assistant');
let textModeHistory = null;
try {
  textModeHistory = JSON.parse(textModeAssistantHistory.at(-1)?.content ?? '');
} catch (error) {
  textModeHistory = null;
}

check('text→actions: mode = actions', afterText.mode === 'actions', String(afterText.mode));
check('text→actions: JSON-история валидна', Boolean(textModeHistory), String(textModeAssistantHistory.at(-1)?.content));
check('text→actions: прошлый текстовый ответ внутри JSON', String(textModeHistory?.reply ?? '').includes('Фотосинтез'), JSON.stringify(textModeHistory));
check(
  'text→actions: system снова JSON-контракт',
  afterTextBody.messages[0].content.includes('"actions"') && afterTextBody.messages[0].content.includes('add_event'),
);

state.setAiSettings({ autoSpeak: false });

/* ===== Тест 14: пресеты провайдеров и миграция новых полей ===== */

console.log('\nТест 14 — AI_PROVIDER_PRESETS и нормализация новых полей');

const presets = state.AI_PROVIDER_PRESETS;
check('пресет openrouter: baseUrl', presets.openrouter.baseUrl === 'https://openrouter.ai/api/v1', presets.openrouter.baseUrl);
check('пресет openrouter: model', presets.openrouter.model === 'openrouter/free', presets.openrouter.model);
check('пресет openrouter: 4 бесплатные модели', presets.openrouter.fallbackModels.length === 4, String(presets.openrouter.fallbackModels.length));
check('пресет openrouter: deepseek r1 в резерве', presets.openrouter.fallbackModels.includes('deepseek/deepseek-r1-0528:free'));
check('пресет groq: baseUrl', presets.groq.baseUrl === 'https://api.groq.com/openai/v1', presets.groq.baseUrl);
check('пресет groq: model', presets.groq.model === 'llama-3.3-70b-versatile', presets.groq.model);
check(
  'пресет groq: резервные модели',
  JSON.stringify(presets.groq.fallbackModels) === '["llama-3.1-8b-instant","gemma2-9b-it"]',
  JSON.stringify(presets.groq.fallbackModels),
);
check('пресет starimg: пустой резерв', presets.starimg.fallbackModels.length === 0);
check('пресет starimg: модель DeepSeek', presets.starimg.model === 'deepseek-v4.1-flash-1214');

state.resetState();
state.setAiSettings({
  baseUrl: presets.openrouter.baseUrl,
  model: presets.openrouter.model,
  fallbackModels: presets.openrouter.fallbackModels,
});
check('пресет сохранён: baseUrl', state.getState().aiBaseUrl === 'https://openrouter.ai/api/v1', state.getState().aiBaseUrl);
check('пресет сохранён: model', state.getState().aiModel === 'openrouter/free', state.getState().aiModel);
check(
  'пресет сохранён: fallback-модели',
  JSON.stringify(state.getState().aiFallbackModels) === JSON.stringify(presets.openrouter.fallbackModels),
  JSON.stringify(state.getState().aiFallbackModels),
);

state.setAiSettings({ fallbackModels: 'a/model, a/model\nb/model; c/model' });
check(
  'резерв: строка → массив без дубликатов',
  JSON.stringify(state.getState().aiFallbackModels) === '["a/model","b/model","c/model"]',
  JSON.stringify(state.getState().aiFallbackModels),
);

state.setAiSettings({ fallbackModels: Array.from({ length: 9 }, (_, index) => `m/model-${index}`) });
check('резерв: максимум 8 моделей', state.getState().aiFallbackModels.length === 8, String(state.getState().aiFallbackModels.length));

state.setAiSettings({ fallbackModels: 'плохая модель с пробелом, , ok/model' });
check('резерв: невалидные ID отброшены', JSON.stringify(state.getState().aiFallbackModels) === '["ok/model"]', JSON.stringify(state.getState().aiFallbackModels));

state.setAiSettings({
  backupBaseUrl: '  https://ai.starimg.ru/v1/  ',
  backupApiKey: '  sk-backup  ',
  backupModel: ' deepseek-v4.1-flash-1214 ',
});
check('backup: baseUrl нормализован', state.getState().aiBackupBaseUrl === 'https://ai.starimg.ru/v1', state.getState().aiBackupBaseUrl);
check('backup: ключ обрезан', state.getState().aiBackupApiKey === 'sk-backup', state.getState().aiBackupApiKey);
check('backup: модель сохранена', state.getState().aiBackupModel === 'deepseek-v4.1-flash-1214', state.getState().aiBackupModel);

state.setAiSettings({ backupBaseUrl: 'ftp://bad.host', backupModel: 'плохая модель' });
check('backup: битый URL → пусто', state.getState().aiBackupBaseUrl === '', state.getState().aiBackupBaseUrl);
check('backup: битая модель → пусто', state.getState().aiBackupModel === '', state.getState().aiBackupModel);

// Миграция старого сохранения: текущие ключ/URL/модель не теряются
storage.set('aero_calendar_v1', JSON.stringify({
  deepseekApiKey: 'sk-legacy',
  aiBaseUrl: 'https://ai.starimg.ru/v1',
  aiModel: 'deepseek-v4.1-flash-1214',
  events: [],
  alarms: [],
}));
const migratedPart2 = await import('../src/js/state.js?reload=fallback-migration');
check('миграция: ключ сохранён', migratedPart2.getState().deepseekApiKey === 'sk-legacy', migratedPart2.getState().deepseekApiKey);
check('миграция: baseUrl сохранён', migratedPart2.getState().aiBaseUrl === 'https://ai.starimg.ru/v1', migratedPart2.getState().aiBaseUrl);
check('миграция: model сохранён', migratedPart2.getState().aiModel === 'deepseek-v4.1-flash-1214', migratedPart2.getState().aiModel);
check(
  'миграция: fallback по умолчанию',
  JSON.stringify(migratedPart2.getState().aiFallbackModels)
    === '["google/gemma-3-27b-it:free","meta-llama/llama-3.3-70b-instruct:free","qwen/qwen3-32b:free"]',
  JSON.stringify(migratedPart2.getState().aiFallbackModels),
);
check(
  'миграция: backup пуст',
  migratedPart2.getState().aiBackupBaseUrl === ''
    && migratedPart2.getState().aiBackupApiKey === ''
    && migratedPart2.getState().aiBackupModel === '',
);

/* ===== Тест 15: динамический надзаголовок шапки ИИ ===== */

console.log('\nТест 15 — надзаголовок #ai-header-eyebrow: провайдер и режим');

state.resetState();
state.setAiSettings({ offlineParser: true });
check(
  'без ключа + офлайн-парсер → «AERO AI · ОФЛАЙН»',
  assistant.aiHeaderEyebrow() === 'AERO AI · ОФЛАЙН',
  assistant.aiHeaderEyebrow(),
);

state.setAiSettings({ offlineParser: false });
check(
  'без ключа и без офлайна → «AERO AI · КЛЮЧ НЕ ЗАДАН»',
  assistant.aiHeaderEyebrow() === 'AERO AI · КЛЮЧ НЕ ЗАДАН',
  assistant.aiHeaderEyebrow(),
);

state.setApiKey('sk-smoke');
state.setAiSettings({ offlineParser: true, baseUrl: state.AI_PROVIDER_PRESETS.openrouter.baseUrl });
check(
  'OpenRouter + офлайн → «AERO AI · ОФЛАЙН + OPENROUTER»',
  assistant.aiHeaderEyebrow() === 'AERO AI · ОФЛАЙН + OPENROUTER',
  assistant.aiHeaderEyebrow(),
);

state.setAiSettings({ offlineParser: false, baseUrl: state.AI_PROVIDER_PRESETS.groq.baseUrl });
check(
  'Groq → «AERO AI · GROQ»',
  assistant.aiHeaderEyebrow() === 'AERO AI · GROQ',
  assistant.aiHeaderEyebrow(),
);

state.setAiSettings({ baseUrl: state.AI_PROVIDER_PRESETS.starimg.baseUrl });
check(
  'StarImg / DeepSeek → «AERO AI · DEEPSEEK»',
  assistant.aiHeaderEyebrow() === 'AERO AI · DEEPSEEK',
  assistant.aiHeaderEyebrow(),
);

check(
  'aiProviderLabel: кастомный шлюз',
  assistant.aiProviderLabel({ deepseekApiKey: 'k', aiBaseUrl: 'https://my.gateway/v1' }) === 'СВОЙ ПРОВАЙДЕР',
  assistant.aiProviderLabel({ deepseekApiKey: 'k', aiBaseUrl: 'https://my.gateway/v1' }),
);
check(
  'aiProviderLabel: резервный шлюз без основного ключа',
  assistant.aiProviderLabel({
    deepseekApiKey: '',
    aiBaseUrl: 'https://api.groq.com/openai/v1',
    aiBackupBaseUrl: 'https://ai.starimg.ru/v1',
  }) === 'DEEPSEEK',
);

state.resetState();

/* ===== Итог ===== */

console.log(`\nИтого: ${passed} успешно, ${failed} провалено`);
if (failed > 0) process.exitCode = 1;


