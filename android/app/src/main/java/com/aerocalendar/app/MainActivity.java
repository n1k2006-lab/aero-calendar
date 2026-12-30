package com.aerocalendar.app;

import android.content.Intent;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.webkit.WebView;

import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    /**
     * Тёмно-ледяной фон Aero: совпадает с windowBackground темы (#081624).
     * Пока WebView грузит первый кадр, экран остаётся тёмным — белой
     * вспышки при холодном старте нет.
     */
    private static final String AERO_START_BACKGROUND = "#081624";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Локальные плагины «Часы», «AeroWidget» и «AeroHaptics» регистрируем строго до super.onCreate(),
        // иначе мост не увидит их в списке плагинов.
        registerPlugin(SystemAlarmPlugin.class);
        registerPlugin(AeroWidgetPlugin.class);
        registerPlugin(AeroHapticsPlugin.class);

        // Клик по виджету может прийти до загрузки JS — контекст нужен заранее
        AeroWidgetPlugin.setAppContext(getApplicationContext());

        super.onCreate(savedInstanceState);

        // Полный edge-to-edge сверху и снизу: контент рисуется под статус-баром
        // и под полосой жестов, а отступы считает CSS через safe-area.
        applyEdgeToEdge();
        paintWebViewBackground();

        handleWidgetIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleWidgetIntent(intent);
    }

    /**
     * Прозрачные системные бары со светлыми иконками и без серой подложки
     * под нижней полосой жестов (setNavigationBarContrastEnforced(false) на API 29+).
     */
    private void applyEdgeToEdge() {
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);

        getWindow().setStatusBarColor(Color.TRANSPARENT);
        getWindow().setNavigationBarColor(Color.TRANSPARENT);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            getWindow().setNavigationBarContrastEnforced(false);
            getWindow().setStatusBarContrastEnforced(false);
        }

        WindowInsetsControllerCompat controller =
            WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        if (controller != null) {
            controller.setAppearanceLightStatusBars(false);
            controller.setAppearanceLightNavigationBars(false);
        }
    }

    /** Убирает белую вспышку WebView: фон подстраивается под тёмный Aero-старт. */
    private void paintWebViewBackground() {
        if (getBridge() == null) return;

        WebView webView = getBridge().getWebView();
        if (webView == null) return;

        webView.setBackgroundColor(Color.parseColor(AERO_START_BACKGROUND));
    }

    /**
     * Виджет открывает приложение через extra aero_widget_action
     * или deep link aerocalendar://voice | aerocalendar://calendar.
     * Действие откладывается в SharedPreferences и уходит в JS,
     * когда мост готов (холодный и тёплый запуск).
     */
    private void handleWidgetIntent(Intent intent) {
        String action = AeroWidgetProvider.readWidgetAction(intent);
        if (action == null) return;

        AeroWidgetPlugin.dispatchAction(this, action);
    }
}

