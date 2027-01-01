/**
 * calendar.js — интерактивная сетка месяца, навигация по месяцам
 * и стеклянная панель выбранного дня со списком дел.
 */

import {
  EVENT_CATEGORIES,
  EVENT_CATEGORY_IDS,
  SHIFT_TYPES,
  addEvent,
  formatISODate,
  getEventsByDate,
  getEventsMap,
  getShiftsMap,
  getState,
  normalizeEventCategory,
  parseISODate,
  removeEvent,
  setSelectedDate,
  subscribe,
  todayISO,
  toggleEventCompleted,
  updateEvent,
} from './state.js';
import { openModal } from './modal.js';
import { speakDayBriefing } from './voice.js';
import { applyToolToDate, isShiftMode } from './shifts.js';

const MONTHS_NOMINATIVE = [
  'Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь',
  'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь',
];

const MONTHS_GENITIVE = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
];

const WEEKDAYS_SHORT = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const WEEKDAYS_FULL = [
  'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота', 'воскресенье',
];

const MAX_DOTS = 4;

const ICONS = {
  check: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>',
  trash: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18" /><path d="M8 6V4h8v2" /><path d="M6 6l1 14h10l1-14" /><path d="M10 11v5M14 11v5" /></svg>',
  plus: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>',
  speaker: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6.5 9H3v6h3.5L11 19V5Z" /><path d="M15.5 8.5a5 5 0 0 1 0 7" /><path d="M18 6a8.5 8.5 0 0 1 0 12" /></svg>',
  empty: '<svg viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="3" /><path d="M8 3v4M16 3v4M3 10h18" /><path d="M9 15h6" /></svg>',
};

let refs = null;
let viewYear = new Date().getFullYear();
let viewMonth = new Date().getMonth();
let pendingFocusISO = null;

/* ===== Инициализация ===== */

export function initCalendar() {
  refs = {
    title: document.querySelector('#cal-title'),
    weekdays: document.querySelector('#calendar-weekdays'),
    grid: document.querySelector('#calendar-grid'),
    prev: document.querySelector('#cal-prev'),
    next: document.querySelector('#cal-next'),
    today: document.querySelector('#cal-today'),
    dayPanel: document.querySelector('#day-panel'),
  };

  if (!refs.grid || !refs.dayPanel) return;

  const selected = parseISODate(getState().selectedDate || todayISO());
  viewYear = selected.getFullYear();
  viewMonth = selected.getMonth();

  if (refs.weekdays) {
    refs.weekdays.innerHTML = WEEKDAYS_SHORT
      .map((day) => `<span class="calendar-weekday">${day}</span>`)
      .join('');
  }

  bindEvents();
  render();

  subscribe((_state, meta) => {
    if (meta?.type === 'selected-date' && meta.date) {
      focusMonth(meta.date);
    }
    render();
  });
}

