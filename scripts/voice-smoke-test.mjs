/**
 * voice-smoke-test.mjs — автономная проверка голосового контура (Этап 4).
 * Замоканы SpeechRecognition, speechSynthesis и DOM: проверяем цикл диктовки,
 * отмену без отправки, брифинг дня, ошибки STT и параметры озвучки.
 *
 * Запуск: npm run test:voice (node scripts/voice-smoke-test.mjs)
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

const dispatched = [];
const documentListeners = new Map();

const fakeMicButton = {
  handlers: {},
  addEventListener(type, handler) {
    (this.handlers[type] ??= []).push(handler);
  },
  setAttribute() {},
  classList: { toggle() {} },
};

/* ===== Мок DOM: Aero-оверлей прослушивания должен быть наблюдаемым ===== */

const createdElements = [];

function createFakeElement(tagName) {
  const element = {
    tagName: String(tagName).toUpperCase(),
    className: '',
    innerHTML: '',
    textContent: '',
    hidden: true,
    isConnected: false,
    activeAdds: 0,
    children: [],
    listeners: {},
    dataset: {},
    classList: {
      add(name) {
        if (name === 'is-active') element.activeAdds += 1;
      },
      remove() {},
      toggle() {},
      contains: () => false,
    },
    setAttribute() {},
    removeAttribute() {},
    getAttribute: () => null,
    addEventListener(type, handler) {
      (element.listeners[type] ??= []).push(handler);
    },
    removeEventListener() {},
    append(child) {
      element.children.push(child);
      if (child) child.isConnected = true;
    },
    appendChild(child) {
      element.append(child);
    },
    querySelector(selector) {
      // Дочерние узлы оверлея ([data-role="final"] и т.п.) создаём лениво
      element.lazy ??= new Map();
      if (!element.lazy.has(selector)) element.lazy.set(selector, createFakeElement('span'));
      return element.lazy.get(selector);
    },
    querySelectorAll: () => [],
    focus() {},
    remove() {
      element.isConnected = false;
    },
  };

  createdElements.push(element);
  return element;
}

const fakeBody = {
  classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
  append(child) {
    if (child) child.isConnected = true;
  },
};

/** Наблюдение за Aero-оверлеем: открывался ли, закрыт ли, какой текст показан. */
const overlayNode = () => createdElements.filter((el) => el.className === 'voice-overlay').at(-1) ?? null;
const overlayHidden = () => overlayNode()?.hidden !== false;
const overlayOpens = () => createdElements
  .filter((el) => el.className === 'voice-overlay')
  .reduce((sum, el) => sum + el.activeAdds, 0);
const overlayText = () => {
  const node = overlayNode();
  if (!node) return '';
  const final = node.querySelector('[data-role="final"]')?.textContent ?? '';
  const interim = node.querySelector('[data-role="interim"]')?.textContent ?? '';
  return `${final}${interim}`.trim();
};

globalThis.document = {
  hidden: false,
  createElement: createFakeElement,
  body: fakeBody,
  addEventListener(type, handler) {
    if (!documentListeners.has(type)) documentListeners.set(type, new Set());
    documentListeners.get(type).add(handler);
  },
  removeEventListener(type, handler) {
    documentListeners.get(type)?.delete(handler);
  },
  dispatchEvent(event) {
    dispatched.push(event);
    documentListeners.get(event.type)?.forEach((handler) => handler(event));
    return true;
  },
  querySelector: (selector) => (selector === '#ai-mic-btn' ? fakeMicButton : null),
};

globalThis.window = globalThis;

/* ===== Мок SpeechRecognition ===== */

const recognitionInstances = [];

class MockSpeechRecognition {
  constructor() {
    this.lang = '';
    this.interimResults = false;
    this.continuous = true;
    this.maxAlternatives = 1;
    this.started = false;
    this.aborted = false;
    recognitionInstances.push(this);
  }

  start() {
    this.started = true;
  }

  abort() {
    this.aborted = true;
  }

  stop() {
    this.stopped = true;
  }

  emitInterim(text) {
    this.onresult?.({
      resultIndex: 0,
      results: [Object.assign([{ transcript: text }], { isFinal: false })],
    });
  }

  emitFinal(text) {
    this.onresult?.({
      resultIndex: 0,
      results: [Object.assign([{ transcript: text }], { isFinal: true })],
    });
  }

