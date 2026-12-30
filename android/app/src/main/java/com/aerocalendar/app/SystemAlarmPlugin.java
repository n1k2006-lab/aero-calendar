package com.aerocalendar.app;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.provider.AlarmClock;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.ArrayList;

/**
 * SystemAlarm — мост к системному приложению «Часы» Android.
 *
 * Будильники и таймеры ставятся через AlarmClock API: звонок и фон остаются
 * на совести системного приложения, а Aero Calendar только передаёт параметры.
 */
@CapacitorPlugin(name = "SystemAlarm")
public class SystemAlarmPlugin extends Plugin {

    private static final String ERROR_CLOCK_MISSING =
        "Не удалось открыть системные «Часы»: приложение будильника не найдено на этом устройстве.";
    private static final String ERROR_NO_ACTIVITY =
        "Плагин «Часы» доступен только внутри приложения Aero Calendar.";
    private static final String DEFAULT_ALARM_MESSAGE = "Aero Calendar";
    private static final String DEFAULT_TIMER_MESSAGE = "Таймер Aero Calendar";

    /**
     * Ставит будильник в системных «Часах».
     * days — дни недели в формате java.util.Calendar: 1 = Вс, 2 = Пн … 7 = Сб.
     */
    @PluginMethod
    public void setAlarm(PluginCall call) {
        Integer hour = call.getInt("hour");
        Integer minutes = call.getInt("minutes");

        if (hour == null || minutes == null || hour < 0 || hour > 23 || minutes < 0 || minutes > 59) {
            call.reject("Некорректное время будильника: ожидаются hour (0–23) и minutes (0–59).");
            return;
        }

        Intent intent = new Intent(AlarmClock.ACTION_SET_ALARM);
        intent.putExtra(AlarmClock.EXTRA_HOUR, hour.intValue());
        intent.putExtra(AlarmClock.EXTRA_MINUTES, minutes.intValue());

        String message = call.getString("message");
        intent.putExtra(
            AlarmClock.EXTRA_MESSAGE,
            message != null && !message.trim().isEmpty() ? message.trim() : DEFAULT_ALARM_MESSAGE
        );

        Boolean vibrate = call.getBoolean("vibrate", Boolean.TRUE);
        Boolean skipUi = call.getBoolean("skipUi", Boolean.TRUE);
        intent.putExtra(AlarmClock.EXTRA_VIBRATE, vibrate != null && vibrate.booleanValue());
        intent.putExtra(AlarmClock.EXTRA_SKIP_UI, skipUi == null || skipUi.booleanValue());

        ArrayList<Integer> days = readCalendarDays(call.getArray("days"));
        if (!days.isEmpty()) {
            intent.putIntegerArrayListExtra(AlarmClock.EXTRA_DAYS, days);
        }

        startClockIntent(call, intent);
    }

    /** Запускает таймер обратного отсчёта в системных «Часах». */
    @PluginMethod
    public void setTimer(PluginCall call) {
        Integer seconds = call.getInt("seconds");

        if (seconds == null || seconds <= 0) {
            call.reject("Некорректная длительность таймера: ожидается seconds > 0.");
            return;
        }

        Intent intent = new Intent(AlarmClock.ACTION_SET_TIMER);
        intent.putExtra(AlarmClock.EXTRA_LENGTH, seconds.intValue());

        String message = call.getString("message");
        intent.putExtra(
            AlarmClock.EXTRA_MESSAGE,
            message != null && !message.trim().isEmpty() ? message.trim() : DEFAULT_TIMER_MESSAGE
        );

        Boolean skipUi = call.getBoolean("skipUi", Boolean.TRUE);
        intent.putExtra(AlarmClock.EXTRA_SKIP_UI, skipUi == null || skipUi.booleanValue());

        startClockIntent(call, intent);
    }

    /** Открывает системный список будильников. */
    @PluginMethod
    public void showAlarms(PluginCall call) {
        startClockIntent(call, new Intent(AlarmClock.ACTION_SHOW_ALARMS));
    }

    /**
     * Открывает системный список таймеров.
     * Не все прошивки поддерживают ACTION_SHOW_TIMERS — тогда показываем будильники.
     */
    @PluginMethod
    public void showTimers(PluginCall call) {
        if (getActivity() == null) {
            call.reject(ERROR_NO_ACTIVITY);
            return;
        }

        try {
            getActivity().startActivity(new Intent(AlarmClock.ACTION_SHOW_TIMERS));
            resolveOk(call);
        } catch (ActivityNotFoundException | SecurityException error) {
            startClockIntent(call, new Intent(AlarmClock.ACTION_SHOW_ALARMS));
        }
    }

    /** Дни из JS (state.js: 1 = Пн … 7 = Вс) → java.util.Calendar (1 = Вс … 7 = Сб). */
    private ArrayList<Integer> readCalendarDays(JSArray rawDays) {
        ArrayList<Integer> days = new ArrayList<>();
        if (rawDays == null) {
            return days;
        }

        for (int index = 0; index < rawDays.length(); index += 1) {
            int day = rawDays.optInt(index, 0);
            if (day >= 1 && day <= 7 && !days.contains(day)) {
                days.add(day);
            }
        }

        return days;
    }

    private void startClockIntent(PluginCall call, Intent intent) {
        if (getActivity() == null) {
            call.reject(ERROR_NO_ACTIVITY);
            return;
        }

        try {
            getActivity().startActivity(intent);
            resolveOk(call);
        } catch (ActivityNotFoundException | SecurityException error) {
            call.reject(ERROR_CLOCK_MISSING, error);
        }
    }

    private void resolveOk(PluginCall call) {
        JSObject result = new JSObject();
        result.put("ok", true);
        call.resolve(result);
    }
}
