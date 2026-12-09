/* 冰箱鲜管家 — 核心逻辑 */
(function () {
  'use strict';

  var STORE_KEY = 'fridge_guardian_items_v1';
  var items = load();

  var $ = function (id) { return document.getElementById(id); };

  /* ---------- 数据 ---------- */
  function load() {
    try {
      var raw = localStorage.getItem(STORE_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch (e) { return []; }
  }
  function save() {
    localStorage.setItem(STORE_KEY, JSON.stringify(items));
  }
  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  /* ---------- 中文数字 ---------- */
  var CN_DIGITS = { 零:0, 一:1, 二:2, 两:2, 三:3, 四:4, 五:5, 六:6, 七:7, 八:8, 九:9 };
  function cnToInt(str) {
    if (!str) return NaN;
    if (/^\d+$/.test(str)) return parseInt(str, 10);
    if (str === '十') return 10;
    var m = str.match(/^十([一二三四五六七八九])$/);
    if (m) return 10 + CN_DIGITS[m[1]];
    m = str.match(/^([二三四五六七八九])十([一二三四五六七八九])?$/);
    if (m) return CN_DIGITS[m[1]] * 10 + (m[2] ? CN_DIGITS[m[2]] : 0);
    if (str.length === 1 && CN_DIGITS[str] !== undefined) return CN_DIGITS[str];
    return NaN;
  }

  /* ---------- 解析输入 ---------- */
  // 例："酸奶，七天" "牛奶 7天" "剩菜 三天" "香蕉 到12月20日"
  function parseInput(text) {
    text = (text || '').trim();
    if (!text) return null;

    var days = null;
    var dateMatch = text.match(/(?:到|至)?\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日?/);
    if (dateMatch) {
      var now = new Date();
      var month = parseInt(dateMatch[1], 10);
      var day = parseInt(dateMatch[2], 10);
      var target = new Date(now.getFullYear(), month - 1, day);
      if (target < now) target.setFullYear(target.getFullYear() + 1);
      days = Math.ceil((target - now) / 86400000);
      text = text.replace(dateMatch[0], '');
    }

    // 惯用说法先认（长的在前，避免"一年半"被"半年"截断）
    if (days === null) {
      var FIXED = [['一年半', 548], ['半年', 183], ['半个月', 15], ['一年', 365]];
      for (var f = 0; f < FIXED.length; f++) {
        if (text.indexOf(FIXED[f][0]) >= 0) {
          days = FIXED[f][1];
          text = text.replace(FIXED[f][0], '');
          break;
        }
      }
    }

    if (days === null) {
      // 单位：天/日/周/星期/月/年
      var unitMatch = text.match(/([零一二两三四五六七八九十\d]+)\s*(?:个\s*)?(天|日|周|星期|个月|月|年)/);
      if (unitMatch) {
        var num = cnToInt(unitMatch[1]);
        if (!isNaN(num)) {
          var unit = unitMatch[2];
          if (unit === '周' || unit === '星期') days = num * 7;
          else if (unit.indexOf('月') >= 0) days = num * 30;
          else if (unit === '年') days = num * 365;
          else days = num;
          text = text.replace(unitMatch[0], '');
        }
      }
    }

    // 常用食物默认保质期（没说天数时）
    var defaults = {
      '牛奶':7, '酸奶':7, '剩菜':3, '鸡蛋':30, '香蕉':5, '苹果':15,
      '面包':5, '蛋糕':3, '青菜':5, '西红柿':7, '黄瓜':7, '猪肉':3,
      '鸡肉':3, '鱼':2, '豆腐':3, '西瓜':7, '葡萄':7, '草莓':3
    };
    if (days === null) {
      for (var key in defaults) {
        if (text.indexOf(key) >= 0) { days = defaults[key]; break; }
      }
    }
    if (days === null) days = 7;

    var name = text.replace(/[，,。！!\s]+$/, '').replace(/^[，,。！!\s]+/, '').trim();
    if (!name) return null;
    return { name: name, days: days };
  }

  /* ---------- 添加 ---------- */
  function addItem(text) {
    var parsed = parseInput(text);
    if (!parsed) { toast('没听清楚，再说一次试试'); return; }
    var addedAt = Date.now();
    items.push({
      id: uid(),
      name: parsed.name,
      days: parsed.days,
      addedAt: addedAt,
      expireAt: addedAt + parsed.days * 86400000,
      createdText: text,
      archived: false,
      archivedAt: null
    });
    save();
    render();
    toast('已记下：' + parsed.name + ' · ' + parsed.days + ' 天');
  }

  /* ---------- 分级 ---------- */
  function levelOf(item) {
    var remain = Math.ceil((item.expireAt - Date.now()) / 86400000);
    if (remain <= 0) return { key: 'danger', remain: remain, label: '已过期' };
    if (remain <= 3) return { key: 'warn', remain: remain, label: remain + ' 天' };
    if (remain <= 7) return { key: 'safe', remain: remain, label: remain + ' 天' };
    return { key: 'later', remain: remain, label: remain + ' 天' };
  }
  function emojiOf(name) {
    var map = {
      '奶':'🥛', '酸奶':'🥛', '蛋':'🥚', '香蕉':'🍌', '苹果':'🍎',
      '面包':'🍞', '蛋糕':'🍰', '菜':'🥬', '西红柿':'🍅', '黄瓜':'🥒',
      '肉':'🥩', '鸡':'🍗', '鱼':'🐟', '豆腐':'🧈', '西瓜':'🍉',
      '葡萄':'🍇', '草莓':'🍓', '米':'🍚', '饭':'🍚'
    };
    for (var k in map) if (name.indexOf(k) >= 0) return map[k];
    return '🍱';
  }

  /* ---------- 渲染 ---------- */
  function render() {
    var active = items.filter(function (i) { return !i.archived; });
    var groups = { danger: [], warn: [], safe: [], later: [] };
    active.forEach(function (item) {
      var lv = levelOf(item);
      groups[lv.key].push({ item: item, lv: lv });
    });

    Object.keys(groups).forEach(function (key) {
      var box = document.querySelector('.card-list[data-level="' + key + '"]');
      box.innerHTML = '';
      groups[key].forEach(function (entry) { box.appendChild(makeCard(entry.item, entry.lv)); });
      var section = box.closest('.group');
      section.style.display = groups[key].length ? '' : 'none';
    });

    $('cntDanger').textContent = groups.danger.length;
    $('cntWarn').textContent = groups.warn.length;
    $('cntSafe').textContent = groups.safe.length;
    $('headerStat').textContent = active.length + ' 样食物在冰箱';
    $('emptyState').hidden = active.length > 0;

    var archived = items.filter(function (i) { return i.archived; });
    $('archiveCount').textContent = archived.length;
    var al = $('archiveList');
    al.innerHTML = '';
    archived.slice().reverse().forEach(function (item) {
      var div = document.createElement('div');
      div.className = 'archive-item';
      div.innerHTML = '<span>' + emojiOf(item.name) + '</span>' +
        '<span class="n">' + escapeHtml(item.name) + ' · ' + item.days + ' 天</span>' +
        '<button class="btn">放回冰箱</button>';
      div.querySelector('button').onclick = function () {
        item.archived = false; item.archivedAt = null; save(); render();
      };
      al.appendChild(div);
    });
  }

  function makeCard(item, lv) {
    var card = document.createElement('div');
    card.className = 'food-card';
    var swipeBg = document.createElement('div');
    swipeBg.className = 'swipe-bg';
    swipeBg.textContent = '移出冰箱';
    var content = document.createElement('div');
    content.className = 'content';
    var meta = new Date(item.addedAt);
    var dateStr = (meta.getMonth() + 1) + '/' + meta.getDate() + ' 放入';
    content.innerHTML =
      '<span class="food-emoji">' + emojiOf(item.name) + '</span>' +
      '<span class="food-info"><span class="food-name">' + escapeHtml(item.name) + '</span>' +
      '<span class="food-meta">' + dateStr + ' · 保质期 ' + item.days + ' 天</span></span>' +
      '<span class="days-badge ' + lv.key + '">' + lv.label + '</span>';
    card.appendChild(swipeBg);
    card.appendChild(content);

    // 左滑归档
    var startX = null, moved = false;
    content.addEventListener('touchstart', function (e) {
      startX = e.touches[0].clientX; moved = false;
    }, { passive: true });
    content.addEventListener('touchmove', function (e) {
      if (startX === null) return;
      var dx = e.touches[0].clientX - startX;
      if (dx < -30) { card.classList.add('swiped'); moved = true; }
      if (dx > 10) { card.classList.remove('swiped'); }
    }, { passive: true });
    content.addEventListener('touchend', function () {
      if (moved) {
        item.archived = true; item.archivedAt = Date.now(); save(); render();
        toast('已移出冰箱：' + item.name);
      }
      startX = null;
    });
    // 点击也能归档（方便桌面调试）
    content.addEventListener('click', function () {
      if (card.classList.contains('swiped')) {
        item.archived = true; item.archivedAt = Date.now(); save(); render();
        toast('已移出冰箱：' + item.name);
      } else {
        card.classList.add('swiped');
        setTimeout(function () { card.classList.remove('swiped'); }, 1500);
      }
    });
    return card;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c];
    });
  }

  /* ---------- 语音录入 ----------
   * 主路径：本地录音（AMR 8k）→ 上传云端识别 → 文字回填
   *         完全不依赖系统语音服务，任何安卓机（华为/vivo/小米）行为一致
   * 备用：系统语音面板 / 浏览器语音（未配置密钥时）
   */
  var voiceBusy = false;
  var recording = false;
  var recStartedAt = 0;
  var recTimer = null;
  var voiceMode = 'cloud';
  var webRec = null;
  var lastHeard = '';
  var WebSpeech = window.SpeechRecognition || window.webkitSpeechRecognition;

  /* ---- 密钥配置 ---- */
  var ASR_KEY = 'fridge_asr_config_v1';
  var TOKEN_KEY = 'fridge_asr_token_v1';

  function getAsrConfig() {
    try { return JSON.parse(localStorage.getItem(ASR_KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  function setAsrConfig(cfg) {
    try { localStorage.setItem(ASR_KEY, JSON.stringify(cfg)); } catch (e) {}
  }
  function hasAsrConfig() {
    var c = getAsrConfig();
    return !!(c.ak && c.sk);
  }

  function openAsrPanel() {
    var p = $('asrPanel');
    if (!p) return;
    var cfg = getAsrConfig();
    $('asrAk').value = cfg.ak || '';
    $('asrSk').value = cfg.sk || '';
    p.hidden = false;
  }
  function closeAsrPanel() {
    var p = $('asrPanel');
    if (p) p.hidden = true;
  }

  /* ---- 网络：优先走原生 HTTP（绕过 WebView 跨域限制） ---- */
  function nativeHttp() {
    try {
      var P = window.Capacitor && window.Capacitor.Plugins;
      if (P && P.CapacitorHttp) return P.CapacitorHttp;
    } catch (e) {}
    return null;
  }

  async function httpGetJson(url) {
    var H = nativeHttp();
    if (H) {
      var r = await H.get({ url: url });
      return r.data || {};
    }
    var res = await fetch(url, { method: 'GET' });
    return res.json();
  }

  async function httpPostJson(url, body) {
    var H = nativeHttp();
    if (H) {
      var r = await H.post({
        url: url,
        headers: { 'Content-Type': 'application/json' },
        data: body
      });
      return r.data || {};
    }
    var res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    return res.json();
  }

  /* ---- 百度短语音识别 ---- */
  async function getBaiduToken(ak, sk) {
    var cached = null;
    try { cached = JSON.parse(localStorage.getItem(TOKEN_KEY) || 'null'); } catch (e) {}
    if (cached && cached.token && cached.exp > Date.now() + 60000) return cached.token;

    var url = 'https://aip.baidubce.com/oauth/2.0/token?grant_type=client_credentials'
      + '&client_id=' + encodeURIComponent(ak)
      + '&client_secret=' + encodeURIComponent(sk);
    var data = await httpGetJson(url);
    if (!data.access_token) {
      throw new Error(data.error_description || '密钥不对，请检查 API Key / Secret Key');
    }
    var exp = Date.now() + (data.expires_in ? data.expires_in * 1000 : 2592000000);
    try { localStorage.setItem(TOKEN_KEY, JSON.stringify({ token: data.access_token, exp: exp })); } catch (e) {}
    return data.access_token;
  }

  async function baiduRecognize(audioB64, bytes) {
    var cfg = getAsrConfig();
    var token = await getBaiduToken(cfg.ak, cfg.sk);

    async function post(tk) {
      return httpPostJson('https://vop.baidu.com/server_api', {
        format: 'amr', rate: 8000, channel: 1,
        cuid: 'fridge-guardian', token: tk,
        speech: audioB64, len: bytes || 0
      });
    }

    var data = await post(token);
    // 3302/111：token 过期或无效 → 清掉重取一次
    if (data.err_no === 3302 || data.err_no === 111) {
      try { localStorage.removeItem(TOKEN_KEY); } catch (e) {}
      token = await getBaiduToken(cfg.ak, cfg.sk);
      data = await post(token);
    }
    if (data.err_no !== 0) {
      throw new Error(data.err_msg || ('识别失败(' + data.err_no + ')'));
    }
    var list = data.result || [];
    return list.length ? String(list[0]).replace(/[。，,.!！?？]$/, '') : '';
  }

  /* ---- 插件 ---- */
  function getVoicePlugin() {
    try {
      var c = window.Capacitor;
      if (c && c.Plugins && c.Plugins.VoiceInput) return c.Plugins.VoiceInput;
    } catch (e) {}
    return null;
  }

  function withTimeout(promise, ms, tag) {
    return Promise.race([
      promise,
      new Promise(function (_, reject) {
        setTimeout(function () { reject(new Error(tag || 'TIMEOUT')); }, ms);
      })
    ]);
  }

  function setVoiceBtnText(text) {
    var btn = $('voiceBtn');
    if (!btn) return;
    var el = btn.querySelector('.voice-btn-text');
    if (el) el.textContent = text;
  }

  function showListening(text) {
    var el = $('voiceListening');
    if (!el) return;
    el.hidden = false;
    var t = $('voiceListeningText');
    if (t) t.textContent = text || '正在听……';
    var btn = $('voiceBtn');
    if (btn) btn.classList.add('listening');
  }

  function hideListening() {
    var el = $('voiceListening');
    if (el) el.hidden = true;
    var btn = $('voiceBtn');
    if (btn) btn.classList.remove('listening');
    setVoiceBtnText('点击录入');
  }

  function stopRecTimer() {
    if (recTimer) { clearInterval(recTimer); recTimer = null; }
  }

  function startRecTimer() {
    stopRecTimer();
    recTimer = setInterval(function () {
      if (!recording) { stopRecTimer(); return; }
      var sec = Math.floor((Date.now() - recStartedAt) / 1000);
      var t = $('voiceListeningText');
      if (t) t.textContent = '正在听…… 已录 ' + sec + ' 秒，说完点按钮';
    }, 500);
  }

  function fillInput(text) {
    text = (text || '').trim();
    if (!text) { toast('没听清，再说一次'); return; }
    $('manualInput').value = text;
    toast('听好了：' + text + '，确认后点「加入」');
  }

  function goKeyboardMode() {
    toast('语音暂时不可用，请点右上角设置检查密钥');
  }

  /* ---- 主入口 ---- */
  async function startVoice() {
    if (voiceBusy) return;
    voiceBusy = true;
    try {
      /* A. 已配置密钥：本地录音 → 云端识别 */
      if (hasAsrConfig()) {
        var p = getVoicePlugin();
        if (!p) { toast('语音组件未就绪，请重启 APP'); return; }

        if (!recording) {
          try {
            await withTimeout(p.startRecord(), 6000, 'RECORD_START_TIMEOUT');
            recording = true;
            recStartedAt = Date.now();
            showListening('正在听…… 说完点一下');
            setVoiceBtnText('说完了，点这里');
            startRecTimer();
          } catch (e) {
            hideListening();
            toast('麦克风打不开：' + ((e && (e.message || e.code)) || '权限被拒绝'));
          }
          return;
        }

        /* 第二次点击：停止并识别 */
        stopRecTimer();
        recording = false;
        hideListening();
        setVoiceBtnText('识别中…');
        var rec = null;
        try {
          rec = await withTimeout(p.stopRecord(), 8000, 'STOP_TIMEOUT');
        } catch (e) {
          setVoiceBtnText('点击录入');
          toast('录音停止失败，再来一次');
          return;
        }
        if (!rec || !rec.audio) {
          setVoiceBtnText('点击录入');
          toast('没录到声音，再来一次');
          return;
        }
        if (rec.duration && rec.duration < 500) {
          setVoiceBtnText('点击录入');
          toast('只录到一点点，按住多说几个字');
          return;
        }

        showListening('正在识别……');
        try {
          var text = await withTimeout(baiduRecognize(rec.audio, rec.bytes), 12000, 'ASR_TIMEOUT');
          hideListening();
          if (text) fillInput(text);
          else toast('没听清，再说一次');
        } catch (e) {
          hideListening();
          var m = (e && e.message) || '网络问题';
          if (m === 'ASR_TIMEOUT') m = '网络太慢，请稍后再试';
          toast('识别失败：' + m);
        }
        return;
      }

      /* B. 未配置密钥：先试系统语音，再引导配置 */
      var plugin = getVoicePlugin();
      if (plugin) {
        try {
          var a = await plugin.isAvailable();
          if (a && a.available) {
            showListening('正在听……');
            var res = await withTimeout(plugin.listen(), 12000, 'TIMEOUT');
            hideListening();
            var t2 = res && res.matches && res.matches.length ? res.matches[0] : '';
            if (t2) { fillInput(t2); return; }
            toast('没听清');
            return;
          }
        } catch (e) {
          hideListening();
        }
      }
      openAsrPanel();
      toast('先填一下语音识别密钥，填一次就行');
    } finally {
      voiceBusy = false;
    }
  }

  /* ---------- 事件 ---------- */
  $('voiceBtn').addEventListener('click', startVoice);
  $('manualBtn').addEventListener('click', function () {
    var v = $('manualInput').value.trim();
    if (v) { addItem(v); $('manualInput').value = ''; }
  });
  $('manualInput').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') $('manualBtn').click();
  });

  var asrOpen = $('asrOpen');
  if (asrOpen) asrOpen.addEventListener('click', openAsrPanel);
  var asrCancel = $('asrCancel');
  if (asrCancel) asrCancel.addEventListener('click', closeAsrPanel);
  var asrSave = $('asrSave');
  if (asrSave) asrSave.addEventListener('click', function () {
    var ak = $('asrAk').value.trim();
    var sk = $('asrSk').value.trim();
    if (!ak || !sk) { toast('两项都要填'); return; }
    setAsrConfig({ ak: ak, sk: sk });
    try { localStorage.removeItem(TOKEN_KEY); } catch (e) {}
    closeAsrPanel();
    toast('已保存，点「点击录入」试试');
  });
  var asrMask = document.querySelector('#asrPanel .sheet-mask');
  if (asrMask) asrMask.addEventListener('click', closeAsrPanel);

  $('archiveToggle').addEventListener('click', function () {
    var al = $('archiveList');
    al.hidden = !al.hidden;
  });

  var toastTimer;
  function toast(msg) {
    var t = $('toast');
    t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, 2200);
  }

  render();
})();