  emitError(code) {
    this.onerror?.({ error: code });
  }

  emitEnd() {
    this.onend?.();
  }
}

globalThis.SpeechRecognition = MockSpeechRecognition;

/* ===== Мок speechSynthesis ===== */

const voices = [
  { name: 'Google русский', lang: 'ru-RU', voiceURI: 'google-ru', default: false, localService: false },
  { name: 'Microsoft Irina', lang: 'ru-RU', voiceURI: 'ms-irina', default: true, localService: true },
  { name: 'English US', lang: 'en-US', voiceURI: 'en-us', default: false, localService: true },
];

const synth = {
  speaking: false,
  spoken: [],
  canceled: 0,
  getVoices: () => voices,
  speak(utterance) {
    this.spoken.push(utterance);
    this.speaking = true;
    utterance.onstart?.();
  },
  cancel() {
    this.canceled += 1;
    this.speaking = false;
  },
};

class MockUtterance {
  constructor(text) {
    this.text = text;
    this.lang = '';
    this.rate = 1;
    this.pitch = 1;
    this.voice = null;
  }
}

globalThis.speechSynthesis = synth;
globalThis.SpeechSynthesisUtterance = MockUtterance;

/* ===== Импорт модулей после заглушек ===== */

const state = await import('../src/js/state.js');
const voice = await import('../src/js/voice.js');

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

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function isoOffset(days) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return state.formatISODate(date);
}

const today = isoOffset(0);
const tomorrow = isoOffset(1);

/* ===== Тест 1: старт → interim → final → askAssistant ===== */

console.log('\nТест 1 — цикл диктовки: старт → interim → final → askAssistant');

state.resetState();

let received = null;
voice.initVoice({
  onCommand: async (text, options) => {
    received = { text, options };
  },
});

check('initVoice не падает без DOM', true);
check('startListening вернул true', voice.startListening() === true);
check('состояние «слушаю»', voice.isListening() === true);

const first = recognitionInstances.at(-1);
check('создан экземпляр SpeechRecognition', Boolean(first));
check("lang = 'ru-RU'", first.lang === 'ru-RU', first.lang);
check('interimResults = true', first.interimResults === true);
check('continuous = false', first.continuous === false);
check('maxAlternatives = 1', first.maxAlternatives === 1);
check('recognition.start() вызван', first.started === true);

first.emitInterim('поставь будильник');
check('interim не отправляется в ИИ', received === null);
check('запись продолжается', voice.isListening() === true);

dispatched.length = 0;
first.emitFinal('Поставь будильник на шесть сорок пять по будням');
await tick();

check('текст передан в обработчик', received?.text === 'Поставь будильник на шесть сорок пять по будням', JSON.stringify(received));
check('передан fromVoice: true', received?.options?.fromVoice === true, JSON.stringify(received?.options));
check('запись завершена', voice.isListening() === false);
check('микрофон больше не активен', voice.isListening() === false);

/* ===== Тест 2: отмена и «Готово» ===== */

console.log('\nТест 2 — отмена без отправки и досрочное «Готово»');

received = null;
voice.startListening();
const second = recognitionInstances.at(-1);
second.emitInterim('удали последний');
voice.stopListening();
second.emitEnd();
await tick();

check('отмена не отправляет текст', received === null);
check('после отмены запись выключена', voice.isListening() === false);
check('распознавание прервано (abort)', second.aborted === true);
check('stopListening без записи безопасен', voice.stopListening() === false);

received = null;
voice.startListening();
const third = recognitionInstances.at(-1);
third.emitInterim('что на завтра');
check('finishListening вернул true', voice.finishListening() === true);
await tick();

check('«Готово» отправляет interim-текст', received?.text === 'что на завтра', JSON.stringify(received));
check('«Готово» тоже с fromVoice', received?.options?.fromVoice === true);

/* ===== Тест 3: брифинг дня ===== */

console.log('\nТест 3 — buildDayBriefingText()');

state.resetState();
state.addAlarm({ time: '06:45', label: 'Подъём', days: [1, 2, 3, 4, 5], date: null, melody: 'crystal' });
storage.set('aero_weather_cache_v1', JSON.stringify({
  key: '55.756,37.617',
  updatedAt: Date.now(),
  data: {
    city: 'Москва',
    current: { temp: -4, feels: -8, code: 73, wind: 2, isDay: true },
    daily: [],
  },
}));

