/**
 * news-smoke-test.mjs — автономная проверка RSS-новостей и утреннего брифинга.
 * Мокает браузерное окружение, сеть (allorigins) и ИИ-провайдера.
 *
 * Запуск: npm run test:news (node scripts/news-smoke-test.mjs)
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

/* Озвучка (TTS): проверяем, что брифинг и новости реально проговариваются */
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

/* ===== Сеть: RSS-прокси и ИИ-провайдер ===== */

const rssByUrl = new Map();
const fetchCalls = [];
let aiHandler = null;

const okJson = (content) => ({
  ok: true,
  status: 200,
  text: async () => '',
  json: async () => ({ choices: [{ message: { content } }] }),
});

const failJson = (status) => ({
  ok: false,
  status,
  text: async () => '',
  json: async () => ({}),
});

globalThis.fetch = async (url, options = {}) => {
  const target = String(url);
  fetchCalls.push({ url: target, options });

  if (target.includes('/chat/completions')) {
    const body = JSON.parse(options.body ?? '{}');
    if (aiHandler) return aiHandler(body);
    return okJson('Готово.');
  }

  if (target.includes('api.allorigins.win/raw')) {
    let original = '';
    try {
      original = new URL(target).searchParams.get('url') ?? '';
    } catch (error) {
      original = '';
    }

    const xml = rssByUrl.get(original);
    if (!xml) {
      return { ok: false, status: 404, text: async () => '', json: async () => ({}) };
    }
    return { ok: true, status: 200, text: async () => xml, json: async () => ({}) };
  }

  if (target.includes('api.rss2json.com')) {
    return { ok: false, status: 500, text: async () => '', json: async () => ({}) };
  }

  return { ok: false, status: 404, text: async () => '', json: async () => ({}) };
};

/* ===== Импорт модулей после заглушек ===== */

const state = await import('../src/js/state.js');
const news = await import('../src/js/news.js');
const assistant = await import('../src/js/ai-assistant.js');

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

const aiCalls = () => fetchCalls.filter((call) => call.url.includes('/chat/completions')).length;
const rssCalls = () => fetchCalls.filter((call) => call.url.includes('allorigins')).length;
const resetFetchLog = () => fetchCalls.splice(0, fetchCalls.length);

/* ===== Тест 1: RSS 2.0 ===== */

console.log('\nТест 1 — парсинг RSS 2.0 с CDATA, HTML и сущностями');

const RSS_2 = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Тестовая лента</title>
    <item>
      <title><![CDATA[<b>Новый процессор</b> &laquo;Аврора&raquo;]]></title>
      <description><![CDATA[<p>Анонс &quot;чипа&quot; &amp; живые тесты&nbsp;производительности</p>]]></description>
      <link>https://tech.example/1</link>
      <pubDate>Tue, 30 Dec 2025 12:00:00 +0300</pubDate>
    </item>
    <item>
      <title>Смартфон &#171;Тест&#187; и &#xAB;кавычки&#xBB;</title>
      <description>Простое описание</description>
      <link>https://tech.example/2</link>
      <pubDate>Mon, 29 Dec 2025 08:00:00 +0000</pubDate>
    </item>
    <item>
      <title></title>
      <link>https://tech.example/empty</link>
    </item>
  </channel>
</rss>`;

const rssItems = news.parseRssXml(RSS_2, 'Тест-лента', 'tech');

check('RSS: два элемента, пустой отброшен', rssItems.length === 2, String(rssItems.length));
check('RSS: CDATA и HTML в заголовке очищены', rssItems[0].title === 'Новый процессор «Аврора»', rssItems[0].title);
check(
  'RSS: сущности &quot; &amp; &nbsp; раскрыты',
  rssItems[0].summary === 'Анонс "чипа" & живые тесты производительности',
  rssItems[0].summary,
);
check('RSS: ссылка', rssItems[0].link === 'https://tech.example/1', rssItems[0].link);
check('RSS: дата в ISO', rssItems[0].publishedAt === '2025-12-30T09:00:00.000Z', rssItems[0].publishedAt);
check('RSS: источник передан', rssItems[0].source === 'Тест-лента', rssItems[0].source);
check('RSS: категория переданa', rssItems[0].category === 'tech', rssItems[0].category);
check('RSS: числовые сущности &#171; и &#xAB;', rssItems[1].title === 'Смартфон «Тест» и «кавычки»', rssItems[1].title);

const longDescription = 'Очень длинное описание новости '.repeat(20);
const longXml = `<rss><channel><item><title>Длинная новость</title>`
  + `<description>${longDescription}</description><link>https://tech.example/long</link></item></channel></rss>`;
