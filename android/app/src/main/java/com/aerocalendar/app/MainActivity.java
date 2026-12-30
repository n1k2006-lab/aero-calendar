package com.aerocalendar.app;

import android.content.Intent;
import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Локальные плагины «Часы» и «AeroWidget» регистрируем строго до super.onCreate(),
        // иначе мост не увидит их в списке плагинов.
        registerPlugin(SystemAlarmPlugin.class);
        registerPlugin(AeroWidgetPlugin.class);

        // Клик по виджету может прийти до загрузки JS — контекст нужен заранее
        AeroWidgetPlugin.setAppContext(getApplicationContext());

        super.onCreate(savedInstanceState);

        handleWidgetIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleWidgetIntent(intent);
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
