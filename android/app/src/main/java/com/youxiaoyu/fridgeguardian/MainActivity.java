package com.getcapacitor.myapp;

import android.Manifest;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // 注册自定义插件（必须在 super.onCreate 之前）。
        // 用 try/catch 兜底：即使注册失败也不能影响 APP 启动，前端会自动降级。
        try {
            registerPlugin(VoiceInputPlugin.class);
            registerPlugin(ExpiryNotifyPlugin.class);
        } catch (Throwable ignored) {
        }
        super.onCreate(savedInstanceState);

        // 安卓 13+ 发通知要动态申请；老版本manifest里的权限就够
        try {
            if (Build.VERSION.SDK_INT >= 33
                    && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 2001);
            }
        } catch (Throwable ignored) {
        }

        // 每天 08:00 的过期提醒
        ExpiryNotifier.schedule(this);
    }
}
