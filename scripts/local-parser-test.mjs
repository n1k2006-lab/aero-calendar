/**
 * local-parser-test.mjs — автономная проверка офлайн-парсера команд (Часть 1).
 * Без браузера и без сети: чистые функции local-parser.js на фиксированном «сейчас».
 *
 * Запуск: npm run test:local (node scripts/local-parser-test.mjs)
 */

import { normalizeRussianText, parseLocalCommand } from '../src/js/local-parser.js';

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

/* ===== Фиксированный контекст: 30 декабря 2026, 10:00 ===== */

const NOW = new Date(2026, 11, 30, 10, 0, 0);

function pad(value) {
  return String(value).padStart(2, '0');
}

function isoOf(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function isoOffset(days) {
  const date = new Date(NOW.getTime());
  date.setDate(date.getDate() + days);
  return isoOf(date);
}

function weekdayISO(dayNumber) {
  const current = ((NOW.getDay() + 6) % 7) + 1;
  let diff = (dayNumber - current + 7) % 7;
  if (diff === 0) diff = 7;
  return isoOffset(diff);
}

const today = isoOffset(0);
const tomorrow = isoOffset(1);
const afterTomorrow = isoOffset(2);

const context = {
  now: NOW,
  events: [
    { id: 'e1', title: 'Планёрка команды', date: today, time: '09:30', type: 'event', completed: false },
    { id: 'e2', title: 'Позвонить по работе', date: today, time: '18:00', type: 'reminder', completed: false },
    { id: 'e3', title: 'Страховка', date: tomorrow, time: '10:00', type: 'event', completed: false },
    { id: 'e4', title: 'Встреча с врачом', date: afterTomorrow, time: '12:00', type: 'event', completed: false },
  ],
  alarms: [
    { id: 'a1', time: '06:45', label: 'Подъём', days: [1, 2, 3, 4, 5], enabled: true, date: null },
  ],
  weather: {
    city: 'Москва',
    current: { temp: -4, feels: -8, code: 73, wind: 3, isDay: true },
    daily: [
      { date: today, code: 73, max: -2, min: -7 },
      { date: tomorrow, code: 3, max: -1, min: -6 },
    ],
  },
  cityName: 'Москва',
};

const parse = (text, overrides = {}) => parseLocalCommand(text, { ...context, ...overrides });

function actionOf(result) {
  return result?.actions?.[0] ?? null;
}

/* ===== 1. Нормализация числительных и служебных фраз ===== */

console.log('\nТест 1 — нормализация русской речи');

check('«двадцать пять» → 25', normalizeRussianText('двадцать пять минут').includes('25 минут'));
check('«полчаса» → 30 минут', normalizeRussianText('полчаса').includes('30 минут'));
check('«пол часа» → 30 минут', normalizeRussianText('пол часа').includes('30 минут'));
check('«полтора часа» → 90 минут', normalizeRussianText('полтора часа').includes('90 минут'));
check('«четверть часа» → 15 минут', normalizeRussianText('четверть часа').includes('15 минут'));
check('«минутку» → 1 минута', normalizeRussianText('минутку').includes('1 минута'));
check('одиночный «час» → 1 час', normalizeRussianText('через час').includes('через 1 час'));
check('«полвосьмого» → 7 30', normalizeRussianText('полвосьмого').includes('7 30'));
check('«без пятнадцати восемь» → 07:45', normalizeRussianText('без пятнадцати восемь').includes('07:45'));
check('«в полночь» → 00:00', normalizeRussianText('в полночь').includes('00:00'));
check('«в полдень» → 12:00', normalizeRussianText('в полдень').includes('12:00'));
check('регистр и дефисы: «Пол-Девятого»', normalizeRussianText('Пол-Девятого').includes('8 30'));

/* ===== 2. Таймеры ===== */

console.log('\nТест 2 — set_timer');

const timer1 = parse('поставь таймер на 15 минут');
check('таймер: intent set_timer', timer1.intent === 'set_timer', JSON.stringify(timer1));
check('таймер: 900 секунд', actionOf(timer1)?.data?.seconds === 900, JSON.stringify(actionOf(timer1)));
check('таймер: подпись по умолчанию', actionOf(timer1)?.data?.label === 'Таймер', actionOf(timer1)?.data?.label);

const timer2 = parse('поставь таймер на пятнадцать минут чай');
check('таймер словами: 900 секунд', actionOf(timer2)?.data?.seconds === 900, JSON.stringify(actionOf(timer2)));
check('таймер словами: подпись «Чай»', actionOf(timer2)?.data?.label === 'Чай', actionOf(timer2)?.data?.label);
check('таймер словами: ответ для озвучки', timer2.reply === 'Таймер на 15 минут запущен: Чай.', timer2.reply);

const timer3 = parse('таймер на 15');
check('«таймер на 15» → 900 секунд (минуты)', actionOf(timer3)?.data?.seconds === 900, JSON.stringify(actionOf(timer3)));

const timer4 = parse('засеки полчаса');
check('«засеки полчаса» → 1800 секунд', actionOf(timer4)?.data?.seconds === 1800, JSON.stringify(actionOf(timer4)));

const timer5 = parse('засеки полтора часа');
check('«засеки полтора часа» → 5400 секунд', actionOf(timer5)?.data?.seconds === 5400, JSON.stringify(actionOf(timer5)));

const timer6 = parse('засеки четверть часа');
check('«засеки четверть часа» → 900 секунд', actionOf(timer6)?.data?.seconds === 900, JSON.stringify(actionOf(timer6)));

const timer7 = parse('через 1 час 10 минут духовка');
check('«через 1 час 10 минут» → 4200 секунд', actionOf(timer7)?.data?.seconds === 4200, JSON.stringify(actionOf(timer7)));
check('«через 1 час 10 минут»: подпись «Духовка»', actionOf(timer7)?.data?.label === 'Духовка', actionOf(timer7)?.data?.label);

const timer8 = parse('напомни через 5 минут кофе');
check('«напомни через 5 минут» → 300 секунд', actionOf(timer8)?.data?.seconds === 300, JSON.stringify(actionOf(timer8)));
check('«напомни через 5 минут»: подпись «Кофе»', actionOf(timer8)?.data?.label === 'Кофе', actionOf(timer8)?.data?.label);

const timer9 = parse('поставь таймер на двадцать пять минут');
check('«двадцать пять минут» → 1500 секунд', actionOf(timer9)?.data?.seconds === 1500, JSON.stringify(actionOf(timer9)));

const timer10 = parse('таймер на 30 секунд');
check('«таймер на 30 секунд» → 30 секунд', actionOf(timer10)?.data?.seconds === 30, JSON.stringify(actionOf(timer10)));

const timer11 = parse('поставь таймер на 100500 часов');
check('слишком долгий таймер не перехвачен', timer11.matched === false, JSON.stringify(timer11));

/* ===== 3. Фильтр эскалации в ИИ ===== */

console.log('\nТест 3 — сложные фразы уходят в ИИ');

[
  'расскажи новости',
  'доброе утро',
  'разгрузи пятницу',
  'почему небо голубое',
  'удали все события',
  'перенеси все на завтра',
  'объясни, как работает календарь',
  'посоветуй, что подарить маме',
  'придумай план на неделю',
  'сравни два дня',
  'переведи встречу на английский',
  'нужен брифинг на сегодня',
  'привет',
].forEach((phrase) => {
  const result = parse(phrase);
  check(`эскалация: «${phrase}» → matched: false`, result.matched === false, JSON.stringify(result));
});

/* ===== 4. Будильники ===== */

console.log('\nТест 4 — add_alarm');

const alarm1 = parse('разбуди в 7 30 по будням работа');
check('будильник: intent add_alarm', alarm1.intent === 'add_alarm', JSON.stringify(alarm1));
check('будильник: время 07:30', actionOf(alarm1)?.data?.time === '07:30', JSON.stringify(actionOf(alarm1)));
check('будильник: дни Пн–Пт', JSON.stringify(actionOf(alarm1)?.data?.days) === '[1,2,3,4,5]', JSON.stringify(actionOf(alarm1)?.data?.days));
check('будильник: дата null при повторе', actionOf(alarm1)?.data?.date === null, String(actionOf(alarm1)?.data?.date));
check('будильник: подпись «Работа»', actionOf(alarm1)?.data?.label === 'Работа', actionOf(alarm1)?.data?.label);
check('будильник: enabled true', actionOf(alarm1)?.data?.enabled === true);

const alarm2 = parse('будильник на полвосьмого');
check('«полвосьмого» → 07:30', actionOf(alarm2)?.data?.time === '07:30', JSON.stringify(actionOf(alarm2)));
check('подпись по умолчанию «Будильник»', actionOf(alarm2)?.data?.label === 'Будильник', actionOf(alarm2)?.data?.label);

const alarm3 = parse('разбуди через два часа');
check('«разбуди через два часа» → 12:00', actionOf(alarm3)?.data?.time === '12:00', JSON.stringify(actionOf(alarm3)));
check('«разбуди через два часа»: ближайшие 24 ч без даты', actionOf(alarm3)?.data?.date === null, String(actionOf(alarm3)?.data?.date));

check('«в 8 вечера» → 20:00', actionOf(parse('поставь будильник на 8 вечера'))?.data?.time === '20:00');
check('«в 7 утра» → 07:00', actionOf(parse('будильник на 7 утра'))?.data?.time === '07:00');
check('«в 3 дня» → 15:00', actionOf(parse('будильник на 3 дня'))?.data?.time === '15:00');
check('«в полночь» → 00:00', actionOf(parse('будильник в полночь'))?.data?.time === '00:00');
check('«в полдень» → 12:00', actionOf(parse('будильник в полдень'))?.data?.time === '12:00');
check('«без пятнадцати восемь» → 07:45', actionOf(parse('будильник без пятнадцати восемь'))?.data?.time === '07:45');
check('«в половине восьмого» → 07:30', actionOf(parse('будильник в половине восьмого'))?.data?.time === '07:30');
check('«на 7:30» → 07:30', actionOf(parse('будильник на 7:30'))?.data?.time === '07:30');
check('«в 07.30» → 07:30', actionOf(parse('будильник в 07.30'))?.data?.time === '07:30');
check('«на 7 30» → 07:30', actionOf(parse('будильник на 7 30'))?.data?.time === '07:30');

check('«по выходным» → [6,7]', JSON.stringify(actionOf(parse('будильник на 9 00 по выходным'))?.data?.days) === '[6,7]');
check('«каждый день» → [1..7]', JSON.stringify(actionOf(parse('будильник на 6 30 каждый день'))?.data?.days) === '[1,2,3,4,5,6,7]');
check(
  '«по понедельникам и средам» → [1,3]',
  JSON.stringify(actionOf(parse('будильник на 6 30 по понедельникам и средам'))?.data?.days) === '[1,3]',
  JSON.stringify(actionOf(parse('будильник на 6 30 по понедельникам и средам'))?.data?.days),
);

const alarmFar = parse('будильник на 7 00 15 января');
check(
  'будильник на дальнюю дату получает date',
  actionOf(alarmFar)?.data?.date === '2027-01-15',
  JSON.stringify(actionOf(alarmFar)),
);

check('«поставь будильник» без времени → matched: false', parse('поставь будильник').matched === false);

/* ===== 5. События ===== */

console.log('\nТест 5 — add_event');

const event1 = parse('добавь завтра в 18:30 стоматолог');
check('событие: intent add_event', event1.intent === 'add_event', JSON.stringify(event1));
check('событие: дата завтра', actionOf(event1)?.data?.date === tomorrow, JSON.stringify(actionOf(event1)));
check('событие: время 18:30', actionOf(event1)?.data?.time === '18:30', JSON.stringify(actionOf(event1)));
check('событие: заголовок «Стоматолог»', actionOf(event1)?.data?.title === 'Стоматолог', actionOf(event1)?.data?.title);
check('событие: category personal', actionOf(event1)?.data?.category === 'personal');
check('событие: reminder true', actionOf(event1)?.data?.reminder === true);

const event2 = parse('запиши 15 января в 10:00 страховка');
check('«15 января»: дата 15 января', String(actionOf(event2)?.data?.date).endsWith('-01-15'), JSON.stringify(actionOf(event2)));
check('«15 января»: время 10:00', actionOf(event2)?.data?.time === '10:00');
check('«15 января»: заголовок «Страховка»', actionOf(event2)?.data?.title === 'Страховка', actionOf(event2)?.data?.title);

const event3 = parse('создай напоминание 15.01.2027 в 10:00 страховка');
check('«15.01.2027» → 2027-01-15', actionOf(event3)?.data?.date === '2027-01-15', JSON.stringify(actionOf(event3)));

const event4 = parse('добавь событие 05.01 в 9:00 планёрка');
check('«05.01» → 5 января', String(actionOf(event4)?.data?.date).endsWith('-01-05'), JSON.stringify(actionOf(event4)));
check('«05.01»: время 09:00', actionOf(event4)?.data?.time === '09:00', JSON.stringify(actionOf(event4)));

const event5 = parse('напомни завтра в 14:00 проверить почту');
check('«напомни завтра»: дата завтра', actionOf(event5)?.data?.date === tomorrow, JSON.stringify(actionOf(event5)));
check('«напомни завтра»: заголовок «Проверить почту»', actionOf(event5)?.data?.title === 'Проверить почту', actionOf(event5)?.data?.title);

check('событие без даты и времени → matched: false', parse('добавь событие без времени и даты').matched === false);
check('«добавь запись» → matched: false (разбирает ИИ)', parse('добавь запись').matched === false);

const event7 = parse('запиши в понедельник в 10:00 планёрка');
check('«в понедельник» → ближайший понедельник', actionOf(event7)?.data?.date === weekdayISO(1), JSON.stringify(actionOf(event7)));

const event8 = parse('добавь сегодня в 20:00 ужин');
check('«сегодня в 20:00» → дата сегодня', actionOf(event8)?.data?.date === today, JSON.stringify(actionOf(event8)));

/* ===== 6. Чтение расписания ===== */

console.log('\nТест 6 — read_schedule');

const schedule1 = parse('что на сегодня');
check('расписание: intent read_schedule', schedule1.intent === 'read_schedule', JSON.stringify(schedule1));
check('расписание: actions пустые', Array.isArray(schedule1.actions) && schedule1.actions.length === 0);
check('расписание: дела на сегодня', schedule1.reply.includes('18:00') && schedule1.reply.includes('Позвонить по работе'), schedule1.reply);
check('расписание: будильник в ответе', schedule1.reply.includes('06:45'), schedule1.reply);
check('расписание: без markdown', !/[*_`#]/u.test(schedule1.reply), schedule1.reply);

const schedule2 = parse('дела на сегодня');
check('«дела на сегодня» распознано', schedule2.intent === 'read_schedule' && schedule2.reply.includes('Позвонить по работе'), schedule2.reply);

const schedule3 = parse('что завтра');
check('«что завтра»: событие завтра', schedule3.reply.includes('Страховка') && schedule3.reply.startsWith('Завтра'), schedule3.reply);

const schedule4 = parse('планы на завтра');
check('«планы на завтра» распознано', schedule4.intent === 'read_schedule' && schedule4.reply.includes('Страховка'), schedule4.reply);

const schedule5 = parse('планы на неделю');
check('«планы на неделю»: сводка', schedule5.reply.startsWith('На неделю') && schedule5.reply.includes('сегодня'), schedule5.reply);

const schedule6 = parse('следующее событие');
check('«следующее событие»: ближайшее после 10:00', schedule6.reply.includes('Позвонить по работе'), schedule6.reply);

const schedule7 = parse('что на сегодня', { events: [], alarms: [] });
check('пустой день описан словами', schedule7.reply === 'Сегодня дел нет.', schedule7.reply);

/* ===== 7. Погода ===== */

console.log('\nТест 7 — read_weather');

const weather1 = parse('какая погода');
check('погода: intent read_weather', weather1.intent === 'read_weather', JSON.stringify(weather1));
check('погода: температура и город', weather1.reply.includes('минус 4') && weather1.reply.includes('Москва'), weather1.reply);
check('погода: осадки', /снег/i.test(weather1.reply), weather1.reply);
check('погода: ветер', weather1.reply.includes('ветер 3'), weather1.reply);

const weather2 = parse('погода завтра');
check('прогноз на завтра', weather2.reply.startsWith('Завтра') && weather2.reply.includes('от минус 6'), weather2.reply);

const weather3 = parse('будет ли дождь');
check('«будет ли дождь»: снег вместо дождя', weather3.intent === 'read_weather' && /Дождя нет/u.test(weather3.reply), weather3.reply);

const weather4 = parse('прогноз погоды');
check('«прогноз погоды» распознан', weather4.intent === 'read_weather', JSON.stringify(weather4));

const weather5 = parse('какая погода', { weather: null, cityName: '' });
check('без города — подсказка про виджет', weather5.reply.includes('виджет'), weather5.reply);

const weather6 = parse('какая погода', { weather: null, cityName: 'Казань' });
check('город есть, прогноза нет — просит обновить', weather6.reply.includes('Казань'), weather6.reply);

check('«мой день и погода» не перехватывается', parse('мой день и погода').matched === false);

/* ===== 8. UI-команды ===== */

console.log('\nТест 8 — ui_action');

const ui1 = parse('открой часы');
check('«открой часы» → open_system_alarms', ui1.uiAction?.type === 'open_system_alarms', JSON.stringify(ui1));
check('«покажи будильники» → open_system_alarms', parse('покажи будильники').uiAction?.type === 'open_system_alarms');

const ui2 = parse('открой календарь');
check('«открой календарь» → navigate #calendar', ui2.uiAction?.type === 'navigate' && ui2.uiAction.payload.hash === '#calendar', JSON.stringify(ui2));

const ui3 = parse('включи зиму');
check('«включи зиму» → set_season winter', ui3.uiAction?.type === 'set_season' && ui3.uiAction.payload.mode === 'winter', JSON.stringify(ui3));
check('«включи авто» → set_season auto', parse('включи авто').uiAction?.payload?.mode === 'auto');

/* ===== 9. Контракт parseLocalCommand ===== */

console.log('\nТест 9 — контракт parseLocalCommand');

const sample = parse('поставь таймер на 5 минут кофе');
check('intent — строка', typeof sample.intent === 'string');
check('reply — непустая строка', typeof sample.reply === 'string' && sample.reply.length > 0);
check('actions — массив объектов', Array.isArray(sample.actions) && sample.actions.every((item) => item && typeof item.type === 'string'));
check('matched: true у разобранной фразы', sample.matched === true);
check('пустая фраза → matched: false', parseLocalCommand('   ', context).matched === false);
check('контекст не обязателен', parseLocalCommand('поставь таймер на 1 минуту').matched === true);

/* ===== Итог ===== */

console.log(`\nИтого: ${passed} успешно, ${failed} провалено`);
if (failed > 0) process.exitCode = 1;