function bindEvents() {
  refs.prev?.addEventListener('click', () => shiftMonth(-1));
  refs.next?.addEventListener('click', () => shiftMonth(1));

  refs.today?.addEventListener('click', () => {
    const today = todayISO();
    focusMonth(today);
    setSelectedDate(today);
  });

  refs.grid.addEventListener('click', (event) => {
    const cell = event.target.closest('[data-date]');
    if (!cell) return;

    // Режим «График»: тап мгновенно ставит/снимает выбранную смену и не
    // уводит пользователя к списку событий — подменную смену можно
    // расставить за один проход по сетке.
    if (isShiftMode()) {
      applyToolToDate(cell.dataset.date);
      return;
    }

    focusMonth(cell.dataset.date);
    setSelectedDate(cell.dataset.date);
  });

  // Клавиатурная навигация по дням: ← → ↑ ↓
  refs.grid.addEventListener('keydown', (event) => {
    const cell = event.target.closest('[data-date]');
    if (!cell) return;

    const offsets = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    const offset = offsets[event.key];
    if (!offset) return;

    event.preventDefault();
    const date = parseISODate(cell.dataset.date);
    date.setDate(date.getDate() + offset);
    const nextISO = formatISODate(date);
    pendingFocusISO = nextISO;
    focusMonth(nextISO);
    setSelectedDate(nextISO);
  });

  refs.dayPanel.addEventListener('click', (event) => {
    const action = event.target.closest('[data-action]');
    if (action) {
      if (action.dataset.action === 'add') {
        openEventModal();
        return;
      }
      if (action.dataset.action === 'speak-day') {
        speakDayBriefing(getState().selectedDate);
        return;
      }
      if (!action.dataset.id) return;
      if (action.dataset.action === 'toggle') toggleEventCompleted(action.dataset.id);
      if (action.dataset.action === 'remove') removeEvent(action.dataset.id);
      return;
    }

    const item = event.target.closest('[data-event-id]');
    if (item) openEventModal(item.dataset.eventId);
  });

  refs.dayPanel.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    if (event.target.closest('[data-action]')) return;
    const item = event.target.closest('[data-event-id]');
    if (!item) return;
    event.preventDefault();
    openEventModal(item.dataset.eventId);
  });
}

function focusMonth(iso) {
  const date = parseISODate(iso);
  if (date.getFullYear() !== viewYear || date.getMonth() !== viewMonth) {
    viewYear = date.getFullYear();
    viewMonth = date.getMonth();
  }
}

function shiftMonth(delta) {
  const date = new Date(viewYear, viewMonth + delta, 1);
  viewYear = date.getFullYear();
  viewMonth = date.getMonth();
  render();
}

/* ===== Рендер сетки месяца ===== */

function render() {
  if (!refs) return;

  const { selectedDate } = getState();
  const today = todayISO();
  const eventsMap = getEventsMap();
  const shiftsMap = getShiftsMap();

  if (refs.title) refs.title.textContent = `${MONTHS_NOMINATIVE[viewMonth]} ${viewYear}`;

  const firstOfMonth = new Date(viewYear, viewMonth, 1);
  const mondayOffset = (firstOfMonth.getDay() + 6) % 7;
  const gridStart = new Date(viewYear, viewMonth, 1 - mondayOffset);

  const cells = [];
  for (let index = 0; index < 42; index += 1) {
    const date = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + index);
    const iso = formatISODate(date);
    const dayEvents = eventsMap.get(iso) ?? [];
    const shiftId = shiftsMap[iso] ?? null;
    const shift = shiftId ? SHIFT_TYPES[shiftId] : null;
    const weekdayIndex = (date.getDay() + 6) % 7;
    const classes = ['cal-day'];

    if (date.getMonth() !== viewMonth) classes.push('is-outside');
    if (iso === today) classes.push('is-today');
    if (iso === selectedDate) classes.push('is-selected');
    if (weekdayIndex >= 5) classes.push('is-weekend');
    // Цветная подсветка дня по смене: рабочие дни сразу отличаются от выходных
    if (shift) classes.push('has-shift', `shift-${shift.id}`);

    // Точки событий красятся в цвет их категории (до 4 штук + счётчик)
    const dots = dayEvents
      .slice(0, MAX_DOTS)
      .map((event) => {
        const category = EVENT_CATEGORIES[event.category] ?? EVENT_CATEGORIES.personal;
        return `<span class="cal-day__dot${event.completed ? ' is-done' : ''}" style="--dot-color: ${category.color}" title="${escapeHtml(category.label)}"></span>`;
      })
      .join('');

    const more = dayEvents.length > MAX_DOTS
      ? `<span class="cal-day__more">+${dayEvents.length - MAX_DOTS}</span>`
      : '';

    const shiftBadge = shift
      ? `<span class="cal-day__shift cal-day__shift--${shift.id}" aria-hidden="true">${shift.short}</span>`
      : '';

    const dateLabel = `${date.getDate()} ${MONTHS_GENITIVE[date.getMonth()]} ${date.getFullYear()}, ${WEEKDAYS_FULL[weekdayIndex]}`;
    const eventsLabel = dayEvents.length ? `, событий: ${dayEvents.length}` : ', свободно';
    const shiftLabel = shift ? `, смена: ${shift.label}` : '';

    cells.push(`
      <button type="button" class="${classes.join(' ')}" data-date="${iso}" aria-pressed="${iso === selectedDate}" aria-label="${dateLabel}${eventsLabel}${shiftLabel}">
        ${shiftBadge}
        <span class="cal-day__num">${date.getDate()}</span>
        ${dots || more ? `<span class="cal-day__dots">${dots}${more}</span>` : ''}
      </button>`);
  }

  refs.grid.innerHTML = cells.join('');

  if (pendingFocusISO) {
    const target = refs.grid.querySelector(`[data-date="${pendingFocusISO}"]`);
    if (target) target.focus({ preventScroll: true });
    pendingFocusISO = null;
  }

  renderDayPanel(selectedDate);
}

