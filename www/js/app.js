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
    } else {
      var unitMatch = text.match(/([零一二两三四五六七八九十\d]+)\s*(?:个\s*)?(天|日|周|星期|个?月)/);
      if (unitMatch) {
        var num = cnToInt(unitMatch[1]);
        if (!isNaN(num)) {
          var unit = unitMatch[2];
          days = (unit === '周' || unit === '星期') ? num * 7 : (unit.indexOf('月') >= 0 ? num * 30 : num);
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
        '<button class="btn">恢复</button>';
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
    swipeBg.textContent = '归档';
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
        toast('已归档：' + item.name);
      }
      startX = null;
    });
    // 点击也能归档（方便桌面调试）
    content.addEventListener('click', function () {
      if (card.classList.contains('swiped')) {
        item.archived = true; item.archivedAt = Date.now(); save(); render();
        toast('已归档：' + item.name);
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

  /* ---------- 语音识别（两段式：点一下开始，再点一下完成并填入输入框） ---------- */
  var isListening = false;
  var lastHeard = '';
  var nativeSR = null;          // Capacitor 原生插件
  var webRec = null;            // 浏览器兜底
  var listenersReady = false;   // 事件监听是否已注册（只注册一次）
  var startPromise = null;      // native start() 的 Promise，stop 后 resolve 带回 matches
  var WebSpeech = window.SpeechRecognition || window.webkitSpeechRecognition;

  // 从 startPromise 里等待识别结果（带超时）
  async function waitStartResult(timeoutMs) {
    if (!startPromise) return '';
    try {
      var res = await Promise.race([
        startPromise,
        new Promise(function (r) { setTimeout(function(){ r(null); }, timeoutMs); })
      ]);
      if (res && res.matches && res.matches.length) return res.matches[0];
    } catch (e) {}
    return '';
  }

  function getNativeSR() {
    try {
      var c = window.Capacitor;
      if (c && c.Plugins && c.Plugins.SpeechRecognition) return c.Plugins.SpeechRecognition;
    } catch (e) {}
    return null;
  }

  function setListeningUI(on) {
    isListening = on;
    var btn = $('voiceBtn');
    btn.classList.toggle('listening', on);
    btn.querySelector('.voice-btn-text').textContent = on ? '点一下完成' : '点击录入';
    $('listeningHint').hidden = !on;
    if (!on) $('listeningHint').innerHTML = '<span class="pulse"></span> 正在听…… 说完再点一下按钮';
  }

  // 实时把听到的话显示在提示区，让用户看得见
  function updateLiveHint(text) {
    var h = $('listeningHint');
    if (h) h.textContent = '听到了：' + text + '（说完点按钮）';
  }

  // 把识别到的文字填入输入框，让用户确认后再点"加入"
  function fillInput(text) {
    text = (text || '').trim();
    if (!text) { toast('没听清，再说一次试试或用下方输入'); return; }
    $('manualInput').value = text;
    $('manualInput').focus();
    toast('听好了：' + text + '（确认后点"加入"）');
  }

  // 只注册一次监听器（await 确保真正挂上）
  async function ensureListeners() {
    if (listenersReady || !nativeSR) return;
    try {
      // 部分机型会推送中间结果，能推送就实时显示
      await nativeSR.addListener('partialResults', function (data) {
        if (data && data.matches && data.matches.length) {
          var t = data.matches[0];
          if (t && t !== lastHeard) { lastHeard = t; updateLiveHint(t); }
        }
      });
      await nativeSR.addListener('listeningState', function () {});
      listenersReady = true;
    } catch (e) {}
  }

  // 启动时自检：设备到底有没有可用的语音识别服务
  async function checkSpeechAvailable() {
    nativeSR = getNativeSR();
    if (!nativeSR) return false;
    try {
      var r = await nativeSR.available();
      return !!(r && r.available);
    } catch (e) { return false; }
  }

  async function toggleVoice() {
    if (isListening) {           // 第二次点击：结束并填入
      setListeningUI(false);
      try {
        if (nativeSR) {
          // stop 会触发系统回调，start 的 Promise resolve 带回 matches
          await nativeSR.stop();
          var heard = await waitStartResult(3000);
          if (!heard) {
            // 再补一段事件监听兜底
            for (var i = 0; i < 15 && !lastHeard; i++) {
              await new Promise(function (r) { setTimeout(r, 100); });
            }
            heard = lastHeard;
          }
          fillInput(heard);
        } else if (webRec) {
          webRec.stop();
        }
      } catch (e) { toast('结束录音出错，请重试'); }
      return;
    }

    // 第一次点击：开始
    lastHeard = '';
    setListeningUI(true);
    nativeSR = getNativeSR();
    if (nativeSR) {
      try {
        var perm = await nativeSR.checkPermissions();
        if (perm.speechRecognition !== 'granted') perm = await nativeSR.requestPermissions();
        if (perm.speechRecognition !== 'granted') {
          setListeningUI(false);
          toast('没有麦克风权限，请在系统设置里允许');
          return;
        }
        await ensureListeners();
        // 关键：partialResults:false —— 结果由 start() 的 Promise 在 stop 后带回
        startPromise = nativeSR.start({ language: 'zh-CN', partialResults: false, popup: false, maxResults: 3 });
        // 挂一个兜底：如果系统自己结束了识别（没点第二次），也要把结果填进去
        startPromise.then(function (res) {
          var t = res && res.matches && res.matches.length ? res.matches[0] : '';
          if (t && isListening) { setListeningUI(false); fillInput(t); }
        }).catch(function(){});
      } catch (e) {
        setListeningUI(false);
        toast('语音启动失败：' + (e && e.message ? e.message : '未知原因'));
      }
    } else if (WebSpeech) {
      try {
        webRec = new WebSpeech();
        webRec.lang = 'zh-CN';
        webRec.interimResults = true;
        webRec.maxAlternatives = 1;
        webRec.onresult = function (e) {
          var t = '';
          for (var i = 0; i < e.results.length; i++) t += e.results[i][0].transcript;
          lastHeard = t; updateLiveHint(t);
        };
        webRec.onerror = function () { setListeningUI(false); toast('语音失败，请用下方输入'); };
        webRec.onend = function () { if (lastHeard) fillInput(lastHeard); };
        webRec.start();
      } catch (e) { setListeningUI(false); toast('语音启动失败，请用下方输入'); }
    } else {
      setListeningUI(false);
      toast('此环境不支持语音，请用下方输入');
    }
  }

  /* ---------- 事件 ---------- */
  $('voiceBtn').addEventListener('click', toggleVoice);
  $('manualBtn').addEventListener('click', function () {
    var v = $('manualInput').value.trim();
    if (v) { addItem(v); $('manualInput').value = ''; }
  });
  $('manualInput').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') $('manualBtn').click();
  });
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

  initSpeech();
  render();
})();
