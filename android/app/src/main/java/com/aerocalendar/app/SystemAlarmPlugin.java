package com.aerocalendar.app;

import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.provider.AlarmClock;

import androidx.appcompat.app.AppCompatActivity;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.ArrayList;

/**
 * SystemAlarm — мост к системному приложению «Часы» Android (AlarmClock API).
 *
 * Важно: Capacitor вызывает @PluginMethod в фоновом потоке «CapacitorPlugins»
 * (Bridge.taskHandler), поэтому любой startActivity() обязан выполняться через
 * getActivity().runOnUiThread(...) с флагом FLAG_ACTIVITY_NEW_TASK. Иначе
 * Android бросает AndroidRuntimeException, который Bridge не превращает в
 * reject — JS-промис зависает и кнопка «отрабатывает в пустоту».
 */
@CapacitorPlugin(name = "SystemAlarm")
public class SystemAlarmPlugin extends Plugin {

    private static final String ERROR_NO_ACTIVITY =
        "Плагин «Часы» доступен только внутри приложения Aero Calendar.";
    private static final String DEFAULT_ALARM_MESSAGE = "Aero Calendar";
    private static final String DEFAULT_TIMER_MESSAGE = "Таймер Aero Calendar";

    /** Популярные пакеты системных «Часов» для fallback на Android 11+. */
    private static final String[] CLOCK_PACKAGES = {
        "com.hihonor.deskclock",
        "com.huawei.deskclock",
        "com.google.android.deskclock",
        "com.android.deskclock",
        "com.sec.android.app.clockpackage",
        "com.miui.clock",
    };

    /** Диагностика: подтверждает, что Java-плагин реально зарегистрирован. */
    @PluginMethod
    public void ping(PluginCall call) {
        JSObject result = new JSObject();
        result.put("ok", true);
        result.put("sdk", Build.VERSION.SDK_INT);
        call.resolve(result);
    }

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

        final int alarmHour = hour.intValue();
        final int alarmMinutes = minutes.intValue();
        final String message = call.getString("message");
        final Boolean vibrate = call.getBoolean("vibrate", Boolean.TRUE);
        final Boolean skipUi = call.getBoolean("skipUi", Boolean.FALSE);
        final ArrayList<Integer> days = readCalendarDays(call.getArray("days"));

        boolean posted = runOnUi(() -> {
            Intent base = buildAlarmIntent(alarmHour, alarmMinutes, message, vibrate, skipUi);

            try {
                if (days.isEmpty()) {
                    startNow(base);
                    resolveOk(call);
                    return;
                }

                Intent withDays = new Intent(base);
                withDays.putIntegerArrayListExtra(AlarmClock.EXTRA_DAYS, days);
                try {
                    startNow(withDays);
                    resolveOk(call);
                } catch (Exception daysError) {
                    // Некоторые прошивки не понимают EXTRA_DAYS — ставим без повторения.
                    try {
                        startNow(base);
                        resolveOk(call);
                    } catch (Exception fallbackError) {
                        call.reject(describe(fallbackError) + " · повтор без дней: " + describe(daysError));
                    }
                }
            } catch (Exception error) {
                call.reject(describe(error));
            }
        });