/* ===== Рендер панели выбранного дня ===== */

function renderDayPanel(selectedISO) {
  if (!refs?.dayPanel) return;

  const events = getEventsByDate(selectedISO);
  const date = parseISODate(selectedISO);
  const weekday = WEEKDAYS_FULL[(date.getDay() + 6) % 7];
  const humanDate = `${weekday}, ${date.getDate()} ${MONTHS_GENITIVE[date.getMonth()]} ${date.getFullYear()}`;
  const summary = events.length
    ? `${events.length} ${pluralize(events.length, ['запись', 'записи', 'записей'])}`
    : 'Свободный день';
  const shiftId = getShiftsMap()[selectedISO] ?? null;
  const shift = shiftId ? SHIFT_TYPES[shiftId] : null;
  const shiftBadge = shift
    ? `<p class="day-panel__shift"><span class="shift-badge shift-badge--${shift.id}">${shift.label} · <b>${shift.short}</b></span></p>`
    : '';

  const list = events.length
    ? `<ul class="event-list">${events.map(renderEventItem).join('')}</ul>`
    : `<div class="empty-state">${ICONS.empty}<p>На этот день ничего не запланировано.<br>Выберите другую дату в календаре.</p></div>`;

  refs.dayPanel.innerHTML = `
    <header class="day-panel__head">
      <div class="day-panel__heading">
        <p class="day-panel__kicker">Выбранный день</p>
        <h2 class="day-panel__date">${humanDate}</h2>
        <p class="day-panel__meta">${summary}</p>
        ${shiftBadge}
      </div>
      <div class="day-panel__actions">
        <button type="button" class="aero-btn aero-btn--ghost day-panel__speak" data-action="speak-day"
          aria-label="Озвучить день" title="Озвучить день голосом">
          ${ICONS.speaker}<span>Озвучить день</span>
        </button>
        <button type="button" class="aero-btn aero-btn--accent day-panel__add" data-action="add" aria-label="Добавить запись на ${humanDate}">
          ${ICONS.plus}<span>Добавить</span>
        </button>
      </div>
    </header>
    ${list}`;
}