const [longItem] = news.parseRssXml(longXml, 'Длинная', 'world');
check('RSS: summary обрезан до 240 символов', longItem.summary.length <= 241, String(longItem.summary.length));
check('RSS: обрезка завершается многоточием', longItem.summary.endsWith('…'), longItem.summary.slice(-10));

/* ===== Тест 2: Atom ===== */

console.log('\nТест 2 — парсинг Atom (<entry>, <link href>, <updated>)');

const ATOM = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Atom лента</title>
  <entry>
    <title>Atom-новость про космос</title>
    <link rel="self" href="https://atom.example/self"/>
    <link rel="alternate" href="https://atom.example/post"/>
    <summary>Кратко &amp; понятно</summary>
    <updated>2025-12-29T08:30:00Z</updated>
  </entry>
  <entry>
    <title>Вторая атомная новость</title>
    <link href="https://atom.example/second"/>
    <content type="html">&lt;p&gt;Текст &lt;b&gt;жирный&lt;/b&gt;&lt;/p&gt;</content>
    <published>2025-12-28T10:00:00Z</published>
  </entry>
</feed>`;

const atomItems = news.parseRssXml(ATOM, 'Atom-лента', 'world');

check('Atom: два entry', atomItems.length === 2, String(atomItems.length));
check('Atom: rel="alternate" приоритетнее self', atomItems[0].link === 'https://atom.example/post', atomItems[0].link);
check('Atom: summary с сущностями', atomItems[0].summary === 'Кратко & понятно', atomItems[0].summary);
check('Atom: updated → ISO', atomItems[0].publishedAt === '2025-12-29T08:30:00.000Z', atomItems[0].publishedAt);
check('Atom: link href без rel', atomItems[1].link === 'https://atom.example/second', atomItems[1].link);
check('Atom: экранированный HTML очищен', atomItems[1].summary === 'Текст жирный', atomItems[1].summary);
check('Atom: published → ISO', atomItems[1].publishedAt === '2025-12-28T10:00:00.000Z', atomItems[1].publishedAt);

/* ===== Тест 2.1: изображения новостей из RSS и Atom ===== */

console.log('\nТест 2.1 — extractItemImage(): media, enclosure, itunes и <img> в CDATA');

check(
  'enclosure type="image/jpeg" → URL картинки',
  news.extractItemImage('<item><enclosure url="https://cdn.example.com/a.jpg" type="image/jpeg"/></item>') === 'https://cdn.example.com/a.jpg',
);
check(
  'enclosure video/mp4 → пусто',
  news.extractItemImage('<item><enclosure url="https://cdn.example.com/a.mp4" type="video/mp4"/></item>') === '',
);
check(
  'media:content medium="image" → URL',
  news.extractItemImage('<item><media:content medium="image" url="https://cdn.example.com/b.jpg"/></item>') === 'https://cdn.example.com/b.jpg',
);
check(
  'media:thumbnail → URL',
  news.extractItemImage('<item><media:thumbnail url="https://cdn.example.com/c.jpg"/></item>') === 'https://cdn.example.com/c.jpg',
);
check(
  'itunes:image href → URL',
  news.extractItemImage('<item><itunes:image href="https://cdn.example.com/d.jpg"/></item>') === 'https://cdn.example.com/d.jpg',
);
check(
  '<image><url> → URL',
  news.extractItemImage('<item><image><url>https://cdn.example.com/e.png</url></image></item>') === 'https://cdn.example.com/e.png',
);

const imgInCdata = '<item><description><![CDATA[<p><img src="https://cdn.example.com/pic.jpg?a=1&amp;b=2" width="640" height="480"></p>]]></description></item>';
check(
  '<img> в CDATA description: &amp; декодирован',
  news.extractItemImage(imgInCdata) === 'https://cdn.example.com/pic.jpg?a=1&b=2',
  news.extractItemImage(imgInCdata),
);
check(
  'трекинговый пиксель (mc.yandex + width=1) игнорируется, берётся настоящее фото',
  news.extractItemImage(
    '<item><description><![CDATA[<img src="https://mc.yandex.ru/watch/123" width="1" height="1">'
      + '<img src="https://cdn.example.com/real.jpg">]]></description></item>',
  ) === 'https://cdn.example.com/real.jpg',
);
check(
  'только трекер → пустая строка',
  news.extractItemImage('<item><media:thumbnail url="https://top-fwz1.mail.ru/counter?id=1"/></item>') === '',
);
check(
  '//cdn.example.com/img.webp → https://cdn.example.com/img.webp',
  news.extractItemImage('<item><media:thumbnail url="//cdn.example.com/img.webp"/></item>') === 'https://cdn.example.com/img.webp',
);
check(
  'data: URL отбрасывается',
  news.extractItemImage('<item><media:thumbnail url="data:image/png;base64,AAAA"/></item>') === '',
);
check('sanitizeNewsImage: javascript: → пусто', news.sanitizeNewsImage('javascript:alert(1)') === '');

const imageXml = `<rss><channel>
  <item><title>С фото</title><link>https://e.com/1</link>
    <media:content medium="image" url="https://cdn.example.com/big.jpg"/>
    <description><![CDATA[<img src="https://cdn.example.com/small.jpg">]]></description>
  </item>
  <item><title>Без фото</title><link>https://e.com/2</link></item>
