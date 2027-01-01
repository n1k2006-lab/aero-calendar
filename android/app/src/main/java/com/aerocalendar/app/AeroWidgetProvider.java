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
import org.json.JSONException;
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
 * системные часы: крупный TextClock, цветная трёхкадровая анимация погоды
 * (ViewFlipper), динамический оттенок стекла под погоду и плашки задач.
 *
 * Три макета подбираются по OPTION_APPWIDGET_MIN_HEIGHT:
 *   &lt; 110dp   → widget_aero_compact (4×1)
 *   110..215  → widget_aero_medium  (4×2, основной режим)
 *   &gt;= 216dp → widget_aero_large   (4×3+)
 *
 * В RemoteViews используются только @RemoteView-классы: LinearLayout,
 * FrameLayout, TextView, ImageView, TextClock и ViewFlipper. Кадры погоды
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

    private static final int[] MEDIUM_ROWS = {
        R.id.widget_task_row_1, R.id.widget_task_row_2, R.id.widget_task_row_3,
    };
    private static final int[] MEDIUM_TIMES = {
        R.id.widget_task_time_1, R.id.widget_task_time_2, R.id.widget_task_time_3,
    };
    private static final int[] MEDIUM_DAYS = {
        R.id.widget_task_day_1, R.id.widget_task_day_2, R.id.widget_task_day_3,
    };
    private static final int[] MEDIUM_TITLES = {
        R.id.widget_task_title_1, R.id.widget_task_title_2, R.id.widget_task_title_3,
    };

    private static final int[] LARGE_ROWS = {
        R.id.widget_task_row_1, R.id.widget_task_row_2, R.id.widget_task_row_3,
        R.id.widget_task_row_4, R.id.widget_task_row_5, R.id.widget_task_row_6,
    };
    private static final int[] LARGE_TIMES = {
        R.id.widget_task_time_1, R.id.widget_task_time_2, R.id.widget_task_time_3,
        R.id.widget_task_time_4, R.id.widget_task_time_5, R.id.widget_task_time_6,
    };
    private static final int[] LARGE_DAYS = {
        R.id.widget_task_day_1, R.id.widget_task_day_2, R.id.widget_task_day_3,
        R.id.widget_task_day_4, R.id.widget_task_day_5, R.id.widget_task_day_6,
    };
    private static final int[] LARGE_TITLES = {
        R.id.widget_task_title_1, R.id.widget_task_title_2, R.id.widget_task_title_3,
        R.id.widget_task_title_4, R.id.widget_task_title_5, R.id.widget_task_title_6,
    };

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
            updateWidget(context, appWidgetManager, appWidgetId);
        }
    }

    @Override
    public void onAppWidgetOptionsChanged(Context context, AppWidgetManager appWidgetManager,
                                          int appWidgetId, Bundle newOptions) {
        updateWidget(context, appWidgetManager, appWidgetId);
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

        RemoteViews views = buildViews(context, mode, snapshot, tasks);
        attachClicks(context, views);

        try {
            manager.updateAppWidget(appWidgetId, views);
        } catch (Exception error) {
            Log.w(TAG, "Не удалось обновить виджет", error);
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
        bindTasks(views, context, tasks, mode, snapshot.widgetStyle);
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
        } catch (Exception error) {
            Log.w(TAG, "Не удалось нарисовать полоску смен", error);
        }
    }

    private static void bindTasks(RemoteViews views, Context context, List<Task> tasks, int mode, String widgetStyle) {
        int chipRes = pickTaskChipRes(widgetStyle);

        if (mode == MODE_LARGE) {
            bindRows(views, context, tasks, LARGE_ROWS, LARGE_TIMES, LARGE_DAYS, LARGE_TITLES, LARGE_TASKS, chipRes);
        } else {
            bindRows(views, context, tasks, MEDIUM_ROWS, MEDIUM_TIMES, MEDIUM_DAYS, MEDIUM_TITLES, MEDIUM_TASKS, chipRes);
        }

        boolean empty = tasks.isEmpty();
        views.setViewVisibility(R.id.widget_tasks_empty, empty ? View.VISIBLE : View.GONE);
        views.setTextViewText(R.id.widget_tasks_empty, context.getString(R.string.aero_widget_tasks_empty));
    }

    /** Заполняет фиксированные слоты строк и прячет всё, что не поместилось. */
    private static void bindRows(RemoteViews views, Context context, List<Task> tasks, int[] rows,
                                 int[] times, int[] days, int[] titles, int limit, int chipRes) {
        for (int index = 0; index < rows.length; index += 1) {
            // Подложка строки под выбранный стиль: лёгкая, плотная или парящая
            views.setInt(rows[index], "setBackgroundResource", chipRes);

            boolean visible = index < limit && index < tasks.size();

            if (!visible) {
                views.setViewVisibility(rows[index], View.GONE);
                continue;
            }

            Task task = tasks.get(index);
            views.setViewVisibility(rows[index], View.VISIBLE);
            views.setTextViewText(times[index], task.timeText(context));
            views.setTextViewText(titles[index], task.title);
            views.setTextColor(titles[index], task.past ? COLOR_PAST : COLOR_TITLE);

            boolean tomorrow = task.tomorrow;
            views.setTextViewText(days[index], context.getString(R.string.aero_widget_tomorrow));
            views.setViewVisibility(days[index], tomorrow ? View.VISIBLE : View.GONE);
        }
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
            // Полоска недели: 7 плиток ПН–ВС (старый JSON без поля — фолбэк)
            snapshot.weekDays = readWeekDays(json.optJSONArray("weekDays"));

            JSONArray tasks = json.optJSONArray("tasks");
            if (tasks == null) return snapshot;

            for (int index = 0; index < tasks.length(); index += 1) {
                JSONObject item = tasks.optJSONObject(index);
                if (item == null) continue;

                Task task = new Task();
                task.date = item.optString("date", "").trim();
                task.time = item.optString("time", "").trim();
                task.title = item.optString("title", "").trim();
                task.category = item.optString("category", "").trim();

                if (task.date.isEmpty() || task.title.isEmpty()) continue;
                snapshot.tasks.add(task);
            }
        } catch (JSONException error) {
            Log.w(TAG, "Некорректный снимок виджета", error);
        }

        return snapshot;
    }

    /**
     * Полоска недели из снимка: массив weekDays (ровно 7 объектов).
     * Если JSON старый и поля нет — безопасно собираем пустую текущую неделю
     * на стороне Android, чтобы виджет не падал и не обрезал плитки.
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

            if (TextUtils.isEmpty(day.weekday)) day.weekday = WEEKDAY_TITLES[index];
            if (TextUtils.isEmpty(day.mark)) day.mark = SHIFT_NONE;
            days.add(day);
        }

        // Снимок короче семи плиток — дополняем нейтральными днями
        while (days.size() < 7) {
            ShiftDay filler = new ShiftDay();
            filler.weekday = WEEKDAY_TITLES[days.size()];
            filler.mark = SHIFT_NONE;
            days.add(filler);
        }

        return days;
    }

    /**
     * Пустая текущая неделя ПН–ВС по системным часам: дата и «сегодня» верные,
     * смен нет. Используется, если SharedPreferences ещё хранит старый JSON.
     */
    static List<ShiftDay> buildFallbackWeek() {
        List<ShiftDay> days = new ArrayList<>();
        Calendar calendar = Calendar.getInstance();
        int mondayOffset = (calendar.get(Calendar.DAY_OF_WEEK) + 5) % 7;
        calendar.add(Calendar.DAY_OF_YEAR, -mondayOffset);

        for (int index = 0; index < 7; index += 1) {
            ShiftDay day = new ShiftDay();
            day.weekday = WEEKDAY_TITLES[index];
            day.day = String.valueOf(calendar.get(Calendar.DAY_OF_MONTH));
            day.mark = SHIFT_NONE;
            day.isWorking = false;
            day.isToday = index == mondayOffset;
            days.add(day);
            calendar.add(Calendar.DAY_OF_YEAR, 1);
        }

        return days;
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
        final List<Task> tasks = new ArrayList<>();
        /** Семь плиток недели ПН–ВС; без данных — пустая текущая неделя. */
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
