package com.aerocalendar.app;

import android.os.Build;
import android.view.HapticFeedbackConstants;
import android.view.View;
import android.webkit.WebView;

import androidx.appcompat.app.AppCompatActivity;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * AeroHaptics — лёгкий тактильный отклик без сторонних библиотек.
 *
 * Разрешение VIBRATE не нужно: используется WebView.performHapticFeedback(),
 * который уважает системные настройки вибрации телефона (например, «Вибрация
 * при касании»). Флаг FLAG_IGNORE_VIEW_SETTING нужен, чтобы отклик работал
 * даже если у WebView отключён hapticFeedbackEnabled.
 *
 * Capacitor вызывает @PluginMethod в фоновом потоке, поэтому работа с View
 * выполняется строго через activity.runOnUiThread(...).
 */
@CapacitorPlugin(name = "AeroHaptics")
public class AeroHapticsPlugin extends Plugin {

    private static final String ERROR_NO_ACTIVITY =
        "Тактильный отклик доступен только внутри приложения Aero Calendar.";

    /** Стандартные стили: light (клик), medium (тумблер), heavy (диктовка). */
    @PluginMethod
    public void impact(PluginCall call) {
        String rawStyle = call.getString("style");
        final String style = rawStyle == null ? "light" : rawStyle.trim().toLowerCase();

        AppCompatActivity activity = getActivity();
        if (activity == null) {
            call.reject(ERROR_NO_ACTIVITY);
            return;
        }

        activity.runOnUiThread(() -> {
            try {
                View target = resolveTarget(activity);
                target.performHapticFeedback(
                    constantFor(style),
                    HapticFeedbackConstants.FLAG_IGNORE_VIEW_SETTING
                );

                JSObject result = new JSObject();
                result.put("ok", true);
                result.put("style", style);
                call.resolve(result);
            } catch (Exception error) {
                call.reject(describe(error));
            }
        });
    }

    /** Отклик отдаём WebView: он ближе к пользовательскому касанию контента. */
    private View resolveTarget(AppCompatActivity activity) {
        if (getBridge() != null) {
            WebView webView = getBridge().getWebView();
            if (webView != null) {
                return webView;
            }
        }
        return activity.getWindow().getDecorView();
    }

    /** Константы с учётом API: CLOCK_TICK (21+) и CONTEXT_CLICK (23+). */
    private int constantFor(String style) {
        if ("heavy".equals(style)) {
            return HapticFeedbackConstants.LONG_PRESS;
        }
        if ("medium".equals(style)) {
            return Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                ? HapticFeedbackConstants.CONTEXT_CLICK
                : HapticFeedbackConstants.VIRTUAL_KEY;
        }
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP
            ? HapticFeedbackConstants.CLOCK_TICK
            : HapticFeedbackConstants.KEYBOARD_TAP;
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