function renderEventItem(event) {
  const isReminder = event.type === 'reminder';
  const typeLabel = isReminder ? 'Напоминание' : 'Событие';
  const toggleLabel = event.completed ? 'Вернуть в план' : 'Отметить выполненным';
  const category = EVENT_CATEGORIES[event.category] ?? EVENT_CATEGORIES.personal;
  const timeLabel = event.time
    ? `<span class="event-item__time">${escapeHtml(event.time)}</span>`
    : '<span class="event-item__time event-item__time--none">—</span>';

  return `
    <li class="event-item${event.completed ? ' is-done' : ''}" data-event-id="${escapeHtml(event.id)}" tabindex="0"
      style="--category-color: ${category.color}" title="Нажмите, чтобы изменить запись">
      ${timeLabel}
      <div class="event-item__body">
        <p class="event-item__title">${escapeHtml(event.title)}</p>
        ${event.notes ? `<p class="event-item__notes">${escapeHtml(event.notes)}</p>` : ''}
        <div class="event-item__meta">
          <span class="event-item__category" style="--category-color: ${category.color}">
            <span class="event-item__category-dot" aria-hidden="true"></span>${escapeHtml(category.label)}
          </span>
          <span class="aero-badge aero-badge--${isReminder ? 'reminder' : 'event'}">${typeLabel}</span>
          ${!event.time ? '<span class="aero-badge aero-badge--soft">Без времени</span>' : ''}
        </div>
      </div>
      <div class="event-item__actions">
        <button type="button" class="aero-btn aero-btn--icon aero-btn--ghost" data-action="toggle" data-id="${escapeHtml(event.id)}" aria-pressed="${event.completed}" aria-label="${toggleLabel}" title="${toggleLabel}">${ICONS.check}</button>
        <button type="button" class="aero-btn aero-btn--icon aero-btn--ghost" data-action="remove" data-id="${escapeHtml(event.id)}" aria-label="Удалить запись" title="Удалить запись">${ICONS.trash}</button>
      </div>
    </li>`;
}

/* ===== Модалка создания/редактирования записи ===== */

