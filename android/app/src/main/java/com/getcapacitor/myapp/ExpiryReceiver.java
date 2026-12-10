package com.getcapacitor.myapp;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** 每天 08:00 的闹钟和开机广播都走这里，重新挂闹钟再检查一次清单。 */
public class ExpiryReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        ExpiryNotifier.schedule(context);
        ExpiryNotifier.checkAndNotify(context, false);
    }
}