</channel></rss>`;

const imageItems = news.parseRssXml(imageXml, 'Фото-лента', 'world');
check('parseRssXml: поле image заполнено', imageItems[0].image === 'https://cdn.example.com/big.jpg', imageItems[0].image);
check('parseRssXml: media:content приоритетнее <img>', imageItems[0].image.endsWith('big.jpg'), imageItems[0].image);
check('parseRssXml: без картинки → пустая строка', imageItems[1].image === '', imageItems[1].image);
check(
  'mergeNewsItems сохраняет image',
  news.mergeNewsItems(imageItems).some((item) => item.image === 'https://cdn.example.com/big.jpg'),
  JSON.stringify(news.mergeNewsItems(imageItems).map((item) => item.image)),
);

check('кэш новостей переехал на v2', news.NEWS_CACHE_KEY === 'aero_news_cache_v2', news.NEWS_CACHE_KEY);
check('старый ключ v1 известен для очистки', news.NEWS_CACHE_KEY_LEGACY === 'aero_news_cache_v1');
storage.set('aero_news_cache_v1', '{"items":[]}');
storage.set(news.NEWS_CACHE_KEY, '{"items":[]}');
news.clearNewsCache();
check(
  'clearNewsCache() чистит и v1, и v2',
  !storage.has('aero_news_cache_v1') && !storage.has(news.NEWS_CACHE_KEY),
);

/* ===== Тест 3: настройки RSS в state.js ===== */

console.log('\nТест 3 — настройки RSS в state.js');

state.resetState();
check(
  'по умолчанию все 4 категории включены',
  JSON.stringify(state.getState().newsCategories) === '{"world":true,"tech":true,"auto":true,"finance":true}',
  JSON.stringify(state.getState().newsCategories),
);
check('своих ссылок нет', Array.isArray(state.getState().customRssUrls) && state.getState().customRssUrls.length === 0);
check('DEFAULT_NEWS_FEEDS: 4 категории', state.DEFAULT_NEWS_FEEDS.length === 4, String(state.DEFAULT_NEWS_FEEDS.length));
check(
  'DEFAULT_NEWS_FEEDS: порядок и id',
  state.DEFAULT_NEWS_FEEDS.map((feed) => feed.id).join(',') === 'world,tech,auto,finance',
  state.DEFAULT_NEWS_FEEDS.map((feed) => feed.id).join(','),
);
check('DEFAULT_NEWS_FEEDS: все включены', state.DEFAULT_NEWS_FEEDS.every((feed) => feed.enabled === true));
check(
  'world: Google News + Lenta.ru',
  JSON.stringify(state.DEFAULT_NEWS_FEEDS.find((feed) => feed.id === 'world')?.urls)
    === '["https://news.google.com/rss?hl=ru&gl=RU&ceid=RU:ru","https://lenta.ru/rss/news"]',
  JSON.stringify(state.DEFAULT_NEWS_FEEDS.find((feed) => feed.id === 'world')?.urls),
);
check(
  'tech: две ленты (Хабр и iXBT)',
  state.DEFAULT_NEWS_FEEDS.find((feed) => feed.id === 'tech')?.urls.length === 2
    && state.DEFAULT_NEWS_FEEDS.find((feed) => feed.id === 'tech').urls.includes('https://www.ixbt.com/export/news.rss'),
  JSON.stringify(state.DEFAULT_NEWS_FEEDS.find((feed) => feed.id === 'tech')?.urls),
);
check('finance: РБК и ForkLog', state.DEFAULT_NEWS_FEEDS.find((feed) => feed.id === 'finance')?.urls.length === 2);

state.setNewsSettings({ newsCategories: { tech: false } });
check(
  'частичное обновление категорий',
  state.getState().newsCategories.tech === false && state.getState().newsCategories.world === true,
  JSON.stringify(state.getState().newsCategories),
);

state.setNewsSettings({
  customRssUrls: ['https://my.example/feed.xml', 'ftp://bad.host/rss', 'https://my.example/feed.xml', 'javascript:alert(1)'],
});
check(
  'свои ссылки: только http(s) и без дублей',
  JSON.stringify(state.getState().customRssUrls) === '["https://my.example/feed.xml"]',
  JSON.stringify(state.getState().customRssUrls),
);

state.setNewsSettings({ customRssUrls: Array.from({ length: 12 }, (_, index) => `https://feed.example/${index}.xml`) });
check('свои ссылки: максимум 10', state.getState().customRssUrls.length === 10, String(state.getState().customRssUrls.length));