const briefing = voice.buildDayBriefingText(today);

check('брифинг начинается с «Сегодня»', briefing.startsWith('Сегодня'), briefing.slice(0, 40));
check('есть дата и месяц', new RegExp(`${new Date().getDate()} (января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)`).test(briefing));
check('есть погода с городом', briefing.includes('Москва') && briefing.includes('минус 4 градуса'), briefing);
check('есть описание осадков', /снег/i.test(briefing), briefing);
check('есть количество дел', briefing.includes('Запланировано 2 дела'), briefing);
check('есть событие с временем', briefing.includes('В 09:30') && briefing.includes('Планёрка команды'), briefing);
check('есть напоминание', briefing.includes('напоминание') && briefing.includes('Позвонить по работе'), briefing);
check('есть будильник', briefing.includes('06:45') && briefing.includes('Подъём'), briefing);
check('будильник по будням', briefing.includes('по будням'), briefing);

const emptyDay = voice.buildDayBriefingText(tomorrow);
check('пустой день описан словами', /дел нет|свободен/i.test(emptyDay), emptyDay);
check('в пустом дне нет списка дел', !emptyDay.includes('Запланировано'), emptyDay);

state.resetState();
storage.delete('aero_weather_cache_v1');
const noWeather = voice.buildDayBriefingText(state.todayISO());
check('без погоды брифинг не падает', typeof noWeather === 'string' && noWeather.length > 0);
check('без будильников нет строки будильника', !noWeather.includes('Ближайший будильник'), noWeather);

/* ===== Тест 4: ошибки STT ===== */

console.log('\nТест 4 — ошибки распознавания и отсутствие Web Speech API');

dispatched.length = 0;
voice.startListening();
recognitionInstances.at(-1).emitError('not-allowed');

const denied = dispatched.filter((event) => event.type === 'aero:ai-status').at(-1);
check('not-allowed → событие статуса', Boolean(denied));
check('not-allowed помечен как ошибка', denied?.detail?.error === true);
check('not-allowed просит разрешить микрофон', /микрофон/i.test(denied?.detail?.text ?? ''), denied?.detail?.text);
check('после ошибки запись выключена', voice.isListening() === false);

dispatched.length = 0;
voice.startListening();
recognitionInstances.at(-1).emitError('no-speech');
const noSpeech = dispatched.filter((event) => event.type === 'aero:ai-status').at(-1);
check('no-speech сообщение по-русски', /Речь не распознана/.test(noSpeech?.detail?.text ?? ''), noSpeech?.detail?.text);
check('no-speech не роняет приложение', voice.isListening() === false);

dispatched.length = 0;
voice.startListening();
const silent = recognitionInstances.at(-1);
silent.emitEnd();
const emptyEnd = dispatched.filter((event) => event.type === 'aero:ai-status').at(-1);
check('пустое завершение → «речь не распознана»', /Речь не распознана/.test(emptyEnd?.detail?.text ?? ''));

const savedRecognition = globalThis.SpeechRecognition;
delete globalThis.SpeechRecognition;
delete globalThis.webkitSpeechRecognition;

dispatched.length = 0;
check('isRecognitionSupported = false', voice.isRecognitionSupported() === false);
check('startListening без API → false', voice.startListening() === false);
const unsupported = dispatched.filter((event) => event.type === 'aero:ai-status').at(-1);
check('сообщение о неподдержке', /не поддерживается/i.test(unsupported?.detail?.text ?? ''), unsupported?.detail?.text);
check('интерфейс не падает без API', voice.isListening() === false);

globalThis.SpeechRecognition = savedRecognition;

/* ===== Тест 5: озвучка (TTS) ===== */

console.log('\nТест 5 — speak(), isSpeaking(), stopSpeaking()');

state.resetState();
state.setAiSettings({ speechRate: 1.3, voiceUri: '' });

check('speak вернул true', voice.speak('Привет ⏰ **мир** · тест') === true);

