package com.getcapacitor.myapp;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // 注册自定义语音插件（必须在 super.onCreate 之前）。
        // 用 try/catch 兜底：即使注册失败也不能影响 APP 启动，前端会自动降级。
        try {
            registerPlugin(VoiceInputPlugin.class);
        } catch (Throwable ignored) {
        }
        super.onCreate(savedInstanceState);
    }
}