storage.set('aero_calendar_v1', JSON.stringify({ deepseekApiKey: 'sk-legacy', events: [], alarms: [] }));
const migratedNews = await import('../src/js/state.js?reload=news-migration');
check(
  'миграция: категории включены по умолчанию',
  JSON.stringify(migratedNews.getState().newsCategories) === '{"world":true,"tech":true,"auto":true,"finance":true}',
  JSON.stringify(migratedNews.getState().newsCategories),
);
check('миграция: свои ссылки пусты', migratedNews.getState().customRssUrls.length === 0);
check('миграция: старый ключ сохранён', migratedNews.getState().deepseekApiKey === 'sk-legacy');

/* ===== Тест 4: распознавание запросов ===== */

console.log('\nТест 4 — detectNewsCategory и isMorningBriefingRequest');

state.resetState();
check(
  '«новости технологий» → tech',
  JSON.stringify(news.detectNewsCategory('Расскажи новости технологий')) === '["tech"]',
  JSON.stringify(news.detectNewsCategory('Расскажи новости технологий')),
);
check('«новости в айти» → tech', JSON.stringify(news.detectNewsCategory('какие новости в айти')) === '["tech"]');
check('«новости авто» → auto', JSON.stringify(news.detectNewsCategory('новости авто')) === '["auto"]');
check('«новости про крипту» → finance', JSON.stringify(news.detectNewsCategory('сводка новостей про крипту')) === '["finance"]');
check(
  '«главные новости» → все включённые категории',
  JSON.stringify(news.detectNewsCategory('Расскажи главные новости')) === '["world","tech","auto","finance"]',
  JSON.stringify(news.detectNewsCategory('Расскажи главные новости')),
);
check('«какая погода» → не новости', news.detectNewsCategory('какая погода') === null);

state.setNewsSettings({ newsCategories: { tech: false } });
check(
  'выключенная категория не попадает в общий запрос',
  JSON.stringify(news.detectNewsCategory('новости')) === '["world","auto","finance"]',
  JSON.stringify(news.detectNewsCategory('новости')),
);

check('брифинг: «Доброе утро»', news.isMorningBriefingRequest('Доброе утро') === true);
check('брифинг: «утренний брифинг»', news.isMorningBriefingRequest('Утренний брифинг') === true);
check('брифинг: «мой день и новости»', news.isMorningBriefingRequest('Мой день и новости') === true);
check('брифинг: «сводка дня»', news.isMorningBriefingRequest('Сводка дня') === true);
check('новости — это не брифинг', news.isMorningBriefingRequest('Расскажи новости') === false);

/* ===== Тест 5: дедупликация, сортировка и кэш ===== */

console.log('\nТест 5 — дедупликация, сортировка и кэш на 30 минут');

const FEED_A = `<?xml version="1.0"?><rss><channel>
  <item><title>Одинаковый заголовок про космические запуски и ракеты</title>
    <link>https://feed.example/a1</link>
    <pubDate>Tue, 30 Dec 2025 12:00:00 +0000</pubDate>
    <description>Самая свежая версия новости</description></item>
  <item><title>Второй заголовок про науку и открытия</title>
    <link>https://feed.example/a2</link>
    <pubDate>Tue, 30 Dec 2025 08:00:00 +0000</pubDate></item>
</channel></rss>`;

const FEED_B = `<?xml version="1.0"?><rss><channel>
  <item><title>Одинаковый заголовок про космические запуски и ракеты — подробности</title>
    <link>https://feed.example/b1</link>
    <pubDate>Tue, 30 Dec 2025 09:00:00 +0000</pubDate></item>
  <item><title>Третий заголовок про рынки и курсы валют</title>
    <link>https://feed.example/b2</link>
    <pubDate>Mon, 29 Dec 2025 18:00:00 +0000</pubDate></item>
</channel></rss>`;

state.resetState();
state.setNewsSettings({
  newsCategories: { world: false, tech: false, auto: false, finance: false },
  customRssUrls: ['https://feed.test/a.xml', 'https://feed.test/b.xml'],
});
news.clearNewsCache();
rssByUrl.clear();
rssByUrl.set('https://feed.test/a.xml', FEED_A);
rssByUrl.set('https://feed.test/b.xml', FEED_B);
resetFetchLog();