const utterance = synth.spoken.at(-1);
check('скорость взята из настроек', utterance?.rate === 1.3, String(utterance?.rate));
check('эмодзи и markdown удалены', !/[⏰*·]/.test(utterance?.text ?? ''), utterance?.text);
check('слова сохранены', (utterance?.text ?? '').includes('мир') && (utterance?.text ?? '').includes('тест'));
check('выбран русский голос', utterance?.voice?.lang === 'ru-RU', utterance?.voice?.name);
check('приоритет Google/Natural', utterance?.voice?.voiceURI === 'google-ru', utterance?.voice?.voiceURI);
check('isSpeaking = true', voice.isSpeaking() === true);

check('stopSpeaking вернул true', voice.stopSpeaking() === true);
check('после стопа не говорит', voice.isSpeaking() === false);
check('speechSynthesis.cancel вызван', synth.canceled > 0);

state.setAiSettings({ speechRate: 0.9, voiceUri: 'ms-irina' });
voice.speak('Проверка выбранного голоса');
const selected = synth.spoken.at(-1);
check('голос из настроек', selected?.voice?.voiceURI === 'ms-irina', selected?.voice?.voiceURI);
check('скорость 0.9', selected?.rate === 0.9, String(selected?.rate));
voice.stopSpeaking();

synth.spoken.length = 0;
check('пустой текст не озвучивается', voice.speak('   ') === false);
check('озвучка не запускалась', synth.spoken.length === 0);

check('getRussianVoices фильтрует ru', voice.getRussianVoices().length === 2, String(voice.getRussianVoices().length));

/* ===== Тест 6: адаптер Capacitor ===== */

console.log('\nТест 6 — detectVoiceBackend()');

check('по умолчанию web', voice.detectVoiceBackend() === 'web', voice.detectVoiceBackend());

globalThis.Capacitor = { Plugins: { SpeechRecognition: {}, TextToSpeech: {} } };
check('с плагинами → capacitor', voice.detectVoiceBackend() === 'capacitor', voice.detectVoiceBackend());
delete globalThis.Capacitor;

/* ===== Тест 7: подписки — событие aero:ai-mic и кнопка #ai-mic-btn ===== */

console.log('\nТест 7 — событие aero:ai-mic и кнопка микрофона');

dispatched.length = 0;
document.dispatchEvent(new CustomEvent('aero:ai-mic', { detail: { source: 'test' } }));
check('событие aero:ai-mic запускает диктовку', voice.isListening() === true);
voice.stopListening();
check('после отмены запись выключена', voice.isListening() === false);

const micHandlers = fakeMicButton.handlers.click ?? [];
check('кнопка #ai-mic-btn подписана', micHandlers.length > 0, String(micHandlers.length));
micHandlers[0]?.();
check('клик по кнопке запускает диктовку', voice.isListening() === true);
voice.stopListening();

/* ===== Тест 8: режим A — системное окно микрофона Android ===== */

console.log('\nТест 8 — нативный режим A: системное окно микрофона Android (popup: true)');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const nativeCalls = [];
const nativeListeners = { partialResults: [], listeningState: [] };

const nativeSpeechMock = {
  startCalls: 0,
  lastOptions: null,
  // Тесты подменяют поведение start(): системный диалог, мгновенный ответ и т.д.
  startHandler: null,

  async available() {
    nativeCalls.push('available');
    return { available: true };
  },
  async checkPermissions() {
    nativeCalls.push('checkPermissions');
    return { speechRecognition: 'granted' };
  },
  async requestPermissions() {
    return { speechRecognition: 'granted' };
  },
  async isListening() {
    nativeCalls.push('isListening');
    return { listening: false };
  },
  async addListener(eventName, callback) {
    nativeCalls.push(`add:${eventName}`);
    if (!nativeListeners[eventName]) nativeListeners[eventName] = [];
    nativeListeners[eventName].push(callback);
    return { remove() {} };
  },
  async removeAllListeners() {
    nativeCalls.push('removeAllListeners');
    Object.keys(nativeListeners).forEach((key) => {
      nativeListeners[key].length = 0;
    });
  },
  async stop() {
    nativeCalls.push('stop');
  },
  async start(options) {
    nativeCalls.push('start');
    this.startCalls += 1;
    this.lastOptions = options;

    if (this.startHandler) return this.startHandler(options, this);

    // По умолчанию системный диалог «висит», пока пользователь говорит
    return new Promise(() => {});
  },
};

globalThis.Capacitor = {
  isNativePlatform: () => true,
  getPlatform: () => 'android',
  Plugins: { SpeechRecognition: nativeSpeechMock, TextToSpeech: {} },
};

