package com.aerocalendar.app;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Bundle;
import android.text.TextUtils;
import android.util.Log;
import android.view.View;
import android.widget.RemoteViews;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Collections;
import java.util.Comparator;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/**
 * AeroWidgetProvider — адаптивный Aero Glass виджет, который заменяет верхние
 * системные часы: компактные часы, цветная трёхкадровая анимация погоды
 * (ViewFlipper), динамический оттенок стекла под погоду, скользящая полоска
 * «Сегодня + 6 дней» со сменами Р/Д/Н/В и до трёх задач на сегодня.
 *
 * Три макета подбираются по OPTION_APPWIDGET_MIN_HEIGHT:
 *   &lt; 110dp   → widget_aero_compact (4×1)
 *   110..215  → widget_aero_medium  (4×2, основной режим)
 *   &gt;= 216dp → widget_aero_large   (4×3+)
 *
 * В RemoteViews используются только @RemoteView-классы из белого списка Android:
 * LinearLayout, FrameLayout, TextView, ImageView, TextClock и ViewFlipper.
 * Обычный &lt;View&gt; (например, для точек категорий) запрещён: RemoteViews-инфлейтер
 * работает с фильтром ONLY_ALLOWED и падает с InflateException
 * «Class not allowed to be inflated android.view.View», из-за чего лаунчер
 * показывает «Не удалось добавить виджет.». Поэтому точки задач — ImageView.
 * Кадры погоды
 * переключаются штатным автопереключением (autoStart + flipInterval) — без
 * android:inAnimation / android:outAnimation, чтобы гарантированно избежать
 * InflateException на лаунчерах Honor MagicOS и Android.
 *
 * Данные берутся из JSON-снимка SharedPreferences("aero_widget_prefs"),
 * который пишет JS-мост через плагин AeroWidget.
 */
public class AeroWidgetProvider extends AppWidgetProvider {

    /** Кастомный экшен мгновенного обновления всех виджетов. */
    public static final String ACTION_REFRESH = "com.aerocalendar.app.AERO_WIDGET_REFRESH";

    /** Имя extra и значения действия, которые понимает MainActivity. */
    public static final String EXTRA_WIDGET_ACTION = "aero_widget_action";
    public static final String ACTION_VOICE = "voice";
    public static final String ACTION_CALENDAR = "calendar";

    /** Deep link-схема для PendingIntent. */
    public static final String DEEP_LINK_VOICE = "aerocalendar://voice";
    public static final String DEEP_LINK_CALENDAR = "aerocalendar://calendar";

    private static final String TAG = "AeroWidget";

    /** Уникальные requestCode для PendingIntent. */
    private static final int REQUEST_CALENDAR = 1001;
    private static final int REQUEST_VOICE = 1002;

    /** Пороги адаптивности. */
    private static final int HEIGHT_MEDIUM = 110;
    private static final int HEIGHT_LARGE = 216;

    /** Сколько строк задач помещается в каждый макет. */
    private static final int COMPACT_TASKS = 1;
    private static final int MEDIUM_TASKS = 3;
    private static final int LARGE_TASKS = 6;

    /** Прошедшие более чем на 30 минут задачи уходят вниз списка. */
    private static final int PAST_GRACE_MINUTES = 30;

    private static final int MODE_COMPACT = 0;
    private static final int MODE_MEDIUM = 1;
    private static final int MODE_LARGE = 2;

    /**
     * Стили прозрачности виджета (значения общие с WIDGET_STYLES в state.js):
     *   glass    — лёгкое стекло с динамическим оттенком погоды (по умолчанию);
     *   solid    — плотный глянцевый Aero для ярких и пёстрых обоев;
     *   floating — без общей рамки: часы, погода и пилюли задач парят на обоях.
     */
    private static final String STYLE_GLASS = "glass";
    private static final String STYLE_SOLID = "solid";
    private static final String STYLE_FLOATING = "floating";

    private static final int COLOR_TITLE = 0xFFFFFFFF;
    private static final int COLOR_PAST = 0x8AFFFFFF;

    private static final Locale RU = new Locale("ru", "RU");

    /* ===== Кадры цветной анимации погоды ===== */

    private static final int[] FRAMES_SUN = {
        R.drawable.ic_wx_sun_1, R.drawable.ic_wx_sun_2, R.drawable.ic_wx_sun_3,
    };
    private static final int[] FRAMES_MOON = {
        R.drawable.ic_wx_moon_1, R.drawable.ic_wx_moon_2, R.drawable.ic_wx_moon_3,
    };
    private static final int[] FRAMES_PARTLY = {
        R.drawable.ic_wx_partly_1, R.drawable.ic_wx_partly_2, R.drawable.ic_wx_partly_3,
    };
    private static final int[] FRAMES_CLOUD = {
        R.drawable.ic_wx_cloud_1, R.drawable.ic_wx_cloud_2, R.drawable.ic_wx_cloud_3,
    };
    private static final int[] FRAMES_RAIN = {
        R.drawable.ic_wx_rain_1, R.drawable.ic_wx_rain_2, R.drawable.ic_wx_rain_3,
    };
    private static final int[] FRAMES_SNOW = {
        R.drawable.ic_wx_snow_1, R.drawable.ic_wx_snow_2, R.drawable.ic_wx_snow_3,
    };
    private static final int[] FRAMES_STORM = {
        R.drawable.ic_wx_storm_1, R.drawable.ic_wx_storm_2, R.drawable.ic_wx_storm_3,
    };