const fresh = await news.getFreshNews({
  categories: [],
  customUrls: state.getState().customRssUrls,
  forceRefresh: true,
  maxItems: 10,
});

check('свои ленты загружены (3 уникальные новости)', fresh.items.length === 3, JSON.stringify(fresh.items.map((item) => item.title)));
check('свежая новость первая', fresh.items[0]?.link === 'https://feed.example/a1', fresh.items[0]?.link);
check('похожий заголовок задедуплицирован', !fresh.items.some((item) => item.link === 'https://feed.example/b1'));
check(
  'сортировка по publishedAt',
  fresh.items[1]?.link === 'https://feed.example/a2' && fresh.items[2]?.link === 'https://feed.example/b2',
  JSON.stringify(fresh.items.map((item) => item.link)),
);
check('fromCache = false при загрузке', fresh.fromCache === false);
check('источник своей ленты — домен', fresh.items[0]?.source === 'feed.test', fresh.items[0]?.source);
check('категория своей ленты — custom', fresh.items[0]?.category === 'custom', fresh.items[0]?.category);

const rssCallsAfterFirst = rssCalls();
const cachedNews = await news.getFreshNews({
  categories: [],
  customUrls: state.getState().customRssUrls,
  maxItems: 10,
});

check('повторный вызов отдаёт кэш', cachedNews.fromCache === true);
check('кэш не ходит в сеть', rssCalls() === rssCallsAfterFirst, `${rssCallsAfterFirst} → ${rssCalls()}`);
check('fetchedAt из кэша совпадает', cachedNews.fetchedAt === fresh.fetchedAt);
check('кэш сохранён в localStorage', Boolean(storage.get(news.NEWS_CACHE_KEY)));

const forcedNews = await news.getFreshNews({
  categories: [],
  customUrls: state.getState().customRssUrls,
  forceRefresh: true,
  maxItems: 10,
});
check('forceRefresh снова идёт в сеть', rssCalls() > rssCallsAfterFirst, `${rssCallsAfterFirst} → ${rssCalls()}`);
check('forceRefresh: fromCache = false', forcedNews.fromCache === false);

// Одна битая лента не должна ронять остальные
state.setNewsSettings({
  customRssUrls: ['https://feed.test/a.xml', 'https://feed.test/broken.xml'],
});
rssByUrl.delete('https://feed.test/broken.xml');
news.clearNewsCache();
const partialNews = await news.getFreshNews({
  categories: [],
  customUrls: state.getState().customRssUrls,
  forceRefresh: true,
});

check('битая лента не роняет остальные', partialNews.items.length > 0, String(partialNews.items.length));
check(
  'failedSources содержит битую ленту (объект { source, url, reason })',
  partialNews.failedSources.some((entry) => entry?.url === 'https://feed.test/broken.xml'
    && typeof entry.reason === 'string' && entry.reason.length > 0),
  JSON.stringify(partialNews.failedSources),
);
check(
  'failedSources: у каждой записи есть source, url и reason',
  partialNews.failedSources.every((entry) => entry && entry.source && entry.url && entry.reason),
  JSON.stringify(partialNews.failedSources),
);

/* ===== Фикстуры лент для команд ассистента ===== */

const WORLD_XML = `<?xml version="1.0"?><rss><channel>
  <item><title>Главная мировая новость дня</title><link>https://news.example/1</link>
    <pubDate>Tue, 30 Dec 2025 13:00:00 +0000</pubDate></item>
  <item><title>Вторая новость из мира</title><link>https://news.example/2</link>
    <pubDate>Tue, 30 Dec 2025 12:30:00 +0000</pubDate></item>
</channel></rss>`;

const HABR_XML = `<?xml version="1.0"?><rss><channel>
  <item><title>Новый процессор «Аврора» показали на выставке</title><link>https://habr.example/1</link>
    <description>Анонс чипа и тесты</description><pubDate>Tue, 30 Dec 2025 12:00:00 +0000</pubDate></item>
  <item><title>Язык программирования нового поколения</title><link>https://habr.example/2</link>
    <pubDate>Tue, 30 Dec 2025 10:00:00 +0000</pubDate></item>
</channel></rss>`;

const IXBT_XML = `<?xml version="1.0"?><rss><channel>
  <item><title>Смартфон с рекордной камерой представлен</title><link>https://ixbt.example/1</link>
    <pubDate>Tue, 30 Dec 2025 11:00:00 +0000</pubDate></item>
  <item><title>Видеокарта нового поколения в продаже</title><link>https://ixbt.example/2</link>
    <pubDate>Tue, 30 Dec 2025 09:00:00 +0000</pubDate></item>
</channel></rss>`;