const emitNativePartial = (text) => (nativeListeners.partialResults ?? []).forEach((callback) => callback({ matches: [text] }));
const emitNativeState = (status) => (nativeListeners.listeningState ?? []).forEach((callback) => callback({ status }));

// 8.1 — aiNativePopup: true → системный диалог, своего оверлея нет
state.resetState();
check('aiNativePopup по умолчанию true', state.getState().aiNativePopup === true);

received = null;
nativeSpeechMock.startCalls = 0;
nativeCalls.length = 0;

let popupResolve = null;
nativeSpeechMock.startHandler = () => new Promise((resolve) => {
  popupResolve = resolve;
});

const opensBeforePopupMode = overlayOpens();
check('режим A: старт принят', voice.startListening() === true);
await sleep(220);

check('popup: true в параметрах start()', nativeSpeechMock.lastOptions?.popup === true, JSON.stringify(nativeSpeechMock.lastOptions));
check('partialResults: false в параметрах start()', nativeSpeechMock.lastOptions?.partialResults === false);
check('язык распознавания ru-RU', nativeSpeechMock.lastOptions?.language === 'ru-RU', nativeSpeechMock.lastOptions?.language);
check('есть подсказка системного окна', typeof nativeSpeechMock.lastOptions?.prompt === 'string' && nativeSpeechMock.lastOptions.prompt.length > 0);
check('Aero-оверлей не открывался', overlayOpens() === opensBeforePopupMode, String(overlayOpens()));
check('Aero-оверлей скрыт', overlayHidden() === true);
check('подписки partialResults нет (системный режим)', !nativeCalls.includes('add:partialResults'), JSON.stringify(nativeCalls));
check('сессия активна, пока пользователь говорит', voice.isListening() === true);

popupResolve({ matches: ['Поставь таймер на 10 минут'] });
await sleep(80);
await tick();

check('текст системного окна ушёл в ассистента', received?.text === 'Поставь таймер на 10 минут', String(received?.text));
check('fromVoice: true (режим A)', received?.options?.fromVoice === true);
check('после ответа isListening сброшен', voice.isListening() === false);
check('Aero-оверлей так и не открылся', overlayOpens() === opensBeforePopupMode && overlayHidden() === true);

// 8.2 — пользователь закрыл системное окно: тихо, без падения и без ошибки
received = null;
dispatched.length = 0;
nativeSpeechMock.startCalls = 0;
nativeSpeechMock.startHandler = async () => ({ matches: [] });

check('старт с пустым ответом принят', voice.startListening() === true);
await sleep(220);
await tick();

check('пустой ответ окна не уходит в ИИ', received === null, JSON.stringify(received));
check('пустой ответ не даёт ошибку в чате', !dispatched.some((event) => event.type === 'aero:ai-status' && event.detail?.error));
check('isListening сброшен после пустого ответа', voice.isListening() === false);

/* ===== Тест 9: режим B — фоновый Aero-оверлей ===== */

console.log('\nТест 9 — нативный режим B: start() резолвится сразу, оверлей продолжает ждать');

state.setAiSettings({ nativePopup: false });
check('aiNativePopup = false сохранён', state.getState().aiNativePopup === false);

// 9.1 — главный регресс: пустой мгновенный start() НЕ закрывает сессию
received = null;
nativeSpeechMock.startCalls = 0;
nativeCalls.length = 0;
nativeSpeechMock.startHandler = async () => undefined; // как на реальном Android

check('режим B: старт принят', voice.startListening() === true);
await sleep(260);

check('start() вызван с popup: false', nativeSpeechMock.lastOptions?.popup === false, JSON.stringify(nativeSpeechMock.lastOptions));
check('partialResults: true в параметрах start()', nativeSpeechMock.lastOptions?.partialResults === true);
check(
  'removeAllListeners() раньше подписки',
  nativeCalls.indexOf('removeAllListeners') >= 0
    && nativeCalls.indexOf('removeAllListeners') < nativeCalls.indexOf('add:partialResults'),
  JSON.stringify(nativeCalls),
);
check('Aero-оверлей открыт', overlayHidden() === false);
check('оверлей НЕ закрылся сразу после пустого start()', voice.isListening() === true && overlayHidden() === false);

