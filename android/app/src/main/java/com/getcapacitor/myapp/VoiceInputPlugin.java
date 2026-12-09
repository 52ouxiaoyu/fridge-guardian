package com.getcapacitor.myapp;

import android.Manifest;
import android.app.Activity;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.content.pm.ServiceInfo;
import android.os.Bundle;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;

/**
 * 语音识别（自适应多通道），优先级：
 *  1) 系统语音面板 ACTION_RECOGNIZE_SPEECH —— 华为 EMUI / 小米 / 原生 Android
 *  2) SpeechRecognizer + 显式指定识别服务 —— 逐个尝试，跳过被占用的服务（ERROR_RECOGNIZER_BUSY）
 * 每个实例用完即销毁，避免 "RecognitionService busy" 累积。
 */
@CapacitorPlugin(
        name = "VoiceInput",
        permissions = {
                @Permission(alias = "mic", strings = { Manifest.permission.RECORD_AUDIO })
        }
)
public class VoiceInputPlugin extends Plugin {

    private SpeechRecognizer recognizer = null;
    private PluginCall pendingCall = null;
    private List<ComponentName> candidates = new ArrayList<ComponentName>();
    private int candidateIndex = 0;

    @PluginMethod
    public void isAvailable(PluginCall call) {
        JSObject ret = new JSObject();
        boolean panel = hasPanel();
        List<ComponentName> list = listServices();
        ret.put("available", panel || !list.isEmpty());
        ret.put("panel", panel);
        ret.put("services", list.size());
        call.resolve(ret);
    }

    @PluginMethod
    public void listen(PluginCall call) {
        if (getPermissionState("mic") != PermissionState.GRANTED) {
            requestPermissionForAlias("mic", call, "micPermissionCallback");
            return;
        }
        startListening(call);
    }

    @PermissionCallback
    private void micPermissionCallback(PluginCall call) {
        if (getPermissionState("mic") == PermissionState.GRANTED) {
            startListening(call);
        } else {
            call.reject("NO_MIC_PERMISSION");
        }
    }

