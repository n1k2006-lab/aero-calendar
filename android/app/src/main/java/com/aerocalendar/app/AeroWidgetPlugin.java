package com.aerocalendar.app;

import android.content.Context;
import android.content.SharedPreferences;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * AeroWidget — мост между JS и нативным виджетом рабочего стола.
 *
 *  - updateSnapshot(snapshot)  — сохраняет JSON-снимок и мгновенно обновляет виджеты;
 *  - consumePendingAction()    — отдаёт и очищает отложенное действие ("voice"/"calendar"),
 *    чтобы холодный запуск с кнопки микрофона сработал после загрузки JS;
 *  - dispatchAction(action)    — вызывает MainActivity при клике по виджету:
 *    сохраняет действие в SharedPreferences и, если плагин уже загружен
 *    (тёплый запуск из фона), сразу отправляет событие widgetAction.
 */
@CapacitorPlugin(name = "AeroWidget")
public class AeroWidgetPlugin extends Plugin {

    public static final String PREFS_NAME = "aero_widget_prefs";
    public static final String KEY_SNAPSHOT = "snapshot_json";
    public static final String KEY_PENDING_ACTION = "pending_action";

    /** Загруженный экземпляр плагина: нужен для notifyListeners из статики. */
    private static AeroWidgetPlugin instance = null;

    /** Контекст приложения на случай, если мост ещё не готов. */
    private static Context appContext = null;

    @Override
    public void load() {
        instance = this;
        try {
            appContext = getContext().getApplicationContext();
        } catch (Exception error) {
            // мост ещё не привязан — контекст подставит MainActivity
        }
    }

    @Override
    protected void handleOnDestroy() {
        if (instance == this) instance = null;
        super.handleOnDestroy();
    }

    /** Сохраняет JSON-снимок и обновляет все экземпляры виджета. */
    @PluginMethod
    public void updateSnapshot(PluginCall call) {
        String snapshot = call.getString("snapshot");
        if (snapshot == null) {
            call.reject("Ожидается строка snapshot с JSON-снимком виджета.");
            return;
        }

        try {
            prefs(getContext()).edit().putString(KEY_SNAPSHOT, snapshot).apply();
            AeroWidgetProvider.updateAllWidgets(getContext());
        } catch (Exception error) {
            call.reject("Не удалось сохранить снимок виджета: " + describe(error));
            return;
        }

        JSObject result = new JSObject();
        result.put("ok", true);
        call.resolve(result);
    }

    /** Отдаёт и очищает отложенное действие виджета (voice / calendar / null). */
    @PluginMethod
    public void consumePendingAction(PluginCall call) {
        String action = null;

        try {
            SharedPreferences preferences = prefs(getContext());
            action = preferences.getString(KEY_PENDING_ACTION, null);
            if (action != null) {
                preferences.edit().remove(KEY_PENDING_ACTION).apply();
            }
        } catch (Exception error) {
            call.reject("Не удалось прочитать действие виджета: " + describe(error));
            return;
        }

        JSObject result = new JSObject();
        result.put("action", action == null ? org.json.JSONObject.NULL : action);
        call.resolve(result);
    }

    /* ===== Статические точки входа для MainActivity и виджета ===== */

    /** Привязывает контекст приложения: вызывается из MainActivity до super.onCreate(). */
    public static void setAppContext(Context context) {
        if (context == null) return;
        appContext = context.getApplicationContext();
    }

    /** Клик по виджету: сохраняет действие и уведомляет JS, если мост уже жив. */
    public static void dispatchAction(String action) {
        dispatchAction(appContext, action);
    }

    /**
     * То же самое, но с явным контекстом — гарантирует запись действия
     * даже при холодном старте, когда плагин ещё не успел загрузиться.
     */
    public static void dispatchAction(Context context, String action) {
        if (action == null || action.trim().isEmpty()) return;
        if (!AeroWidgetProvider.ACTION_VOICE.equals(action)
            && !AeroWidgetProvider.ACTION_CALENDAR.equals(action)) {
            return;
        }

        Context target = context != null
            ? context.getApplicationContext()
            : (appContext != null ? appContext : null);

        if (target != null) {
            try {
                prefs(target).edit().putString(KEY_PENDING_ACTION, action).apply();
            } catch (Exception error) {
                // без prefs действие всё равно уйдёт в тёплый JS
            }
        }

        AeroWidgetPlugin plugin = instance;
        if (plugin != null) {
            JSObject data = new JSObject();
            data.put("action", action);
            plugin.notifyListeners("widgetAction", data);
        }
    }

    /* ===== Вспомогательные методы ===== */

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    private static String describe(Exception error) {
        if (error == null) return "неизвестная ошибка";
        String message = error.getMessage();
        String simpleName = error.getClass().getSimpleName();
        return message == null || message.isEmpty() ? simpleName : simpleName + ": " + message;
    }
}