    /** Три ImageView внутри ViewFlipper — единый набор для всех макетов. */
    private static final int[] FRAME_IDS = {
        R.id.widget_weather_f1, R.id.widget_weather_f2, R.id.widget_weather_f3,
    };

    /* ===== Блок «Задачи на сегодня»: максимум три компактные строки ===== */

    /** Три строки событий (event_row_1..3) — и в 4×2, и в 4×3. */
    private static final int[] TASK_ROWS = {
        R.id.widget_task_row_1, R.id.widget_task_row_2, R.id.widget_task_row_3,
    };
    private static final int[] TASK_DOTS = {
        R.id.widget_task_dot_1, R.id.widget_task_dot_2, R.id.widget_task_dot_3,
    };
    private static final int[] TASK_TIMES = {
        R.id.widget_task_time_1, R.id.widget_task_time_2, R.id.widget_task_time_3,
    };
    private static final int[] TASK_TITLES = {
        R.id.widget_task_title_1, R.id.widget_task_title_2, R.id.widget_task_title_3,
    };

    /** Сколько строк задач на сегодня помещается в виджет без обрезки. */
    private static final int TODAY_TASK_ROWS = 3;

    /** Цвета категорий из state.js (EVENT_CATEGORIES) для точек строк задач. */
    private static final String CATEGORY_COLOR_WORK = "#38bdf8";
    private static final String CATEGORY_COLOR_PERSONAL = "#4ade80";
    private static final String CATEGORY_COLOR_IMPORTANT = "#fb7185";
    private static final String CATEGORY_COLOR_BIRTHDAY = "#c084fc";
    private static final String CATEGORY_COLOR_HEALTH = "#fbbf24";

    /* ===== Недельная полоска смен: 7 плиток ПН–ВС ===== */

    /** Подписи дней недели: понедельник первый — как в календаре и в JS. */
    private static final String[] WEEKDAY_TITLES = {
        "ПН", "ВТ", "СР", "ЧТ", "ПТ", "СБ", "ВС",
    };

    /** Плитки полоски (medium/large): в compact их нет, привязка пропускается. */
    private static final int[] SHIFT_TILES = {
        R.id.widget_shift_tile_1, R.id.widget_shift_tile_2, R.id.widget_shift_tile_3,
        R.id.widget_shift_tile_4, R.id.widget_shift_tile_5, R.id.widget_shift_tile_6,
        R.id.widget_shift_tile_7,
    };
    private static final int[] SHIFT_WEEKDAYS = {
        R.id.widget_shift_weekday_1, R.id.widget_shift_weekday_2, R.id.widget_shift_weekday_3,
        R.id.widget_shift_weekday_4, R.id.widget_shift_weekday_5, R.id.widget_shift_weekday_6,
        R.id.widget_shift_weekday_7,
    };
    private static final int[] SHIFT_DAYS = {
        R.id.widget_shift_day_1, R.id.widget_shift_day_2, R.id.widget_shift_day_3,
        R.id.widget_shift_day_4, R.id.widget_shift_day_5, R.id.widget_shift_day_6,
        R.id.widget_shift_day_7,
    };
    private static final int[] SHIFT_MARKS = {
        R.id.widget_shift_mark_1, R.id.widget_shift_mark_2, R.id.widget_shift_mark_3,
        R.id.widget_shift_mark_4, R.id.widget_shift_mark_5, R.id.widget_shift_mark_6,
        R.id.widget_shift_mark_7,
    };

    /** Метки смен (совпадают с SHIFT_TYPES в state.js) и пустая метка дня. */
    private static final String SHIFT_WORK = "Р";
    private static final String SHIFT_DAY = "Д";
    private static final String SHIFT_NIGHT = "Н";
    private static final String SHIFT_OFF = "В";
    private static final String SHIFT_NONE = "·";