    private void startListening(final PluginCall call) {
        final Activity activity = getActivity();
        if (activity == null) {
            call.reject("NO_ACTIVITY");
            return;
        }
        activity.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    if (hasPanel()) {
                        startPanel(call);
                    } else {
                        candidates = listServices();
                        candidateIndex = 0;
                        tryRecognizer(call);
                    }
                } catch (Throwable e) {
                    call.reject("VOICE_INIT_FAIL:" + e.getClass().getSimpleName() + ":" + e.getMessage());
                }
            }
        });
    }

    /* ---------- 通道 1：系统语音面板 ---------- */
    private boolean hasPanel() {
        try {
            Intent intent = buildIntent();
            return intent.resolveActivity(getContext().getPackageManager()) != null;
        } catch (Exception e) {
            return false;
        }
    }

    private void startPanel(PluginCall call) {
        try {
            startActivityForResult(call, buildIntent(), "handleVoiceResult");
        } catch (Throwable e) {
            candidates = listServices();
            candidateIndex = 0;
            tryRecognizer(call);
        }
    }

    @ActivityCallback
    private void handleVoiceResult(PluginCall call, ActivityResult result) {
        if (call == null) {
            return;
        }
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            call.reject("CANCELLED");
            return;
        }
        ArrayList<String> list = null;
        try {
            list = result.getData().getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
        } catch (Exception ignored) {
        }
        call.resolve(buildResult(list));
    }

    /* ---------- 通道 2：逐个尝试识别服务 ---------- */
    /**
     * 列出设备上所有 RecognitionService，排序策略：
     * Google 官方服务优先（通常独立于厂商语音助手，不会被占用），
     * 厂商常驻类（copilot / assistant）靠后。
     */
    private List<ComponentName> listServices() {
        List<ComponentName> list = new ArrayList<ComponentName>();

        // 1) 优先尝试 Google 官方识别服务：它独立于厂商语音助手，
        //    不会被 Jovi / 小艺这类常驻助手占用。
        //    不做存在性预检（包可见性会让查询失败），直接尝试，失败自动降级。
        list.add(new ComponentName(
                "com.google.android.googlequicksearchbox",
                "com.google.android.voicesearch.serviceapi.GoogleRecognitionService"));

        // 2) 设备上声明的其他识别服务
        try {
            PackageManager pm = getContext().getPackageManager();
            Intent intent = new Intent(RecognitionServiceAction.SERVICE_INTERFACE);
            List<ResolveInfo> ris = pm.queryIntentServices(intent, PackageManager.MATCH_ALL);
            if (ris != null) {
                for (int i = 0; i < ris.size(); i++) {
                    ServiceInfo si = ris.get(i).serviceInfo;
                    if (si != null && si.packageName != null && si.name != null) {
                        ComponentName cn = new ComponentName(si.packageName, si.name);
                        if (!list.contains(cn)) {
                            list.add(cn);
                        }
                    }
                }
            }
        } catch (Exception ignored) {
        }

        return list;
    }

    private boolean serviceExists(ComponentName cn) {
        try {
            ServiceInfo si = getContext().getPackageManager()
                    .getServiceInfo(cn, PackageManager.MATCH_ALL);
            return si != null && si.enabled;
        } catch (Throwable e) {
            return false;
        }
    }

    private void tryRecognizer(final PluginCall call) {
        if (candidateIndex >= candidates.size()) {
            destroyRecognizer();
            pendingCall = null;
            call.reject("NO_SYSTEM_SPEECH:all_unavailable");
            return;
        }
        final ComponentName cn = candidates.get(candidateIndex);
        try {
            destroyRecognizer();
            pendingCall = call;
            try {
                recognizer = SpeechRecognizer.createSpeechRecognizer(getContext(), cn);
            } catch (Throwable e) {
                recognizer = SpeechRecognizer.createSpeechRecognizer(getContext());
            }
            if (recognizer == null) {
                nextCandidate(call);
                return;
            }
            recognizer.setRecognitionListener(new RecognitionListener() {
                @Override
                public void onReadyForSpeech(Bundle params) {
                }

                @Override
                public void onBeginningOfSpeech() {
                }

                @Override
                public void onRmsChanged(float rmsdB) {
                }

                @Override
                public void onBufferReceived(byte[] buffer) {
                }

                @Override
                public void onEndOfSpeech() {
                }

                @Override
                public void onError(int error) {
                    destroyRecognizer();
                    PluginCall c = pendingCall;
                    // 6=没检测到语音, 7=没匹配到词：属于正常"没说清"，直接反馈用户
                    boolean normal = (error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT
                            || error == SpeechRecognizer.ERROR_NO_MATCH);
                    if (!normal && c != null) {
                        nextCandidate(c);   // 忙/限流/网络/服务端异常 → 换下一个识别服务
                        return;
                    }
                    pendingCall = null;
                    if (c != null) {
                        c.reject("SPEECH_ERROR_" + error);
                    }
                }

                @Override
                public void onResults(Bundle results) {
                    PluginCall c = pendingCall;
                    pendingCall = null;
                    ArrayList<String> list = null;
                    try {
                        list = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    } catch (Exception ignored) {
                    }
                    destroyRecognizer();
                    if (c != null) {
                        c.resolve(buildResult(list));
                    }
                }

                @Override
                public void onPartialResults(Bundle partialResults) {
                }

                @Override
                public void onEvent(int eventType, Bundle params) {
                }
            });
            recognizer.startListening(buildIntent());
        } catch (Throwable e) {
            nextCandidate(call);
        }
    }

    private void nextCandidate(PluginCall call) {
        destroyRecognizer();
        pendingCall = null;
        candidateIndex++;
        tryRecognizer(call);
    }

    /* ---------- 公共 ---------- */
    private JSObject buildResult(ArrayList<String> list) {
        JSArray arr = new JSArray();
        if (list != null) {
            for (int i = 0; i < list.size(); i++) {
                arr.put(list.get(i));
            }
        }
        JSObject ret = new JSObject();
        ret.put("matches", arr);
        return ret;
    }

    private Intent buildIntent() {
        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "zh-CN");
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, "zh-CN");
        intent.putExtra(RecognizerIntent.EXTRA_PROMPT, "说：臭豆腐 一年");
        intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3);
        intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false);
        intent.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, getContext().getPackageName());
        return intent;
    }

    private void destroyRecognizer() {
        if (recognizer != null) {
            try {
                recognizer.cancel();
            } catch (Throwable ignored) {
            }
            try {
                recognizer.destroy();
            } catch (Throwable ignored) {
            }
            recognizer = null;
        }
    }

    /* ---------- 数据备份（防升级/清缓存丢数据） ---------- */
    private static final String PREFS_NAME = "fridge_guardian";
    private static final String KEY_BACKUP = "db_backup";

    @PluginMethod
    public void saveBackup(PluginCall call) {
        try {
            String json = call.getString("json", "");
            if (json == null || json.length() == 0) {
                call.reject("EMPTY_DATA");
                return;
            }
            SharedPreferences sp = getContext()
                    .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            sp.edit().putString(KEY_BACKUP, json).apply();
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("bytes", json.length());
            call.resolve(ret);
        } catch (Throwable t) {
            call.reject("SAVE_FAILED");
        }
    }

    @PluginMethod
    public void loadBackup(PluginCall call) {
        try {
            SharedPreferences sp = getContext()
                    .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            String json = sp.getString(KEY_BACKUP, "");
            JSObject ret = new JSObject();
            ret.put("json", json == null ? "" : json);
            call.resolve(ret);
        } catch (Throwable t) {
            call.reject("LOAD_FAILED");
        }
    }

    @PluginMethod
    public void abort(PluginCall call) {
        try {
            destroyRecognizer();
            pendingCall = null;
        } catch (Throwable ignored) {
        }
        call.resolve();
    }

    /* ---------- 通道 3：本地录音（上传云端识别，不依赖系统语音服务） ---------- */
    private android.media.MediaRecorder recorder = null;
    private String recordPath = null;
    private long recordStartAt = 0;

    @PluginMethod
    public void startRecord(PluginCall call) {
        if (getPermissionState("mic") != PermissionState.GRANTED) {
            requestPermissionForAlias("mic", call, "micRecordPermissionCallback");
            return;
        }
        doStartRecord(call);
    }

    @PermissionCallback
    private void micRecordPermissionCallback(PluginCall call) {
        if (getPermissionState("mic") == PermissionState.GRANTED) {
            doStartRecord(call);
        } else {
            call.reject("NO_MIC_PERMISSION");
        }
    }

    private void doStartRecord(PluginCall call) {
        try {
            stopRecordInternal();
            java.io.File dir = getContext().getCacheDir();
            java.io.File f = new java.io.File(dir, "voice_" + System.currentTimeMillis() + ".amr");
            recordPath = f.getAbsolutePath();

            recorder = new android.media.MediaRecorder();
            recorder.setAudioSource(android.media.MediaRecorder.AudioSource.MIC);
            recorder.setOutputFormat(android.media.MediaRecorder.OutputFormat.AMR_NB);
            recorder.setAudioEncoder(android.media.MediaRecorder.AudioEncoder.AMR_NB);
            recorder.setAudioSamplingRate(8000);
            recorder.setAudioChannels(1);
            recorder.setOutputFile(recordPath);
            recorder.prepare();
            recorder.start();
            recordStartAt = System.currentTimeMillis();

            JSObject ret = new JSObject();
            ret.put("started", true);
            call.resolve(ret);
        } catch (Throwable e) {
            stopRecordInternal();
            call.reject("RECORD_FAIL:" + e.getClass().getSimpleName() + ":" + e.getMessage());
        }
    }

    @PluginMethod
    public void stopRecord(PluginCall call) {
        try {
            long duration = recordStartAt > 0 ? System.currentTimeMillis() - recordStartAt : 0;
            if (recorder != null) {
                try {
                    recorder.stop();
                } catch (Throwable ignored) {
                }
                try {
                    recorder.release();
                } catch (Throwable ignored) {
                }
                recorder = null;
            }
            recordStartAt = 0;

            if (recordPath == null) {
                call.reject("NO_RECORDING");
                return;
            }
            java.io.File f = new java.io.File(recordPath);
            if (!f.exists() || f.length() <= 0) {
                call.reject("EMPTY_AUDIO");
                return;
            }

            byte[] data = new byte[(int) f.length()];
            java.io.FileInputStream in = new java.io.FileInputStream(f);
            try {
                int off = 0;
                while (off < data.length) {
                    int n = in.read(data, off, data.length - off);
                    if (n <= 0) break;
                    off += n;
                }
            } finally {
                try {
                    in.close();
                } catch (Throwable ignored) {
                }
            }

            String b64 = android.util.Base64.encodeToString(data, android.util.Base64.NO_WRAP);
            try {
                f.delete();
            } catch (Throwable ignored) {
            }
            recordPath = null;

            JSObject ret = new JSObject();
            ret.put("audio", b64);
            ret.put("bytes", data.length);
            ret.put("duration", duration);
            call.resolve(ret);
        } catch (Throwable e) {
            call.reject("STOP_FAIL:" + e.getClass().getSimpleName() + ":" + e.getMessage());
        }
    }

    private void stopRecordInternal() {
        if (recorder != null) {
            try {
                recorder.reset();
            } catch (Throwable ignored) {
            }
            try {
                recorder.release();
            } catch (Throwable ignored) {
            }
            recorder = null;
        }
        recordStartAt = 0;
        if (recordPath != null) {
            try {
                new java.io.File(recordPath).delete();
            } catch (Throwable ignored) {
            }
            recordPath = null;
        }
    }

    @Override
    protected void handleOnDestroy() {
        destroyRecognizer();
        stopRecordInternal();
        pendingCall = null;
        super.handleOnDestroy();
    }

    /** 避免额外依赖：直接引用服务接口常量 */
    private static final class RecognitionServiceAction {
        static final String SERVICE_INTERFACE = "android.speech.RecognitionService";
    }
}