emitNativeState('started'); // игнорируется
emitNativePartial('поставь таймер');
await sleep(80);

check('сессия жива после первого partial', voice.isListening() === true);
check('живой текст виден в оверлее', overlayText().includes('поставь таймер'), overlayText());
check('interim не отправляется в ИИ', received === null);

emitNativeState('stopped');
await sleep(150);
check('после stopped ждём последние слова', voice.isListening() === true && received === null);

emitNativePartial('поставь таймер на десять минут');
await sleep(1100); // 900 мс ожидания после stopped
await tick();

check('финальный текст доехал в askAssistant', received?.text === 'поставь таймер на десять минут', String(received?.text));
check('fromVoice: true (режим B)', received?.options?.fromVoice === true);
check('оверлей закрыт после ответа', overlayHidden() === true);
check('isListening сброшен после ответа', voice.isListening() === false);

// 9.2 — «Готово»: stop() + 450 мс на последний partialResults
received = null;
nativeSpeechMock.startCalls = 0;
nativeCalls.length = 0;
nativeSpeechMock.startHandler = async () => undefined;

voice.startListening();
await sleep(260);
emitNativePartial('какие планы на завтра');
check('«Готово» принято', voice.finishListening() === true);
await sleep(600);
await tick();

check('«Готово» останавливает плагин', nativeCalls.includes('stop'), JSON.stringify(nativeCalls));
check('«Готово» отправляет последний partial', received?.text === 'какие планы на завтра', String(received?.text));
check('isListening сброшен после «Готово»', voice.isListening() === false);

// 9.3 — «Отмена» не отправляет текст и не оставляет микрофон включённым
received = null;
nativeSpeechMock.startCalls = 0;
nativeSpeechMock.startHandler = async () => undefined;

voice.startListening();
await sleep(260);
emitNativePartial('удали всё');
check('«Отмена» сбросила сессию', voice.stopListening() === true);
await sleep(80);

check('«Отмена» не отправляет текст', received === null, JSON.stringify(received));
check('оверлей закрыт после отмены', overlayHidden() === true);
check('isListening сброшен после отмены', voice.isListening() === false);

// 9.4 — ошибка плагина выводится вместе с реальным текстом ошибки
received = null;
dispatched.length = 0;
nativeSpeechMock.startCalls = 0;
nativeSpeechMock.startHandler = async () => {
  throw Object.assign(new Error('AUDIO_CAPTURE_FAILED'), { code: 'audio' });
};

voice.startListening();
await sleep(320);

const pluginError = dispatched.filter((event) => event.type === 'aero:ai-status' && event.detail?.error).at(-1);
check('ошибка плагина показана в чате', /Ошибка микрофона/.test(pluginError?.detail?.text ?? ''), pluginError?.detail?.text);
check('реальный текст ошибки не спрятан', /AUDIO_CAPTURE_FAILED/.test(pluginError?.detail?.text ?? ''), pluginError?.detail?.text);
check('после ошибки микрофон сброшен', voice.isListening() === false);
check('оверлей закрыт после ошибки', overlayHidden() === true);

// 9.5 — автоповтор при занятости движка (busy)
received = null;
nativeSpeechMock.startCalls = 0;
nativeCalls.length = 0;
let busyThrown = false;
nativeSpeechMock.startHandler = async () => {
  if (!busyThrown) {
    busyThrown = true;
    throw Object.assign(new Error('ERROR_RECOGNIZER_BUSY'), { code: 'busy' });
  }
  return undefined;
};

voice.startListening();
await sleep(800);

check('start() вызван дважды (автоповтор)', nativeSpeechMock.startCalls === 2, String(nativeSpeechMock.startCalls));
check('перед повтором вызван stop()', nativeCalls.includes('stop'), JSON.stringify(nativeCalls));
check('после повтора сессия жива', voice.isListening() === true);

emitNativePartial('какой сегодня день');
voice.stopListening();
await sleep(80);
check('после автоповтора отмена не отправляет текст', received === null);

nativeSpeechMock.startHandler = null;
delete globalThis.Capacitor;
check('после теста бэкенд снова web', voice.detectVoiceBackend() === 'web', voice.detectVoiceBackend());

/* ===== Итог ===== */

console.log(`\nИтого: ${passed} успешно, ${failed} провалено`);
if (failed > 0) process.exitCode = 1;