        if (!posted) call.reject(ERROR_NO_ACTIVITY);
    }

    /** Запускает таймер обратного отсчёта в системных «Часах». */
    @PluginMethod
    public void setTimer(PluginCall call) {
        Integer seconds = call.getInt("seconds");

        if (seconds == null || seconds <= 0) {
            call.reject("Некорректная длительность таймера: ожидается seconds > 0.");
            return;
        }

        final int length = seconds.intValue();
        final String message = call.getString("message");
        final Boolean skipUi = call.getBoolean("skipUi", Boolean.FALSE);

        boolean posted = runOnUi(() -> {
            try {
                startNow(buildTimerIntent(length, message, skipUi));
                resolveOk(call);
            } catch (Exception error) {
                call.reject(describe(error));
            }
        });

        if (!posted) call.reject(ERROR_NO_ACTIVITY);
    }

    /** Открывает системный список будильников (с fallback на пакеты «Часов»). */
    @PluginMethod
    public void showAlarms(PluginCall call) {
        boolean posted = runOnUi(() -> {
            try {
                startNow(new Intent(AlarmClock.ACTION_SHOW_ALARMS));
                resolveOk(call);
            } catch (Exception error) {
                try {
                    if (openClockPackage()) {
                        resolveOk(call);
                        return;
                    }
                } catch (Exception fallbackError) {
                    call.reject(describe(error) + " · fallback: " + describe(fallbackError));
                    return;
                }
                call.reject(describe(error) + " · ни один пакет «Часов» не найден");
            }
        });

        if (!posted) call.reject(ERROR_NO_ACTIVITY);
    }

    /**
     * Открывает системный список таймеров.
     * SHOW_TIMERS → SHOW_ALARMS → запуск пакета «Часов» по известным именам.
     */
    @PluginMethod
    public void showTimers(PluginCall call) {
        boolean posted = runOnUi(() -> {
            try {
                startNow(new Intent(AlarmClock.ACTION_SHOW_TIMERS));
                resolveOk(call);
                return;
            } catch (Exception timersError) {
                try {
                    startNow(new Intent(AlarmClock.ACTION_SHOW_ALARMS));
                    resolveOk(call);
                    return;
                } catch (Exception alarmsError) {
                    try {
                        if (openClockPackage()) {
                            resolveOk(call);
                            return;
                        }
                    } catch (Exception fallbackError) {
                        call.reject(describe(timersError) + " · fallback: " + describe(fallbackError));
                        return;
                    }
                    call.reject(describe(timersError) + " · список будильников: " + describe(alarmsError));
                }
            }
        });

        if (!posted) call.reject(ERROR_NO_ACTIVITY);
    }

    /* ===== Вспомогательные методы ===== */

    private Intent buildAlarmIntent(int hour, int minutes, String message, Boolean vibrate, Boolean skipUi) {
        Intent intent = new Intent(AlarmClock.ACTION_SET_ALARM);
        intent.putExtra(AlarmClock.EXTRA_HOUR, hour);
        intent.putExtra(AlarmClock.EXTRA_MINUTES, minutes);
        intent.putExtra(AlarmClock.EXTRA_MESSAGE, prepareMessage(message, DEFAULT_ALARM_MESSAGE));
        intent.putExtra(AlarmClock.EXTRA_VIBRATE, vibrate == null || vibrate.booleanValue());

        // EXTRA_SKIP_UI кладём только при явной тихой установке,
        // иначе системные «Часы» откроют экран добавления будильника.
        if (skipUi != null && skipUi.booleanValue()) {
            intent.putExtra(AlarmClock.EXTRA_SKIP_UI, true);
        }

        return intent;
    }

    private Intent buildTimerIntent(int seconds, String message, Boolean skipUi) {
        Intent intent = new Intent(AlarmClock.ACTION_SET_TIMER);
        intent.putExtra(AlarmClock.EXTRA_LENGTH, seconds);
        intent.putExtra(AlarmClock.EXTRA_MESSAGE, prepareMessage(message, DEFAULT_TIMER_MESSAGE));

        if (skipUi != null && skipUi.booleanValue()) {
            intent.putExtra(AlarmClock.EXTRA_SKIP_UI, true);
        }

        return intent;
    }

    private String prepareMessage(String message, String fallback) {
        if (message != null && !message.trim().isEmpty()) {
            return message.trim();
        }
        return fallback;
    }

    /** Выполняет задачу в UI-потоке. false — активности нет (плагин не привязан). */
    private boolean runOnUi(Runnable task) {
        AppCompatActivity activity = getActivity();
        if (activity == null) {
            return false;
        }
        activity.runOnUiThread(task);
        return true;
    }

    /** Запуск Intent строго из UI-потока и обязательно с FLAG_ACTIVITY_NEW_TASK. */
    private void startNow(Intent intent) throws Exception {
        AppCompatActivity activity = getActivity();
        if (activity == null) {
            throw new IllegalStateException(ERROR_NO_ACTIVITY);
        }

        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        activity.startActivity(intent);
    }

    /** Fallback: открыть лаунчер первого найденного пакета «Часов». */
    private boolean openClockPackage() throws Exception {
        AppCompatActivity activity = getActivity();
        if (activity == null) {
            throw new IllegalStateException(ERROR_NO_ACTIVITY);
        }

        PackageManager manager = getContext().getPackageManager();
        for (String packageName : CLOCK_PACKAGES) {
            Intent launch = manager.getLaunchIntentForPackage(packageName);
            if (launch == null) {
                continue;
            }
            launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            activity.startActivity(launch);
            return true;
        }

        return false;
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

    private void resolveOk(PluginCall call) {
        JSObject result = new JSObject();
        result.put("ok", true);
        call.resolve(result);
    }

    /** Подробный текст ошибки: ClassName: message. */
    private String describe(Exception error) {
        if (error == null) {
            return "неизвестная ошибка";
        }

        String message = error.getMessage();
        String simpleName = error.getClass().getSimpleName();
        return message == null || message.isEmpty() ? simpleName : simpleName + ": " + message;
    }
}

