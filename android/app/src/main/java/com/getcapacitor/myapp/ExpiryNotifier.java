package com.getcapacitor.myapp;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.text.TextUtils;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.List;
import java.util.Locale;

/**
 * 保质期提醒：每天 08:00 从原生备份里读清单，把已过期、今天/3 天内到期的食物分开通知。
 * 用 AlarmManager 而不是网页定时器，APP 没在前台也会响；重启后由 ExpiryReceiver 重新挂闹钟。
 */
public final class ExpiryNotifier {

    public static final String ACTION_DAILY = "com.youxiaoyu.fridgeguardian.EXPIRY_DAILY";
    private static final String CHANNEL_ID = "fridge_expiry";
    private static final String PREFS_NAME = "fridge_guardian";
    private static final String KEY_BACKUP = "db_backup";
    private static final String KEY_LAST_DAY = "last_expiry_notify_day";
    private static final int NOTIFY_ID = 1001;
    private static final long DAY_MS = 24L * 60 * 60 * 1000;

    private ExpiryNotifier() {}

    /** 挂每天 08:00 的重复闹钟；已经过了今天就顺延到明天。 */
    public static void schedule(Context context) {
        if (context == null) return;
        try {
            AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
            if (am == null) return;
            PendingIntent pi = PendingIntent.getBroadcast(
                    context, 100, new Intent(context, ExpiryReceiver.class).setAction(ACTION_DAILY),
                    pendingFlags());
            Calendar cal = Calendar.getInstance();
            cal.set(Calendar.HOUR_OF_DAY, 8);
            cal.set(Calendar.MINUTE, 0);
            cal.set(Calendar.SECOND, 0);
            cal.set(Calendar.MILLISECOND, 0);
            if (cal.getTimeInMillis() <= System.currentTimeMillis()) cal.add(Calendar.DATE, 1);
            am.setInexactRepeating(AlarmManager.RTC_WAKEUP, cal.getTimeInMillis(),
                    AlarmManager.INTERVAL_DAY, pi);
        } catch (Throwable ignored) {
            // 闹钟挂失败不能影响 APP 启动
        }
    }

    /** force=true 用于设置里的「提醒测试」，不受当天只提醒一次的限制。 */
    public static void checkAndNotify(Context context, boolean force) {
        if (context == null) return;
        try {
            SharedPreferences sp = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            String today = new SimpleDateFormat("yyyyMMdd", Locale.getDefault()).format(
                    Calendar.getInstance().getTime());
            if (!force && today.equals(sp.getString(KEY_LAST_DAY, ""))) return;

            String json = sp.getString(KEY_BACKUP, "");
            if (TextUtils.isEmpty(json)) return;
            JSONObject db = new JSONObject(json);
            JSONArray arr = db.optJSONArray("items");
            if (arr == null || arr.length() == 0) return;

            long now = System.currentTimeMillis();
            long limit = now + 3 * DAY_MS;
            List<String> lines = new ArrayList<String>();
            int expiredCount = 0;
            int soonCount = 0;
            SimpleDateFormat sameDay = new SimpleDateFormat("yyyyMMdd", Locale.getDefault());

            // 先列已过期的（不能吃了，要处理掉），再列还能吃的
            for (int pass = 0; pass < 2; pass++) {
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject item = arr.optJSONObject(i);
                    if (item == null || item.optBoolean("archived", false)) continue;
                    long expire = item.optLong("expireAt", 0);
                    if (expire <= 0 || expire > limit) continue;
                    boolean expired = expire <= now;
                    if ((pass == 0) != expired) continue;
                    if (expired) expiredCount++;
                    else soonCount++;
                    String name = item.optString("name", "食物");
                    String when;
                    if (expired) {
                        long overDays = (now - expire) / DAY_MS;
                        when = overDays < 1 ? "已过期" : "已过期 " + overDays + " 天";
                    } else if (sameDay.format(now).equals(sameDay.format(expire))) when = "今天到期";
                    else when = "还剩 " + Math.max(1, (int) Math.ceil((expire - now) / (double) DAY_MS)) + " 天";
                    if (lines.size() < 6) lines.add(name + " " + when);
                }
            }
            int total = expiredCount + soonCount;
            if (total == 0) return;

            String text = TextUtils.join("\n", lines);
            if (total > lines.size()) text += "\n……另有 " + (total - lines.size()) + " 样";
            String title;
            if (expiredCount > 0 && soonCount > 0) {
                title = "冰箱鲜管家：" + expiredCount + " 样已过期，" + soonCount + " 样要尽快吃";
            } else if (expiredCount > 0) {
                title = "冰箱鲜管家：" + expiredCount + " 样已过期";
            } else {
                title = "冰箱鲜管家：" + soonCount + " 样要尽快吃";
            }
            post(context, title, text);
            sp.edit().putString(KEY_LAST_DAY, today).apply();
        } catch (Throwable ignored) {
            // 解析失败只是不提醒，不影响数据
        }
    }

    private static void post(Context context, String title, String text) {
        NotificationManager nm =
                (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(CHANNEL_ID, "保质期提醒",
                    NotificationManager.IMPORTANCE_HIGH);
            channel.setDescription("今天和 3 天内到期的食物");
            nm.createNotificationChannel(channel);
        }
        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(context, CHANNEL_ID)
                : new Notification.Builder(context);
        PendingIntent open = PendingIntent.getActivity(context, 0,
                new Intent(context, MainActivity.class), pendingFlags());
        builder.setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle(title)
                .setContentText(text.replace("\n", "；"))
                .setStyle(new Notification.BigTextStyle().bigText(text))
                .setContentIntent(open)
                .setAutoCancel(true)
                .setWhen(System.currentTimeMillis());
        nm.notify(NOTIFY_ID, builder.build());
    }

    private static int pendingFlags() {
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return flags;
    }
}