function openEventModal(eventId = null) {
  const state = getState();
  const existing = eventId ? state.events.find((event) => event.id === eventId) : null;
  const draft = existing ?? {
    title: '',
    date: state.selectedDate || todayISO(),
    time: '',
    type: 'event',
    category: 'personal',
    notes: '',
  };
  const draftCategory = normalizeEventCategory(draft.category);

  const content = `
    <form class="aero-form" id="event-form" novalidate>
      <label class="field field--full">
        <span class="field__label">Название</span>
        <input class="aero-input" name="title" type="text" maxlength="120" required
          placeholder="Например, встреча с командой" value="${escapeHtml(draft.title)}" data-autofocus />
      </label>
      <div class="form-grid">
        <label class="field">
          <span class="field__label">Дата</span>
          <input class="aero-input" name="date" type="date" required value="${escapeHtml(draft.date)}" />
        </label>
        <label class="field">
          <span class="field__label">Время <em>необязательно</em></span>
          <input class="aero-input" name="time" type="time" value="${escapeHtml(draft.time)}" />
        </label>
      </div>
      <div class="field">
        <span class="field__label">Тип записи</span>
        <div class="segmented" role="radiogroup" aria-label="Тип записи">
          <button type="button" class="segmented__btn" data-type="event" role="radio" aria-checked="${draft.type !== 'reminder'}">Событие</button>
          <button type="button" class="segmented__btn" data-type="reminder" role="radio" aria-checked="${draft.type === 'reminder'}">Напоминание</button>
        </div>
      </div>
      <div class="field">
        <span class="field__label">Категория</span>
        <div class="category-pills" role="radiogroup" aria-label="Категория записи">
          ${EVENT_CATEGORY_IDS.map((id) => {
            const category = EVENT_CATEGORIES[id];
            const active = id === draftCategory;
            return `<button type="button" class="category-pill${active ? ' is-active' : ''}" data-category="${id}"
              role="radio" aria-checked="${active}" style="--category-color: ${category.color}">
              <span class="category-pill__dot" aria-hidden="true"></span>${category.label}
            </button>`;
          }).join('')}
        </div>
      </div>
      <label class="field">
        <span class="field__label">Заметка</span>
        <textarea class="aero-input aero-textarea" name="notes" rows="3" maxlength="500" placeholder="Детали, адрес, ссылка…">${escapeHtml(draft.notes)}</textarea>
      </label>
      <p class="form-hint" data-role="event-hint"></p>
      <p class="form-error" data-role="error" role="alert"></p>
    </form>`;

  const footer = `
    ${existing ? '<button type="button" class="aero-btn aero-btn--danger" data-role="delete">Удалить</button><span class="modal-footer-spacer"></span>' : ''}
    <button type="button" class="aero-btn aero-btn--ghost" data-role="cancel">Отмена</button>
    <button type="button" class="aero-btn aero-btn--accent" data-role="save">${existing ? 'Сохранить' : 'Добавить'}</button>`;

  openModal({
    kicker: 'Календарь · запись',
    title: existing ? 'Редактирование записи' : 'Новая запись',
    content,
    footer,
    size: 'normal',
    onMount(body, close) {
      const modalWindow = body.closest('.aero-modal__window');
      const form = body.querySelector('#event-form');
      const titleInput = form.querySelector('[name="title"]');
      const dateInput = form.querySelector('[name="date"]');
      const timeInput = form.querySelector('[name="time"]');
      const notesInput = form.querySelector('[name="notes"]');
      const errorEl = form.querySelector('[data-role="error"]');
      const hintEl = form.querySelector('[data-role="event-hint"]');
      const typeButtons = Array.from(form.querySelectorAll('[data-type]'));
      const categoryButtons = Array.from(form.querySelectorAll('[data-category]'));
      let selectedType = draft.type === 'reminder' ? 'reminder' : 'event';
      let selectedCategory = draftCategory;

      const syncType = () => {
        typeButtons.forEach((button) => {
          const active = button.dataset.type === selectedType;
          button.classList.toggle('is-active', active);
          button.setAttribute('aria-checked', String(active));
        });
        if (selectedType === 'reminder') {
          hintEl.textContent = timeInput.value
            ? `Напоминание сработает в ${timeInput.value} и будет отслеживаться движком.`
            : 'Чтобы напоминание сработало, укажите время.';
        } else {
          hintEl.textContent = 'Время можно не указывать — запись будет без времени.';
        }
      };

      const showError = (message) => {
        errorEl.textContent = message;
        if (message) errorEl.classList.add('is-visible');
      };

      const submit = () => {
        showError('');
        const title = titleInput.value.trim();
        if (!title) {
          showError('Укажите название записи.');
          titleInput.focus();
          return;
        }
        if (!dateInput.value) {
          showError('Выберите дату.');
          dateInput.focus();
          return;
        }

        const payload = {
          title,
          date: dateInput.value,
          time: timeInput.value || '',
          type: selectedType,
          category: selectedCategory,
          notes: notesInput.value.trim(),
        };

        if (existing) updateEvent(existing.id, payload);
        else addEvent(payload);

        setSelectedDate(payload.date);
        close();
      };

      typeButtons.forEach((button) => {
        button.addEventListener('click', () => {
          selectedType = button.dataset.type;
          syncType();
        });
      });

      // Пилюли категорий: выбранная подсвечивается цветом своей категории
      const syncCategory = () => {
        categoryButtons.forEach((button) => {
          const active = button.dataset.category === selectedCategory;
          button.classList.toggle('is-active', active);
          button.setAttribute('aria-checked', String(active));
        });
      };

      categoryButtons.forEach((button) => {
        button.addEventListener('click', () => {
          selectedCategory = normalizeEventCategory(button.dataset.category);
          syncCategory();
        });
      });

      timeInput.addEventListener('input', syncType);
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        submit();
      });

      modalWindow.querySelector('[data-role="save"]')?.addEventListener('click', submit);
      modalWindow.querySelector('[data-role="cancel"]')?.addEventListener('click', close);
      modalWindow.querySelector('[data-role="delete"]')?.addEventListener('click', () => {
        const confirmed = window.confirm(`Удалить запись «${existing.title}»?`);
        if (!confirmed) return;
        removeEvent(existing.id);
        close();
      });

      syncType();
      syncCategory();
    },
  });
}

/** Текущий открытый месяц сетки — нужен панели «Очистить месяц». */
export function getVisibleMonth() {
  return { year: viewYear, month: viewMonth };
}

/* ===== Вспомогательные функции ===== */

function pluralize(count, forms) {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return forms[0];
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return forms[1];
  return forms[2];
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
