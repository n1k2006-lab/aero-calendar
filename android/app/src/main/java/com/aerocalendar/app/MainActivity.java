package com.aerocalendar.app;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Локальный плагин «Часы» регистрируем строго до super.onCreate(),
        // иначе мост не увидит его в списке плагинов.
        registerPlugin(SystemAlarmPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
