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
 * AeroWidgetProvider — адаптивный Aero Glass виджет рабочего стола.
 *
 * Три макета подбираются по OPTION_APPWIDGET_MIN_HEIGHT:
 *   &lt; 110dp  → widget_aero_compact (4×1)
 *   110..199 → widget_aero_medium  (4×2)
 *   &gt;= 200dp → widget_aero_large   (4×3+)
 *
 * Строки задач — фиксированные слоты LinearLayout/TextView с VISIBLE/GONE:
 * без RemoteViewsService и ListView, поэтому виджет мгновенно обновляется
 * на любом лаунчере и не зависит от фоновых адаптеров.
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
    private static final int HEIGHT_LARGE = 200;
    private static final int WIDTH_CITY = 220;

    /** Сколько строк задач помещается в каждый макет. */
    private static final int COMPACT_TASKS = 1;
    private static final int MEDIUM_TASKS = 3;
    private static final int LARGE_TASKS = 6;

    /** Прошедшие более чем на 30 минут задачи уходят вниз списка. */
    private static final int PAST_GRACE_MINUTES = 30;

    private static final int MODE_COMPACT = 0;
    private static final int MODE_MEDIUM = 1;
    private static final int MODE_LARGE = 2;

    private static final int COLOR_TITLE = 0xFFFFFFFF;
    private static final int COLOR_PAST = 0x8AFFFFFF;

    private static final Locale RU = new Locale("ru", "RU");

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
        int minWidth = options == null ? 0 : options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 0);

        int mode;
        if (minHeight >= HEIGHT_LARGE) mode = MODE_LARGE;
        else if (minHeight < HEIGHT_MEDIUM) mode = MODE_COMPACT;
        else mode = MODE_MEDIUM;

        boolean showCity = minWidth >= WIDTH_CITY;
        int limit = mode == MODE_COMPACT ? COMPACT_TASKS : (mode == MODE_LARGE ? LARGE_TASKS : MEDIUM_TASKS);

        Snapshot snapshot = readSnapshot(context);
        List<Task> tasks = selectTasks(snapshot.tasks, limit);

        RemoteViews views = buildViews(context, mode, snapshot, tasks, showCity);
        attachClicks(context, views);

        try {
            manager.updateAppWidget(appWidgetId, views);
        } catch (Exception error) {
            Log.w(TAG, "Не удалось обновить виджет", error);
        }
    }

    /* ===== Построение RemoteViews по выбранному макету ===== */

    private static RemoteViews buildViews(Context context, int mode, Snapshot snapshot,
                                          List<Task> tasks, boolean showCity) {
        int layoutRes;
        if (mode == MODE_COMPACT) layoutRes = R.layout.widget_aero_compact;
        else if (mode == MODE_LARGE) layoutRes = R.layout.widget_aero_large;
        else layoutRes = R.layout.widget_aero_medium;

        RemoteViews views = new RemoteViews(context.getPackageName(), layoutRes);
        Date now = new Date();

        // Дата и температура есть во всех трёх макетах
        views.setTextViewText(R.id.widget_date, dateText(now, mode));
        views.setTextViewText(R.id.widget_temp, snapshot.tempText);

        if (mode == MODE_COMPACT) {
            Task first = tasks.isEmpty() ? null : tasks.get(0);
            CharSequence line = first == null
                ? context.getString(R.string.aero_widget_tasks_empty)
                : first.lineText(context);
            views.setTextViewText(R.id.widget_task_line, line);
            return views;
        }

        if (mode == MODE_LARGE) {
            views.setTextViewText(R.id.widget_weekday, weekdayText(now));
            views.setTextViewText(R.id.widget_weather_desc, snapshot.weatherDesc);
        }

        views.setTextViewText(R.id.widget_weather_icon, snapshot.weatherEmoji);

        boolean cityVisible = showCity && !TextUtils.isEmpty(snapshot.city);
        views.setViewVisibility(R.id.widget_city, cityVisible ? View.VISIBLE : View.GONE);
        views.setTextViewText(R.id.widget_city, snapshot.city);

        bindTasks(views, context, tasks, mode);
        return views;
    }

    private static void bindTasks(RemoteViews views, Context context, List<Task> tasks, int mode) {
        if (mode == MODE_LARGE) {
            bindRows(views, context, tasks, LARGE_ROWS, LARGE_TIMES, LARGE_DAYS, LARGE_TITLES, LARGE_TASKS);
        } else {
            bindRows(views, context, tasks, MEDIUM_ROWS, MEDIUM_TIMES, MEDIUM_DAYS, MEDIUM_TITLES, MEDIUM_TASKS);
        }

        boolean empty = tasks.isEmpty();
        views.setViewVisibility(R.id.widget_tasks_empty, empty ? View.VISIBLE : View.GONE);
        views.setTextViewText(R.id.widget_tasks_empty, context.getString(R.string.aero_widget_tasks_empty));
    }

    /** Заполняет фиксированные слоты строк и прячет всё, что не поместилось. */
    private static void bindRows(RemoteViews views, Context context, List<Task> tasks, int[] rows,
                                 int[] times, int[] days, int[] titles, int limit) {
        for (int index = 0; index < rows.length; index += 1) {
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
            snapshot.weatherEmoji = json.optString("weatherEmoji", "").trim();
            snapshot.weatherDesc = json.optString("weatherDesc", "").trim();
            snapshot.city = json.optString("city", "").trim();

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

    /* ===== Дата и время (локаль ru-RU, системные часы) ===== */

    private static String dateText(Date now, int mode) {
        if (mode == MODE_COMPACT) {
            String day = new SimpleDateFormat("d MMM", RU).format(now).replace(".", "").trim();
            return day + " · " + weekdayShort(now);
        }
        if (mode == MODE_LARGE) {
            return new SimpleDateFormat("d MMMM", RU).format(now);
        }
        return new SimpleDateFormat("d MMMM, EEEE", RU).format(now);
    }

    private static String weekdayShort(Date now) {
        return capitalize(new SimpleDateFormat("EE", RU).format(now));
    }

    private static String weekdayText(Date now) {
        return capitalize(new SimpleDateFormat("EEEE", RU).format(now));
    }

    private static String capitalize(String value) {
        if (value == null || value.isEmpty()) return "";
        return value.substring(0, 1).toUpperCase(RU) + value.substring(1);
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
        String weatherEmoji = "";
        String weatherDesc = "";
        String city = "";
        final List<Task> tasks = new ArrayList<>();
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