    @Override
    public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
        if (appWidgetIds == null) return;
        for (int appWidgetId : appWidgetIds) {
            // Один «битый» экземпляр не должен ломать обновление остальных
            try {
                updateWidget(context, appWidgetManager, appWidgetId);
            } catch (Exception error) {
                Log.e(TAG, "Не удалось обновить виджет " + appWidgetId, error);
            }
        }
    }

    @Override
    public void onAppWidgetOptionsChanged(Context context, AppWidgetManager appWidgetManager,
                                          int appWidgetId, Bundle newOptions) {
        try {
            updateWidget(context, appWidgetManager, appWidgetId);
        } catch (Exception error) {
            Log.e(TAG, "Не удалось применить новые размеры виджета " + appWidgetId, error);
        }
    }

    /**
     * Ловим смену даты, времени и часового пояса, чтобы дата в виджете всегда
     * бралась от системных часов, даже если приложение не открывали несколько дней.
     */
    @Override
    public void onReceive(Context context, Intent intent) {
        super.onReceive(context, intent);

        if (context == null || intent == null) return;
        String action = intent.getAction();
        if (action == null) return;

        boolean timeChanged = Intent.ACTION_DATE_CHANGED.equals(action)
            || Intent.ACTION_TIME_CHANGED.equals(action)
            || Intent.ACTION_TIMEZONE_CHANGED.equals(action)
            || ACTION_REFRESH.equals(action);

        if (timeChanged) updateAllWidgets(context);
    }

    /** Мгновенно обновляет все установленные экземпляры виджета. */
    public static void updateAllWidgets(Context context) {
        if (context == null) return;

        try {
            AppWidgetManager manager = AppWidgetManager.getInstance(context);
            ComponentName provider = new ComponentName(context, AeroWidgetProvider.class);
            int[] appWidgetIds = manager.getAppWidgetIds(provider);
            if (appWidgetIds == null || appWidgetIds.length == 0) return;

            for (int appWidgetId : appWidgetIds) {
                updateWidget(context, manager, appWidgetId);
            }
        } catch (Exception error) {
            Log.w(TAG, "Не удалось обновить виджеты", error);
        }
    }

    private static void updateWidget(Context context, AppWidgetManager manager, int appWidgetId) {
        if (context == null || manager == null) return;

        Bundle options = null;
        try {
            options = manager.getAppWidgetOptions(appWidgetId);
        } catch (Exception error) {
            Log.w(TAG, "Не удалось прочитать параметры виджета", error);
        }

        int minHeight = options == null ? 0 : options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 0);

        int mode;
        if (minHeight >= HEIGHT_LARGE) mode = MODE_LARGE;
        else if (minHeight < HEIGHT_MEDIUM) mode = MODE_COMPACT;
        else mode = MODE_MEDIUM;

        int limit = mode == MODE_COMPACT ? COMPACT_TASKS : (mode == MODE_LARGE ? LARGE_TASKS : MEDIUM_TASKS);

        Snapshot snapshot = readSnapshot(context);
        List<Task> tasks = selectTasks(snapshot.tasks, limit);

        RemoteViews views;
        try {
            views = buildViews(context, mode, snapshot, tasks);
            attachClicks(context, views);
        } catch (Exception error) {
            // Любая ошибка привязки данных (в т.ч. старый JSON в SharedPreferences)
            // не должна ронять onUpdate — показываем безопасный макет без данных.
            Log.e(TAG, "Не удалось собрать RemoteViews, показываем безопасный макет", error);
            views = buildFallbackViews(context, mode);
        }

        if (views == null) return;

        try {
            manager.updateAppWidget(appWidgetId, views);
        } catch (Exception error) {
            Log.w(TAG, "Не удалось обновить виджет", error);
        }
    }

    /**
     * Минимальный RemoteViews без привязки данных: корректный макет, Aero-фон и
     * клики. Используется как страховка, чтобы виджет никогда не превращался в
     * «Проблема с загрузкой виджета» из-за исключения в bindTodayTasks().
     */
    private static RemoteViews buildFallbackViews(Context context, int mode) {
        int layoutRes;
        if (mode == MODE_COMPACT) layoutRes = R.layout.widget_aero_compact;
        else if (mode == MODE_LARGE) layoutRes = R.layout.widget_aero_large;
        else layoutRes = R.layout.widget_aero_medium;

        try {
            RemoteViews views = new RemoteViews(context.getPackageName(), layoutRes);
            views.setInt(R.id.widget_root, "setBackgroundResource", R.drawable.widget_aero_bg);
            attachClicks(context, views);
            return views;
        } catch (Exception error) {
            Log.e(TAG, "Не удалось собрать страховочный макет виджета", error);
            return null;
        }
    }

    /* ===== Построение RemoteViews по выбранному макету ===== */

    private static RemoteViews buildViews(Context context, int mode, Snapshot snapshot, List<Task> tasks) {
        int layoutRes;
        if (mode == MODE_COMPACT) layoutRes = R.layout.widget_aero_compact;
        else if (mode == MODE_LARGE) layoutRes = R.layout.widget_aero_large;
        else layoutRes = R.layout.widget_aero_medium;

        RemoteViews views = new RemoteViews(context.getPackageName(), layoutRes);
        Date now = new Date();

        // Стиль прозрачности из настроек приложения: glass | solid | floating.
        // Для «glass» остаётся прежний динамический Aero-оттенок под погоду.
        views.setInt(R.id.widget_root, "setBackgroundResource",
            pickRootBackgroundRes(snapshot.widgetStyle, snapshot.weatherCode, snapshot.isDay));

        // Три цветных кадра живой погоды внутри ViewFlipper
        int[] frames = pickWeatherFrames(snapshot.weatherCode, snapshot.isDay);
        for (int index = 0; index < FRAME_IDS.length && index < frames.length; index += 1) {
            views.setImageViewResource(FRAME_IDS[index], frames[index]);
        }

        views.setTextViewText(R.id.widget_temp, snapshot.tempText);

        if (mode == MODE_COMPACT) {
            views.setTextViewText(R.id.widget_date, compactDateText(now, snapshot));

            Task first = tasks.isEmpty() ? null : tasks.get(0);
            CharSequence line = first == null
                ? context.getString(R.string.aero_widget_tasks_empty)
                : first.lineText(context);
            views.setTextViewText(R.id.widget_task_line, line);
            return views;
        }

        views.setTextViewText(R.id.widget_info_line, infoText(now, snapshot, mode));
        bindWeekStrip(views, snapshot);
        // Одна стеклянная карточка под задачи: подложка выбирается по стилю виджета
        views.setInt(R.id.widget_tasks_container, "setBackgroundResource", pickTaskChipRes(snapshot.widgetStyle));
        bindTodayTasks(views, context, snapshot);
        return views;
    }

    /**
     * Полоска недели ПН–ВС: короткий день недели, число и метка смены.
     * Плитка красится по смене (Р — янтарь, Д — лазурь, Н — индиго,
     * В — зелёный, без смены — нейтральное стекло), сегодняшний день
     * получает яркую светлую рамку. Любая ошибка RemoteViews не должна
     * ронять виджет — только пишем предупреждение в лог.
     */
    private static void bindWeekStrip(RemoteViews views, Snapshot snapshot) {
        try {
            List<ShiftDay> days = snapshot.weekDays;

            for (int index = 0; index < SHIFT_TILES.length; index += 1) {
                ShiftDay day = index < days.size() ? days.get(index) : null;

                String weekday = day == null || TextUtils.isEmpty(day.weekday)
                    ? WEEKDAY_TITLES[index]
                    : day.weekday;
                String number = day == null ? "" : day.day;
                String mark = day == null || TextUtils.isEmpty(day.mark) ? SHIFT_NONE : day.mark;

                views.setTextViewText(SHIFT_WEEKDAYS[index], weekday);
                views.setTextViewText(SHIFT_DAYS[index], number);
                views.setTextViewText(SHIFT_MARKS[index], mark);
                views.setInt(
                    SHIFT_TILES[index],
                    "setBackgroundResource",
                    pickShiftTileRes(day == null ? "" : day.mark, day != null && day.isToday)
                );
            }

            // Если рабочих смен в ближайших 7 днях нет — подсказываем следующую
            if (!TextUtils.isEmpty(snapshot.nextWorkShiftText)) {
                views.setContentDescription(R.id.widget_shift_strip, snapshot.nextWorkShiftText);
            }
        } catch (Exception error) {
            Log.w(TAG, "Не удалось нарисовать полоску смен", error);
        }
    }

    /**
     * Блок «Задачи на сегодня»: до трёх компактных строк внутри одной стеклянной
     * карточки. В строке — цветная точка категории, время и название события.
     * Неиспользуемые строки жёстко уходят в View.GONE, чтобы на рабочем столе
     * никогда не рисовались сплющенные пустые рамки. Если задач больше трёх,
     * на третьей строке появляется пилюля «+N»; если задач нет — одна спокойная
     * строка «На сегодня задач нет» либо подсказка о следующей смене.
     */
    private static void bindTodayTasks(RemoteViews views, Context context, Snapshot snapshot) {
        try {
            List<Task> tasks = snapshot.todayTasks == null ? new ArrayList<Task>() : snapshot.todayTasks;
            int visible = Math.min(TODAY_TASK_ROWS, tasks.size());

            for (int index = 0; index < TASK_ROWS.length; index += 1) {
                boolean show = index < visible;
                views.setViewVisibility(TASK_ROWS[index], show ? View.VISIBLE : View.GONE);

                if (!show) continue;

                Task task = tasks.get(index);
                // Точка категории — ImageView, поэтому только setImageViewResource
                views.setImageViewResource(TASK_DOTS[index], pickEventDotRes(task.categoryColor));
                views.setTextViewText(TASK_TIMES[index], task.timeText(context));
                views.setTextViewText(
                    TASK_TITLES[index],
                    TextUtils.isEmpty(task.title) ? "" : task.title
                );
                views.setTextColor(TASK_TITLES[index], task.done || task.past ? COLOR_PAST : COLOR_TITLE);
            }

            // Пилюля «+N» живёт на третьей строке: там же, где заканчивается список
            int more = Math.max(0, snapshot.moreEventsCount);
            boolean showMore = more > 0 && visible >= TODAY_TASK_ROWS;
            views.setTextViewText(R.id.widget_task_more, "+" + more);
            views.setViewVisibility(R.id.widget_task_more, showMore ? View.VISIBLE : View.GONE);

            boolean empty = visible == 0;
            views.setViewVisibility(R.id.widget_tasks_empty, empty ? View.VISIBLE : View.GONE);
            views.setTextViewText(R.id.widget_tasks_empty, emptyTasksText(context, snapshot));
        } catch (Exception error) {
            // Битый снимок не должен ронять onUpdate / onAppWidgetOptionsChanged
            Log.e(TAG, "Не удалось нарисовать блок задач на сегодня", error);
        }
    }

    /** Текст пустого блока задач: подсказка о смене важнее сухого «задач нет». */
    private static CharSequence emptyTasksText(Context context, Snapshot snapshot) {
        if (!TextUtils.isEmpty(snapshot.nextWorkShiftText)) return snapshot.nextWorkShiftText;
        return context.getString(R.string.aero_widget_tasks_empty);
    }

    /**
     * Информационная строка под часами: «ср, 30 дек. · Гомель · Облачно»
     * для compact/medium и «30 декабря, среда · Гомель · Переменная облачность»
     * для large. Пустые части аккуратно выпадают вместе с разделителем.
     */
    private static String infoText(Date now, Snapshot snapshot, int mode) {
        List<String> parts = new ArrayList<>();
        parts.add(mode == MODE_LARGE ? longDateText(now) : shortDateText(now));

        if (!TextUtils.isEmpty(snapshot.city)) parts.add(snapshot.city);
        if (!TextUtils.isEmpty(snapshot.weatherDesc)) parts.add(snapshot.weatherDesc);

        return TextUtils.join(" · ", parts);
    }

    /* ===== Дата и время (локаль ru-RU, системные часы) ===== */

    /** «ср, 30 дек.» — компактный стиль для виджетов 4×1 и 4×2. */
    private static String shortDateText(Date now) {
        return new SimpleDateFormat("EE, d MMM", RU).format(now);
    }

    /** «30 декабря, среда» — полный стиль для виджета 4×3+. */
    private static String longDateText(Date now) {
        return new SimpleDateFormat("d MMMM, EEEE", RU).format(now);
    }

    /**
     * Строка даты компактного виджета: «ср, 30 дек.» плюс сегодняшняя смена
     * словами («· Рабочий»), если график на сегодня размечен.
     */
    private static String compactDateText(Date now, Snapshot snapshot) {
        String base = shortDateText(now);
        if (snapshot == null || TextUtils.isEmpty(snapshot.todayShiftLabel)) return base;

        return base + " · " + snapshot.todayShiftLabel;
    }

    private static String isoDate(Calendar calendar) {
        return String.format(
            Locale.US,
            "%04d-%02d-%02d",
            calendar.get(Calendar.YEAR),
            calendar.get(Calendar.MONTH) + 1,
            calendar.get(Calendar.DAY_OF_MONTH)
        );
    }

    private static String todayIso() {
        return isoDate(Calendar.getInstance());
    }

    private static String dateIso(int plusDays) {
        Calendar calendar = Calendar.getInstance();
        calendar.add(Calendar.DAY_OF_YEAR, plusDays);
        return isoDate(calendar);
    }

    /* ===== Чтение снимка из SharedPreferences ===== */

    private static Snapshot readSnapshot(Context context) {
        Snapshot snapshot = new Snapshot();

        try {
            SharedPreferences prefs = context.getSharedPreferences(AeroWidgetPlugin.PREFS_NAME, Context.MODE_PRIVATE);
            String raw = prefs.getString(AeroWidgetPlugin.KEY_SNAPSHOT, null);
            if (raw == null || raw.trim().isEmpty()) return snapshot;

            JSONObject json = new JSONObject(raw);

            String temp = json.optString("tempText", "--°").trim();
            snapshot.tempText = temp.isEmpty() ? "--°" : temp;
            snapshot.weatherDesc = json.optString("weatherDesc", "").trim();
            snapshot.city = shortenCity(json.optString("city", "").trim());
            snapshot.weatherCode = json.optInt("weatherCode", -1);
            snapshot.isDay = json.optBoolean("isDay", true);
            // Стиль прозрачности из настроек приложения (по умолчанию «лёгкое стекло»)
            String widgetStyle = json.optString("widgetStyle", "glass");
            snapshot.widgetStyle = normalizeWidgetStyle(widgetStyle);
            // Подпись сегодняшней смены для компактного макета: «Рабочий», «Ночь»…
            snapshot.todayShiftLabel = json.optString("todayShiftLabel", "").trim();
            // Полоска «Сегодня + 6 дней»: 7 плиток (старый JSON без поля — фолбэк)
            snapshot.weekDays = readWeekDays(json.optJSONArray("weekDays"));

            JSONArray tasks = json.optJSONArray("tasks");
            if (tasks != null) {
                for (int index = 0; index < tasks.length(); index += 1) {
                    JSONObject item = tasks.optJSONObject(index);
                    if (item == null) continue;

                    Task task = readTask(item);
                    if (task.date.isEmpty() || task.title.isEmpty()) continue;
                    snapshot.tasks.add(task);
                }
            }

            // Блок «Задачи на сегодня»: до трёх строк и счётчик «+N»
            snapshot.nextWorkShiftText = json.optString("nextWorkShiftText", "").trim();
            if (json.has("todayTasks")) {
                snapshot.todayTasks = readTodayTasks(json.optJSONArray("todayTasks"));
                snapshot.todayTotalCount = json.optInt("todayTotalCount", snapshot.todayTasks.size());
                snapshot.moreEventsCount = json.optInt(
                    "moreEventsCount",
                    Math.max(0, snapshot.todayTotalCount - snapshot.todayTasks.size())
                );
            } else {
                // Старый JSON без todayTasks: собираем сегодняшние задачи сами
                applyLegacyTodayTasks(snapshot);
            }
        } catch (Exception error) {
            // Любые проблемы со старым/битым снимком в SharedPreferences — только лог
            Log.e(TAG, "Некорректный снимок виджета", error);
        }

        return snapshot;
    }

    /** Одна задача из снимка: время, название, цвет категории и признак «готово». */
    private static Task readTask(JSONObject item) {
        Task task = new Task();
        task.date = item.optString("date", "").trim();
        task.time = item.optString("time", "").trim();
        task.title = item.optString("title", "").trim();
        task.category = item.optString("category", "").trim();
        task.categoryColor = item.optString("categoryColor", "").trim();
        task.done = item.optBoolean("done", false);
        task.past = isPastMoreThan(task.time, PAST_GRACE_MINUTES);
        return task;
    }

    /** Готовый список задач на сегодня: не больше трёх строк. */
    private static List<Task> readTodayTasks(JSONArray raw) {
        List<Task> rows = new ArrayList<>();
        if (raw == null) return rows;

        for (int index = 0; index < raw.length() && rows.size() < TODAY_TASK_ROWS; index += 1) {
            JSONObject item = raw.optJSONObject(index);
            if (item == null) continue;

            Task task = readTask(item);
            if (task.title.isEmpty()) continue;
            // В блоке «на сегодня» дата не передаётся — это всегда текущий день
            if (task.date.isEmpty()) task.date = todayIso();
            rows.add(task);
        }

        return rows;
    }

    /**
     * Совместимость со старым JSON: если поля todayTasks нет, берём сегодняшние
     * задачи из общего списка и считаем, сколько ещё не влезло в три строки.
     */
    private static void applyLegacyTodayTasks(Snapshot snapshot) {
        try {
            String today = todayIso();
            List<Task> rows = new ArrayList<>();
            int total = 0;

            for (Task task : snapshot.tasks) {
                if (task == null || !today.equals(task.date)) continue;
                total += 1;
                if (rows.size() < TODAY_TASK_ROWS) rows.add(task);
            }

            snapshot.todayTasks = rows;
            snapshot.todayTotalCount = total;
            snapshot.moreEventsCount = Math.max(0, total - rows.size());
        } catch (Exception error) {
            // Старый/битый JSON: оставляем пустой блок задач вместо падения виджета
            Log.e(TAG, "Не удалось собрать задачи на сегодня из старого снимка", error);
            snapshot.todayTasks = new ArrayList<>();
            snapshot.todayTotalCount = 0;
            snapshot.moreEventsCount = 0;
        }
    }

    /**
     * Полоска недели из снимка: массив weekDays (ровно 7 объектов, скользящие
     * дни «сегодня + 6»). Если JSON старый и поля нет — безопасно собираем
     * пустую неделю начиная с сегодня, чтобы виджет не падал.
     */
    private static List<ShiftDay> readWeekDays(JSONArray raw) {
        List<ShiftDay> days = new ArrayList<>();
        if (raw == null || raw.length() == 0) return buildFallbackWeek();

        for (int index = 0; index < raw.length() && index < 7; index += 1) {
            JSONObject item = raw.optJSONObject(index);
            ShiftDay day = new ShiftDay();

            if (item != null) {
                day.weekday = item.optString("weekday", "").trim();
                day.day = item.optString("day", "").trim();
                day.mark = normalizeShiftMark(item.optString("shift", "").trim());
                day.isWorking = item.optBoolean("isWorking", false);
                day.isToday = item.optBoolean("isToday", false);
            }

            if (TextUtils.isEmpty(day.weekday)) day.weekday = weekdayTitle(index);
            if (TextUtils.isEmpty(day.mark)) day.mark = SHIFT_NONE;
            days.add(day);
        }

        // Снимок короче семи плиток — дополняем нейтральными днями
        List<ShiftDay> fallback = buildFallbackWeek();
        while (days.size() < 7) {
            ShiftDay filler = new ShiftDay();
            filler.weekday = fallback.get(days.size()).weekday;
            filler.day = fallback.get(days.size()).day;
            filler.mark = SHIFT_NONE;
            days.add(filler);
        }

        return days;
    }

    /**
     * Пустая полоска «сегодня + 6 дней» по системным часам: даты и «сегодня»
     * верные, смен нет. Используется, если в SharedPreferences старый JSON.
     */
    static List<ShiftDay> buildFallbackWeek() {
        List<ShiftDay> days = new ArrayList<>();
        Calendar calendar = Calendar.getInstance();

        for (int index = 0; index < 7; index += 1) {
            ShiftDay day = new ShiftDay();
            day.weekday = weekdayTitle(calendar);
            day.day = String.valueOf(calendar.get(Calendar.DAY_OF_MONTH));
            day.mark = SHIFT_NONE;
            day.isWorking = false;
            day.isToday = index == 0;
            days.add(day);
            calendar.add(Calendar.DAY_OF_YEAR, 1);
        }

        return days;
    }

    /** «ПН»…«ВС» для даты календаря (понедельник — первый день недели). */
    static String weekdayTitle(Calendar calendar) {
        int index = (calendar.get(Calendar.DAY_OF_WEEK) + 5) % 7;
        return WEEKDAY_TITLES[index];
    }

    /** «ПН»…«ВС» для сегодня + offset дней. */
    private static String weekdayTitle(int plusDays) {
        Calendar calendar = Calendar.getInstance();
        calendar.add(Calendar.DAY_OF_YEAR, plusDays);
        return weekdayTitle(calendar);
    }

    /** Метка смены из снимка: «Р»/«Д»/«Н»/«В» либо полный id, иначе «·». */
    static String normalizeShiftMark(String raw) {
        if (raw == null) return SHIFT_NONE;

        String mark = raw.trim();
        if (mark.isEmpty()) return SHIFT_NONE;
        if (SHIFT_WORK.equals(mark) || "work".equalsIgnoreCase(mark)) return SHIFT_WORK;
        if (SHIFT_DAY.equals(mark) || "day".equalsIgnoreCase(mark)) return SHIFT_DAY;
        if (SHIFT_NIGHT.equals(mark) || "night".equalsIgnoreCase(mark)) return SHIFT_NIGHT;
        if (SHIFT_OFF.equals(mark) || "off".equalsIgnoreCase(mark)) return SHIFT_OFF;

        return SHIFT_NONE;
    }

    /** «Гомель, Gomelskaya Oblast» → «Гомель»: обрезаем регион и страну. */
    static String shortenCity(String raw) {
        if (TextUtils.isEmpty(raw)) return "";

        int comma = raw.indexOf(',');
        if (comma <= 0) return raw;

        String head = raw.substring(0, comma).trim();
        return head.isEmpty() ? raw : head;
    }

    /* ===== Выбор погодной анимации и оттенка стекла ===== */

    /**
     * Три кадра анимации по WMO-коду Open-Meteo:
     *   0        → солнце (ночью — месяц);
     *   1, 2     → солнце за облаком (ночью код 1 — месяц);
     *   3, 45, 48→ облака;
     *   51..67, 80..82 → дождь;
     *   71..77, 85, 86 → снег;
     *   95..99   → гроза;
     *   прочее   → солнце за облаком днём и месяц ночью.
     */
    static int[] pickWeatherFrames(int code, boolean isDay) {
        if (code == 0) return isDay ? FRAMES_SUN : FRAMES_MOON;
        if (code == 1) return isDay ? FRAMES_PARTLY : FRAMES_MOON;
        if (code == 2) return FRAMES_PARTLY;
        if (code == 3 || code == 45 || code == 48) return FRAMES_CLOUD;
        if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return FRAMES_RAIN;
        if ((code >= 71 && code <= 77) || code == 85 || code == 86) return FRAMES_SNOW;
        if (code >= 95 && code <= 99) return FRAMES_STORM;

        return isDay ? FRAMES_PARTLY : FRAMES_MOON;
    }

    /** Динамический Aero-оттенок стекла под погоду. */
    static int pickBackgroundRes(int code, boolean isDay) {
        if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82) || (code >= 95 && code <= 99)) {
            return R.drawable.widget_aero_bg_rain;
        }

        if ((code >= 71 && code <= 77) || code == 85 || code == 86) {
            return R.drawable.widget_aero_bg_snow;
        }

        if (isDay && (code == 0 || code == 1 || code == 2)) {
            return R.drawable.widget_aero_bg_sun;
        }

        return R.drawable.widget_aero_bg;
    }

    /**
     * Фон корня под выбранный стиль прозрачности:
     *   floating → полностью прозрачный, без общей рамки;
     *   solid    → плотный глянцевый Aero;
     *   glass    → лёгкое стекло с динамическим оттенком погоды.
     */
    static int pickRootBackgroundRes(String widgetStyle, int code, boolean isDay) {
        if (STYLE_FLOATING.equals(widgetStyle)) return R.drawable.widget_aero_bg_floating;
        if (STYLE_SOLID.equals(widgetStyle)) return R.drawable.widget_aero_bg_solid;

        return pickBackgroundRes(code, isDay);
    }

    /** Подложка строки задачи под выбранный стиль виджета. */
    static int pickTaskChipRes(String widgetStyle) {
        if (STYLE_FLOATING.equals(widgetStyle)) return R.drawable.widget_task_chip_floating;
        if (STYLE_SOLID.equals(widgetStyle)) return R.drawable.widget_task_chip_solid;

        return R.drawable.widget_task_chip;
    }

    /**
     * Точка категории события: цвет приходит из EVENT_CATEGORIES (state.js),
     * поэтому подбираем соответствующий drawable, а неизвестный цвет сводим
     * к нейтральной точке. Так RemoteViews не требует setColorFilter.
     */
    static int pickEventDotRes(String categoryColor) {
        String color = categoryColor == null ? "" : categoryColor.trim().toLowerCase(Locale.US);

        switch (color) {
            case CATEGORY_COLOR_PERSONAL:
                return R.drawable.widget_event_dot_personal;
            case CATEGORY_COLOR_IMPORTANT:
                return R.drawable.widget_event_dot_important;
            case CATEGORY_COLOR_BIRTHDAY:
                return R.drawable.widget_event_dot_birthday;
            case CATEGORY_COLOR_HEALTH:
                return R.drawable.widget_event_dot_health;
            case CATEGORY_COLOR_WORK:
                return R.drawable.widget_event_dot_work;
            default:
                return R.drawable.widget_event_dot;
        }
    }

    /** Любое неизвестное значение widgetStyle из JS сводим к «лёгкому стеклу». */
    static String normalizeWidgetStyle(String raw) {
        String style = raw == null ? "" : raw.trim().toLowerCase(Locale.US);
        if (STYLE_SOLID.equals(style)) return STYLE_SOLID;
        if (STYLE_FLOATING.equals(style)) return STYLE_FLOATING;

        return STYLE_GLASS;
    }

    /**
     * Фон плитки недельной полоски по метке смены:
     *   Р — янтарная, Д — голубая, Н — индиго, В — мягкая зелёная,
     *   без смены — нейтральное стекло. Сегодняшний день получает вариант
     *   с яркой светлой рамкой.
     */
    static int pickShiftTileRes(String mark, boolean isToday) {
        String shift = normalizeShiftMark(mark);

        if (SHIFT_WORK.equals(shift)) {
            return isToday ? R.drawable.widget_shift_tile_work_today : R.drawable.widget_shift_tile_work;
        }
        if (SHIFT_DAY.equals(shift)) {
            return isToday ? R.drawable.widget_shift_tile_day_today : R.drawable.widget_shift_tile_day;
        }
        if (SHIFT_NIGHT.equals(shift)) {
            return isToday ? R.drawable.widget_shift_tile_night_today : R.drawable.widget_shift_tile_night;
        }
        if (SHIFT_OFF.equals(shift)) {
            return isToday ? R.drawable.widget_shift_tile_off_today : R.drawable.widget_shift_tile_off;
        }

        return isToday ? R.drawable.widget_shift_tile_today : R.drawable.widget_shift_tile;
    }

    /* ===== Выбор задач: сегодня по времени, затем ближайшее завтра ===== */

    private static List<Task> selectTasks(List<Task> all, int limit) {
        String today = todayIso();
        String tomorrow = dateIso(1);

        List<Task> todayTasks = new ArrayList<>();
        List<Task> tomorrowTasks = new ArrayList<>();

        for (Task task : all) {
            if (today.equals(task.date)) {
                todayTasks.add(task);
            } else if (tomorrow.equals(task.date)) {
                task.tomorrow = true;
                tomorrowTasks.add(task);
            }
        }

        sortByTime(todayTasks);
        sortByTime(tomorrowTasks);

        // Прошедшие более чем на 30 минут задачи смещаем вниз, но не выбрасываем
        List<Task> upcoming = new ArrayList<>();
        List<Task> passed = new ArrayList<>();
        for (Task task : todayTasks) {
            if (isPastMoreThan(task.time, PAST_GRACE_MINUTES)) {
                task.past = true;
                passed.add(task);
            } else {
                upcoming.add(task);
            }
        }

        List<Task> ordered = new ArrayList<>();
        ordered.addAll(upcoming);
        ordered.addAll(passed);
        ordered.addAll(tomorrowTasks);

        if (ordered.size() > limit) {
            return new ArrayList<>(ordered.subList(0, limit));
        }
        return ordered;
    }

    private static void sortByTime(List<Task> tasks) {
        Collections.sort(tasks, new Comparator<Task>() {
            @Override
            public int compare(Task left, Task right) {
                return sortKey(left.time).compareTo(sortKey(right.time));
            }
        });
    }

    /** Записи без времени («весь день») идут после задач с точным временем. */
    private static String sortKey(String time) {
        return TextUtils.isEmpty(time) ? "99:99" : time;
    }

    private static boolean isPastMoreThan(String time, int minutes) {
        if (TextUtils.isEmpty(time) || time.length() < 5) return false;

        int hour;
        int minute;
        try {
            hour = Integer.parseInt(time.substring(0, 2));
            minute = Integer.parseInt(time.substring(3, 5));
        } catch (NumberFormatException error) {
            return false;
        }

        Calendar now = Calendar.getInstance();
        int nowMinutes = now.get(Calendar.HOUR_OF_DAY) * 60 + now.get(Calendar.MINUTE);
        int taskMinutes = hour * 60 + minute;
        return nowMinutes - taskMinutes > minutes;
    }

    /* ===== Клики: тело виджета и кнопка микрофона ===== */

    private static void attachClicks(Context context, RemoteViews views) {
        views.setOnClickPendingIntent(
            R.id.widget_root,
            widgetIntent(context, ACTION_CALENDAR, DEEP_LINK_CALENDAR, REQUEST_CALENDAR)
        );
        views.setOnClickPendingIntent(
            R.id.widget_mic_btn,
            widgetIntent(context, ACTION_VOICE, DEEP_LINK_VOICE, REQUEST_VOICE)
        );
    }

    private static PendingIntent widgetIntent(Context context, String action, String deepLink, int requestCode) {
        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(deepLink), context, MainActivity.class);
        intent.putExtra(EXTRA_WIDGET_ACTION, action);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK
            | Intent.FLAG_ACTIVITY_CLEAR_TOP
            | Intent.FLAG_ACTIVITY_SINGLE_TOP);

        return PendingIntent.getActivity(
            context,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }

    /**
     * Достаёт действие виджета из Intent: extra "aero_widget_action"
     * или deep link aerocalendar://voice | aerocalendar://calendar.
     */
    public static String readWidgetAction(Intent intent) {
        if (intent == null) return null;

        String extra = intent.getStringExtra(EXTRA_WIDGET_ACTION);
        if (ACTION_VOICE.equals(extra) || ACTION_CALENDAR.equals(extra)) return extra;

        Uri data = intent.getData();
        if (data == null || !"aerocalendar".equals(data.getScheme())) return null;

        String host = data.getHost();
        if (ACTION_VOICE.equals(host) || ACTION_CALENDAR.equals(host)) return host;

        String path = data.getPath();
        if (path == null) return null;

        String cleaned = path.replace("/", "").trim();
        if (ACTION_VOICE.equals(cleaned) || ACTION_CALENDAR.equals(cleaned)) return cleaned;

        return null;
    }

    /* ===== Модели снимка ===== */

    private static class Snapshot {

        String tempText = "--°";
        String weatherDesc = "";
        String city = "";
        int weatherCode = -1;
        boolean isDay = true;
        String widgetStyle = STYLE_GLASS;
        /** «Рабочий» / «День» / «Ночь» / «Выходной» / '' для компактного макета. */
        String todayShiftLabel = "";
        /** «След. смена: пн 4 (Р)» — подсказка, если смен в полоске нет. */
        String nextWorkShiftText = "";
        /** Общий список задач на 3 дня — для компактной строки 4×1. */
        final List<Task> tasks = new ArrayList<>();
        /** До трёх задач именно на сегодня для блока строк 1–3. */
        List<Task> todayTasks = new ArrayList<>();
        /** Сколько всего задач на сегодня и сколько не влезло в три строки. */
        int todayTotalCount = 0;
        int moreEventsCount = 0;
        /** Семь плиток «сегодня + 6 дней»; без данных — пустая неделя от сегодня. */
        List<ShiftDay> weekDays = buildFallbackWeek();
    }

    /** Один день недельной полоски смен в виджете. */
    private static class ShiftDay {

        String weekday = "";
        String day = "";
        String mark = SHIFT_NONE;
        boolean isWorking = false;
        boolean isToday = false;
    }

    private static class Task {

        String date = "";
        String time = "";
        String title = "";
        String category = "";
        /** Цвет точки категории из EVENT_CATEGORIES (state.js). */
        String categoryColor = "";
        boolean done = false;
        boolean tomorrow = false;
        boolean past = false;

        String timeText(Context context) {
            return TextUtils.isEmpty(time) ? context.getString(R.string.aero_widget_all_day) : time;
        }

        String lineText(Context context) {
            StringBuilder builder = new StringBuilder();
            if (tomorrow) builder.append(context.getString(R.string.aero_widget_tomorrow)).append(" · ");
            if (!TextUtils.isEmpty(time)) builder.append(time).append(" · ");
            builder.append(title);
            return builder.toString();
        }
    }
}