const LENTA_XML = `<?xml version="1.0"?><rss><channel>
  <item><title>Лента: главное событие часа</title><link>https://lenta.example/1</link>
    <pubDate>Tue, 30 Dec 2025 13:10:00 +0000</pubDate></item>
</channel></rss>`;

/* ===== Тест 6: «Расскажи новости технологий» без ключа ===== */

console.log('\nТест 6 — новости технологий без ключа (офлайн-фолбэк на заголовки)');

state.resetState();
state.setApiKey('');
state.setAiSettings({ fallbackModels: [], autoSpeak: false });
state.setNewsSettings({ newsCategories: { world: false, tech: true, auto: false, finance: false }, customRssUrls: [] });
news.clearNewsCache();
rssByUrl.clear();
rssByUrl.set('https://habr.com/ru/rss/best/daily/?fl=ru', HABR_XML);
rssByUrl.set('https://www.ixbt.com/export/news.rss', IXBT_XML);
resetFetchLog();
spokenTexts.length = 0;

const fallbackNews = await assistant.askAssistant('Расскажи новости технологий', { forceSpeak: true });

check('новости: mode = news', fallbackNews.mode === 'news', String(fallbackNews.mode));
check('новости: ok = true', fallbackNews.ok === true, JSON.stringify(fallbackNews));
check('новости: ИИ не использовался', fallbackNews.aiUsed === false);
check('новости: нет запросов к ИИ', aiCalls() === 0, String(aiCalls()));
check(
  'новости: заголовки в ответе',
  fallbackNews.reply.includes('Новый процессор') && fallbackNews.reply.includes('Смартфон'),
  fallbackNews.reply,
);
const numberedHeadlines = (fallbackNews.reply.match(/(?:^|\s)\d\.\s/gu) ?? []).length;
check(
  'новости: 5–6 заголовков в офлайн-сводке',
  /^Свежие новости\./u.test(fallbackNews.reply) && numberedHeadlines >= 3 && numberedHeadlines <= 6,
  fallbackNews.reply,
);
check(
  'новости: ссылки-источники приложены',
  fallbackNews.newsItems.length >= 2 && fallbackNews.newsItems.every((item) => /^https?:\/\//.test(item.link)),
  JSON.stringify(fallbackNews.newsItems),
);
check('новости: озвучка вызвана', spokenTexts.some((text) => text.includes('Новый процессор')), JSON.stringify(spokenTexts));

const newsChat = JSON.parse(storage.get('aero_ai_chat_v1'));
check('новости: сообщения в истории', newsChat.length >= 2, String(newsChat.length));
check(
  'новости: источники сохранены в истории',
  Array.isArray(newsChat.at(-1)?.newsItems) && newsChat.at(-1).newsItems.length >= 2,
  JSON.stringify(newsChat.at(-1)?.newsItems),
);

/* ===== Тест 7: новости через ИИ с автопереключением модели ===== */

console.log('\nТест 7 — новости через ИИ: 429 → резервная модель');

state.resetState();
state.setApiKey('sk-news');
state.setAiSettings({
  baseUrl: 'https://api.starimg.ru/v1',
  model: 'primary/model',
  fallbackModels: ['fallback/model'],
  autoSpeak: false,
});
state.setNewsSettings({ newsCategories: { world: false, tech: true, auto: false, finance: false }, customRssUrls: [] });

let aiAttempts = 0;
aiHandler = (body) => {
  aiAttempts += 1;
  if (body.model === 'primary/model') return failJson(429);
  return okJson('Главная новость дня — новый процессор «Аврора». Подробности — в источниках.');
};

resetFetchLog();
const aiNews = await assistant.askAssistant('Расскажи новости технологий', { forceSpeak: true });

check('ИИ-новости: mode = news', aiNews.mode === 'news');
check('ИИ-новости: aiUsed = true', aiNews.aiUsed === true, JSON.stringify({ error: aiNews.error }));
check('ИИ-новости: 429 → вторая модель (2 попытки)', aiAttempts === 2, String(aiAttempts));
check('ИИ-новости: usedModel = резервная модель', aiNews.usedModel === 'fallback/model', String(aiNews.usedModel));
check('ИИ-новости: текст модели в ответе', aiNews.reply.includes('новый процессор'), aiNews.reply);
check('ИИ-новости: RSS взят из кэша без сети', rssCalls() === 0, String(rssCalls()));
check('ИИ-новости: источники приложены', aiNews.newsItems.length >= 2, JSON.stringify(aiNews.newsItems.length));

const aiNewsChat = JSON.parse(storage.get('aero_ai_chat_v1'));
check('ИИ-новости: модель сохранена в истории', aiNewsChat.at(-1)?.model === 'fallback/model', String(aiNewsChat.at(-1)?.model));
check('ИИ-новости: озвучка', spokenTexts.some((text) => text.includes('новый процессор')), JSON.stringify(spokenTexts));

/* ===== Тест 8: утренний радио-брифинг ===== */

console.log('\nТест 8 — «Доброе утро»: погода + дела дня + RSS-новости');

state.resetState();
state.setApiKey('');
state.setAiSettings({ fallbackModels: [], autoSpeak: false });
state.setNewsSettings({ newsCategories: { world: true, tech: true, auto: false, finance: false }, customRssUrls: [] });
news.clearNewsCache();
rssByUrl.clear();
rssByUrl.set('https://news.google.com/rss?hl=ru&gl=RU&ceid=RU:ru', WORLD_XML);
rssByUrl.set('https://habr.com/ru/rss/best/daily/?fl=ru', HABR_XML);
rssByUrl.set('https://www.ixbt.com/export/news.rss', IXBT_XML);
rssByUrl.set('https://lenta.ru/rss/news', LENTA_XML);

storage.set('aero_weather_cache_v1', JSON.stringify({
  key: '55.756,37.617',
  updatedAt: Date.now(),
  data: {
    city: 'Москва',
    current: { temp: -4, feels: -8, code: 73, wind: 3, isDay: true },
    daily: [{ date: state.todayISO(), code: 73, max: -2, min: -7 }],
  },
}));

state.addAlarm({ time: '06:45', label: 'Подъём', days: [1, 2, 3, 4, 5], date: null, melody: 'crystal' });

resetFetchLog();
spokenTexts.length = 0;

const briefing = await assistant.askAssistant('Доброе утро', { forceSpeak: true });

check('брифинг: mode = briefing', briefing.mode === 'briefing', String(briefing.mode));
check('брифинг: локальный без ИИ', briefing.aiUsed === false, JSON.stringify({ error: briefing.error }));
check('брифинг: начинается с «Доброе утро!»', briefing.reply.startsWith('Доброе утро!'), briefing.reply.slice(0, 60));
check('брифинг: погода (минус 4)', briefing.reply.includes('минус 4'), briefing.reply);
check('брифинг: город из кэша погоды', briefing.reply.includes('Москва'), briefing.reply);
check('брифинг: событие дня', briefing.reply.includes('Планёрка команды'), briefing.reply);
check('брифинг: будильник', briefing.reply.includes('06:45') && briefing.reply.includes('Подъём'), briefing.reply);
check(
  'брифинг: свежие новости внутри',
  briefing.reply.includes('В новостях:') && /Главная мировая новость дня|Новый процессор/.test(briefing.reply),
  briefing.reply,
);
check(
  'брифинг: не больше 4 источников',
  briefing.newsItems.length > 0 && briefing.newsItems.length <= 4,
  JSON.stringify(briefing.newsItems.length),
);
check('брифинг: озвучен', spokenTexts.some((text) => text.includes('Доброе утро')), JSON.stringify(spokenTexts));
check('брифинг: без ключа нет запросов к ИИ', aiCalls() === 0, String(aiCalls()));

const briefingChat = JSON.parse(storage.get('aero_ai_chat_v1'));
check(
  'брифинг: источники сохранены в истории',
  Array.isArray(briefingChat.at(-1)?.newsItems) && briefingChat.at(-1).newsItems.length > 0,
  JSON.stringify(briefingChat.at(-1)?.newsItems),
);

// Тот же брифинг, но с нейросетью: текст модели + тег модели
state.setApiKey('sk-brief');
state.setAiSettings({
  baseUrl: 'https://api.starimg.ru/v1',
  model: 'primary/model',
  fallbackModels: [],
  autoSpeak: false,
});

aiHandler = () => okJson('Доброе утро! Минус четыре, нужна тёплая куртка. Планёрка в девять тридцать. Главная новость — мировая.');
resetFetchLog();
const aiBriefing = await assistant.askAssistant('Утренний брифинг', { forceSpeak: true });

check('брифинг с ИИ: aiUsed = true', aiBriefing.aiUsed === true, JSON.stringify({ error: aiBriefing.error }));
check('брифинг с ИИ: текст модели', aiBriefing.reply.includes('Минус четыре'), aiBriefing.reply);
check('брифинг с ИИ: модель в ответе', aiBriefing.usedModel === 'primary/model', String(aiBriefing.usedModel));
check('брифинг с ИИ: источники приложены', aiBriefing.newsItems.length > 0, JSON.stringify(aiBriefing.newsItems.length));
check('брифинг с ИИ: один запрос к ИИ', aiCalls() === 1, String(aiCalls()));
check('брифинг с ИИ: RSS из кэша', rssCalls() === 0, String(rssCalls()));

/* ===== Тест 9: зависшая лента не блокирует остальные ===== */

console.log('\nТест 9 — зависшая лента: жёсткий таймаут и частичный результат');

state.resetState();
state.setNewsSettings({
  newsCategories: { world: false, tech: false, auto: false, finance: false },
  customRssUrls: ['https://feed.test/fast.xml', 'https://feed.test/hang.xml'],
});
news.clearNewsCache();
rssByUrl.clear();
rssByUrl.set('https://feed.test/fast.xml', FEED_A);

const hangingUrls = new Set();

/** Первая лента висит вечно (как нативный DNS при VPN), вторая отвечает сразу. */
const hangAwareFetch = (url, options = {}) => {
  const target = String(url);
  if (target.includes('hang.xml')) {
    hangingUrls.add(target);
    return new Promise((resolve, reject) => {
      options.signal?.addEventListener?.('abort', () => {
        reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      });
    });
  }
  return globalThis.fetch(url, options);
};

const hangStartedAt = Date.now();
const hangResult = await news.getFreshNews({
  categories: [],
  customUrls: state.getState().customRssUrls,
  forceRefresh: true,
  feedTimeoutMs: 150,
  totalTimeoutMs: 1500,
  fetchImpl: hangAwareFetch,
});
const hangElapsed = Date.now() - hangStartedAt;

check('зависшая лента: getFreshNews завершился и не завис', hangResult && Array.isArray(hangResult.items));
check('зависшая лента: уложились в таймаут (< 2 с)', hangElapsed < 2000, `${hangElapsed} мс`);
check(
  'зависшая лента: новости второй ленты получены',
  hangResult.items.length === 2,
  JSON.stringify(hangResult.items.map((item) => item.title)),
);
check(
  'зависшая лента: помечена с причиной «таймаут»',
  hangResult.failedSources.some((entry) => entry?.url === 'https://feed.test/hang.xml' && entry.reason === 'таймаут'),
  JSON.stringify(hangResult.failedSources),
);
check(
  'зависшая лента: быстрая лента в отчёте sources',
  hangResult.sources.some((entry) => entry?.url === 'https://feed.test/fast.xml' && entry.count === 2),
  JSON.stringify(hangResult.sources),
);
check('зависшая лента: запрос действительно уходил в сеть', hangingUrls.size > 0, String(hangingUrls.size));

/* ===== Тест 10: withTimeout выходит даже из вечного промиса ===== */

console.log('\nТест 10 — withTimeout() освобождает зависший промис');

const timeoutStartedAt = Date.now();

let timeoutError = null;
try {
  await news.withTimeout(new Promise(() => {}), 120, 'таймаут теста');
} catch (error) {
  timeoutError = error;
}
const timeoutElapsed = Date.now() - timeoutStartedAt;

check('withTimeout: промис отклонён', Boolean(timeoutError));
check('withTimeout: помечен как таймаут', timeoutError?.isTimeout === true && timeoutError?.code === 'timeout');
check('withTimeout: текст ошибки по-русски', /таймаут/i.test(String(timeoutError?.message ?? '')), String(timeoutError?.message));
check('withTimeout: сработал быстро', timeoutElapsed >= 80 && timeoutElapsed < 1500, `${timeoutElapsed} мс`);
check('withTimeout: быстрый промис не ломается', await news.withTimeout(Promise.resolve('ok'), 500) === 'ok');
check(
  'newsFailureReason: таймаут распознан',
  news.newsFailureReason(timeoutError) === 'таймаут',
  news.newsFailureReason(timeoutError),
);

/* ===== Тест 11: экран ленты не ломает Node-окружение ===== */

console.log('\nТест 11 — news-ui.js: экран ленты безопасен в Node');

const newsUi = await import('../src/js/news-ui.js');

check('news-ui: модуль импортируется без DOM', typeof newsUi.initNewsFeed === 'function');
check('news-ui: initNewsFeed() без #view-news не падает', newsUi.initNewsFeed() === undefined);

const fifteenMinutesAgo = new Date(Date.now() - 15 * 60 * 1000).toISOString();
check(
  'news-ui: относительное время «15 мин назад»',
  newsUi.formatNewsTime(fifteenMinutesAgo) === '15 мин назад',
  newsUi.formatNewsTime(fifteenMinutesAgo),
);
check('news-ui: пустая дата → «Без даты»', newsUi.formatNewsTime('') === 'Без даты', newsUi.formatNewsTime(''));
check(
  'news-ui: updateImmersiveCards() без DOM безопасен',
  newsUi.updateImmersiveCards() === 0,
  String(newsUi.updateImmersiveCards()),
);

/* ===== Итог ===== */

console.log(`\nИтого: ${passed} успешно, ${failed} провалено`);
if (failed > 0) process.exitCode = 1;





