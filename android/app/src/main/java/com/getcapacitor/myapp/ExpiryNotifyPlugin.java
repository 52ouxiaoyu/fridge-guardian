package com.getcapacitor.myapp;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** 给设置里的「提醒测试」用：立刻发一条通知，确认系统权限和通知渠道都正常。 */
@CapacitorPlugin(name = "ExpiryNotify")
public class ExpiryNotifyPlugin extends Plugin {

    @PluginMethod
    public void test(PluginCall call) {
        ExpiryNotifier.checkAndNotify(getContext(), true);
        call.resolve();
    }
}
