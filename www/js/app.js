/* 冰箱鲜管家 — 核心逻辑 */
(function () {
  'use strict';

  /* ---------- 数据 ---------- */
  /* 结构 v2：多冰箱
   * db = {
   *   v: 2,
   *   fridges: [{ id, name, createdAt, code }],  // code 是这台冰箱的固定 8 位共享码
   *   items:   [{ id, fridgeId, name, days, addedAt, expireAt, createdText,
   *               archived, archivedAt, updatedAt }],
   *   active:  当前正在看的冰箱 id,
   *   shares:  [{ fridgeId, code, lastSync }]     // 本机参与共享的冰箱
   * }
   * 旧版单冰箱数据（fridge_guardian_items_v1）会在启动时自动搬进「主冰箱」，
   * 旧 key 保留不删，万一迁移出错还能回退。
   */
  var DB_KEY = 'fridge_guardian_db_v2';
  var LEGACY_KEY = 'fridge_guardian_items_v1';
  var FIRST_FRIDGE = 'main';

  var hadLocalData = true;   // 启动时本地是否已有数据（没有才从原生备份恢复）
  var db = loadDB();
  var items = db.items;

  var $ = function (id) { return document.getElementById(id); };

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  /* 每个冰箱出生就带一个固定 8 位码，这个码就是以后分享给别人用的凭证 */
  function fridgeCode(taken) {
    var alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    for (var n = 0; n < 20; n++) {
      var out = '';
      for (var i = 0; i < 8; i++) {
        out += alphabet.charAt(Math.floor(Math.random() * alphabet.length));
      }
      if (!taken || taken.indexOf(out) < 0) return out;
    }
    return out;
  }
  function normFridge(raw, taken) {
    var code = String((raw && raw.code) || '').toUpperCase();
    if (code.length !== 8 || taken.indexOf(code) >= 0) code = fridgeCode(taken);
    taken.push(code);
    return {
      id: (raw && raw.id) || uid(),
      name: String((raw && raw.name) || '冰箱'),
      createdAt: (raw && raw.createdAt) || Date.now(),
      code: code
    };
  }

  function normItem(raw, fallbackFridge) {
    var addedAt = raw && raw.addedAt ? raw.addedAt : Date.now();
    // days=0 是「今天就到期」，不能当成缺值补成 7 天；负数表示录入时就已过期
    var days = raw && typeof raw.days === 'number' && isFinite(raw.days) ? raw.days : 7;
    var expireAt = (raw && raw.expireAt) || null;
    if (!expireAt) {
      if (days === 0) {
        var eod = new Date(addedAt);
        eod.setHours(23, 59, 59, 999);
        expireAt = eod.getTime();
      } else {
        expireAt = addedAt + days * 86400000;
      }
    }
    return {
      id: (raw && raw.id) || uid(),
      fridgeId: (raw && raw.fridgeId) || fallbackFridge,
      name: String((raw && raw.name) || '未命名'),
      days: days,
      addedAt: addedAt,
      expireAt: expireAt,
      createdText: (raw && raw.createdText) || '',
      icon: String((raw && raw.icon) || ''),   // 空 = 跟着名称自动选图标
      archived: !!(raw && raw.archived),
      archivedAt: (raw && raw.archivedAt) || null,
      updatedAt: (raw && raw.updatedAt) || addedAt
    };
  }

  function makeDB() {
    var main = normFridge({ id: FIRST_FRIDGE, name: '主冰箱' }, []);
    return {
      v: 2,
      fridges: [main],
      items: [],
      active: FIRST_FRIDGE,
      device: { id: uid(), name: '' },
      lastSync: 0,
      deleted: [],           // 永久删除的墓碑：[{id, at, fridgeId}]，防止同步时被对方又带回来
      shares: [{ fridgeId: main.id, code: main.code, lastSync: 0 }]
    };
  }

  /* 早期版本没认出来的时间词会留在名字里（「美味臭西瓜0.」「牛奶零」「苹果一毫秒」）。
     这里只清名字末尾的时间残渣，名字中间一个字不动；清空就保持原样。 */
  function cleanItemName(name) {
    var n = String(name || '');
    var out = n
      .replace(/\s*[\d]*\.[\d]*\s*$/, '')
      .replace(/\s*(?:[零一二两三四五六七八九十百]|\d+(?:\.\d+)?)?\s*(?:个\s*)?(?:毫秒|秒钟|秒|分钟|小时|钟头|星期|个月|周|天|日|月|年)\s*$/, '')
      .replace(/\s*\b(?:\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|thirty|an?)\s*(?:days?|d|hours?|hrs?|weeks?|wks?|months?|years?)\b\s*$/i, '')
      .replace(/\s*(?:已经|已)?\s*(?:过期|过保|坏了|馊了|变质)(?:了)?\s*$/, '')
      .replace(/[\s零0]+$/, '')
      .replace(/\s+/g, ' ')
      .trim();
    return out ? out : n;
  }
  function loadDB() {
    // 1) 已有新结构
    try {
      var raw = localStorage.getItem(DB_KEY);
      if (raw) {
        var d = JSON.parse(raw);
        if (d && d.fridges && d.fridges.length && d.items instanceof Array) {
          d.v = 2;
          var taken = [];
          d.fridges = d.fridges.map(function (f) { return normFridge(f, taken); });
          d.items = d.items.map(function (r) { return normItem(r, d.active || FIRST_FRIDGE); });
          if (!d.active || !d.fridges.some(function (f) { return f.id === d.active; })) {
            d.active = d.fridges[0].id;
          }
          if (!d.device) d.device = { id: uid(), name: '' };
          if (!(d.deleted instanceof Array)) d.deleted = [];
          if (d.cloud) delete d.cloud;   // 旧版共享状态不再使用
          var hadShares = d.shares instanceof Array;
          if (!hadShares) {
            d.shares = d.fridges.map(function (f) {
              return { fridgeId: f.id, code: f.code, lastSync: 0 };
            });
          } else {
            d.shares = d.shares.filter(function (s) {
              return s && s.code && d.fridges.some(function (f) { return f.id === s.fridgeId; });
            });
            d.shares.forEach(function (s) {
              var f = d.fridges.filter(function (x) { return x.id === s.fridgeId; })[0];
              if (f) s.code = f.code;
            });
          }
          var nameFixed = false;
          d.items.forEach(function (it) {
            var c = cleanItemName(it.name);
            if (c !== it.name) { it.name = c; nameFixed = true; }
          });
          if (nameFixed) persist(d, true);
          return d;
        }
      }
    } catch (e) {}

    // 2) 从 v1 单冰箱数据迁移
    var legacy = null;
    try { legacy = JSON.parse(localStorage.getItem(LEGACY_KEY) || 'null'); } catch (e) {}
    if (!(legacy instanceof Array) || !legacy.length) {
      hadLocalData = false;
      return makeDB();
    }
    var out = makeDB();
    out.items = legacy.map(function (r) { return normItem(r, FIRST_FRIDGE); });
    persist(out);
    return out;
  }

  /* 写 localStorage，并延时同步一份到原生侧（防升级/清数据丢失） */
  var nativeWriteTimer = null;
  /* 永久删除的墓碑：只记 id，不记内容。
     存在的唯一理由：云端共享是「按 id 合并」，本地删掉的记录如果对方清单里还在，
     下次同步就会被重新加回来。有了墓碑，合并时直接跳过，删了就是真的删了。 */
  var TOMB_MAX = 300;
  function tombOf(id) {
    var t = db.deleted;
    if (!(t instanceof Array)) return null;
    for (var k = 0; k < t.length; k++) if (t[k].id === id) return t[k];
    return null;
  }
  function markDeleted(id, fridgeId) {
    if (!(db.deleted instanceof Array)) db.deleted = [];
    if (tombOf(id)) return;
    db.deleted.push({ id: id, at: Date.now(), fridgeId: fridgeId || null });
    if (db.deleted.length > TOMB_MAX) db.deleted = db.deleted.slice(-TOMB_MAX);
  }

  function persist(target, silent) {
    var d = target || db;
    try { localStorage.setItem(DB_KEY, JSON.stringify(d)); } catch (e) {}
    if (!silent) {
      try {
        if (window.FGCloud && window.FGCloud.schedulePush) window.FGCloud.schedulePush();
      } catch (e) {}
    }
    try {
      clearTimeout(nativeWriteTimer);
      nativeWriteTimer = setTimeout(function () {
        var p = nativePlugin('VoiceInput');
        if (p && typeof p.saveBackup === 'function') {
          p.saveBackup({ json: JSON.stringify(db) }).catch(function () {});
        }
      }, 600);
    } catch (e) {}
  }
  function save() { persist(); }

  function nativePlugin(name) {
    try {
      var C = window.Capacitor;
      if (C && C.Plugins && C.Plugins[name]) return C.Plugins[name];
    } catch (e) {}
    return null;
  }

  /* 本地数据丢了（重装/清缓存/换壳升级）时，从原生备份拉回来 */
  function restoreFromNative() {
    if (hadLocalData) return;
    var p = nativePlugin('VoiceInput');
    if (!p || typeof p.loadBackup !== 'function') return;
    p.loadBackup().then(function (res) {
      if (!res || !res.json) return;
      var d = JSON.parse(res.json);
      if (!d || !d.fridges || !d.items || !d.items.length) return;
      var taken = [];
      d.fridges = d.fridges.map(function (f) { return normFridge(f, taken); });
      d.items = d.items.map(function (r) { return normItem(r, d.active || FIRST_FRIDGE); });
      if (!d.device) d.device = { id: uid(), name: '' };
      if (!(d.deleted instanceof Array)) d.deleted = [];
      if (d.cloud) delete d.cloud;
      if (!(d.shares instanceof Array)) {
        d.shares = d.fridges.map(function (f) {
          return { fridgeId: f.id, code: f.code, lastSync: 0 };
        });
      }
      db = d;
      items = d.items;
      persist();
      render();
      toast('已从本机备份恢复 ' + d.items.length + ' 条记录');
    }).catch(function () {});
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
  /* 常见冰箱食物 → 推荐保质期（天）。
   * 规则：同一位置优先匹配更长的词；英文按整词匹配，避免 egg 命中 eggplant。
   * 数值是「冷藏」的保守推荐，用户明确说了天数时以用户为准。 */
  var FOOD_DEFAULT_GROUPS = [
    { name: '乳制品 / 蛋', items: [
      [['牛奶', 'milk'], 7],
      [['酸奶', 'yogurt', 'yoghurt'], 7],
      [['鲜奶油', '淡奶油', 'cream'], 5],
      [['奶酪', '芝士', 'cheese'], 30],
      [['黄油', 'butter'], 60],
      [['豆浆', 'soy milk'], 3],
      [['鸡蛋', 'egg', 'eggs'], 30],
      [['鸭蛋', 'duck egg'], 30],
      [['鹌鹑蛋', 'quail egg'], 30],
      [['豆腐', 'tofu'], 3],
      [['豆干', 'dried tofu'], 7],
      [['腐竹', 'yuba'], 30]
    ]},
    { name: '肉类 / 水产', items: [
      [['猪肉', 'pork'], 3],
      [['牛肉', 'beef'], 3],
      [['羊肉', 'lamb', 'mutton'], 3],
      [['鸡肉', 'chicken'], 2],
      [['鸭肉', 'duck'], 2],
      [['排骨', 'ribs'], 3],
      [['五花肉', 'pork belly'], 3],
      [['肉馅', 'minced meat', 'ground meat'], 1],
      [['香肠', 'sausage'], 7],
      [['火腿', 'ham'], 7],
      [['培根', 'bacon'], 5],
      [['腊肉', 'cured meat'], 30],
      [['熟食', '卤味', 'deli'], 3],
      [['鱼', 'fish'], 2],
      [['三文鱼', 'salmon'], 2],
      [['带鱼', 'hairtail'], 2],
      [['虾', 'shrimp', 'prawn'], 2],
      [['螃蟹', 'crab'], 1],
      [['贝类', 'shellfish', 'clam'], 1],
      [['鱿鱼', 'squid'], 2],
      [['章鱼', 'octopus'], 2]
    ]},
    { name: '蔬菜', items: [
      [['青菜', 'bok choy', 'greens'], 3],
      [['菠菜', 'spinach'], 3],
      [['生菜', 'lettuce'], 3],
      [['油菜', 'rapeseed'], 3],
      [['白菜', 'napa cabbage'], 7],
      [['包菜', '卷心菜', 'cabbage'], 7],
      [['芹菜', 'celery'], 5],
      [['韭菜', 'chives'], 3],
      [['西兰花', 'broccoli'], 5],
      [['花菜', 'cauliflower'], 5],
      [['黄瓜', 'cucumber'], 7],
      [['西红柿', '番茄', 'tomato'], 7],
      [['茄子', 'eggplant'], 5],
      [['青椒', 'green pepper'], 7],
      [['辣椒', 'chili', 'pepper'], 7],
      [['胡萝卜', 'carrot'], 14],
      [['白萝卜', 'radish'], 14],
      [['土豆', '马铃薯', 'potato'], 14],
      [['红薯', '地瓜', 'sweet potato'], 14],
      [['山药', 'yam'], 14],
      [['芋头', 'taro'], 14],
      [['洋葱', 'onion'], 14],
      [['大蒜', '蒜', 'garlic'], 30],
      [['姜', 'ginger'], 30],
      [['玉米', 'corn'], 5],
      [['南瓜', 'pumpkin'], 7],
      [['冬瓜', 'winter melon'], 7],
      [['丝瓜', 'loofah'], 5],
      [['苦瓜', 'bitter melon'], 7],
      [['蘑菇', 'mushroom'], 5],
      [['香菇', 'shiitake'], 5],
      [['金针菇', 'enoki'], 5],
      [['木耳', 'wood ear'], 7],
      [['豆芽', 'bean sprouts'], 3],
      [['芦笋', 'asparagus'], 3],
      [['莲藕', 'lotus root'], 7],
      [['秋葵', 'okra'], 3],
      [['豌豆', 'peas'], 5],
      [['四季豆', 'green beans'], 5],
      [['荷兰豆', 'snow peas'], 5]
    ]},
    { name: '水果', items: [
      [['苹果', 'apple'], 15],
      [['青苹果', 'green apple'], 15],
      [['香蕉', 'banana'], 5],
      [['橙子', '橙', 'orange'], 14],
      [['橘子', 'mandarin', 'tangerine'], 14],
      [['柠檬', 'lemon'], 14],
      [['梨', 'pear'], 14],
      [['桃子', '桃', 'peach'], 5],
      [['油桃', 'nectarine'], 5],
      [['樱桃', '车厘子', 'cherry', 'cherries'], 5],
      [['葡萄', '提子', 'grape', 'grapes'], 7],
      [['草莓', 'strawberry', 'strawberries'], 3],
      [['蓝莓', 'blueberry', 'blueberries'], 5],
      [['树莓', 'raspberry'], 3],
      [['桑葚', 'mulberry'], 3],
      [['西瓜', 'watermelon'], 7],
      [['哈密瓜', 'cantaloupe'], 7],
      [['甜瓜', '香瓜', 'melon'], 7],
      [['火龙果', 'dragon fruit'], 7],
      [['榴莲', 'durian'], 3],
      [['木瓜', 'papaya'], 5],
      [['椰子', 'coconut'], 7],
      [['牛油果', 'avocado'], 5],
      [['猕猴桃', '奇异果', 'kiwi'], 7],
      [['芒果', 'mango'], 5],
      [['菠萝', '凤梨', 'pineapple'], 5],
      [['龙眼', 'longan'], 5],
      [['荔枝', 'lychee'], 5],
      [['石榴', 'pomegranate'], 14],
      [['柿子', 'persimmon'], 7],
      [['无花果', 'fig'], 3],
      [['百香果', 'passion fruit'], 7]
    ]},
    { name: '主食 / 熟食 / 速冻', items: [
      [['面包', 'bread'], 5],
      [['吐司', 'toast'], 5],
      [['馒头', 'steamed bun'], 3],
      [['花卷', 'bun'], 3],
      [['包子', 'bao', 'bun'], 3],
      [['饺子', 'dumpling', 'dumplings'], 3],
      [['馄饨', 'wonton'], 3],
      [['汤圆', 'glutinous rice ball'], 3],
      [['年糕', 'rice cake'], 5],
      [['米饭', 'rice'], 2],
      [['剩饭', 'leftover rice'], 2],
      [['面条', 'noodle', 'noodles'], 2],
      [['米线', 'rice noodle'], 2],
      [['粥', 'congee', 'porridge'], 2],
      [['汤', 'soup'], 3],
      [['披萨', 'pizza'], 3],
      [['汉堡', 'burger'], 2],
      [['三明治', 'sandwich'], 2],
      [['寿司', 'sushi'], 1],
      [['蛋糕', 'cake'], 3],
      [['月饼', 'mooncake'], 7],
      [['饼干', 'biscuit', 'cookie'], 30],
      [['方便面', 'instant noodles'], 180],
      [['冷冻水饺', 'frozen dumplings'], 90],
      [['冷冻汤圆', 'frozen rice balls'], 90],
      [['冷冻食品', '速冻食品', 'frozen food'], 90],
      [['剩菜', 'leftovers'], 3],
      [['盒饭', '便当', 'bento'], 2]
    ]},
    { name: '调料 / 酱料', items: [
      [['蜂蜜', 'honey'], 365],
      [['果酱', 'jam'], 30],
      [['花生酱', 'peanut butter'], 60],
      [['沙拉酱', 'salad dressing'], 30],
      [['蛋黄酱', 'mayonnaise'], 30],
      [['番茄酱', 'ketchup'], 30],
      [['酱油', 'soy sauce'], 180],
      [['醋', 'vinegar'], 365],
      [['蚝油', 'oyster sauce'], 60],
      [['辣椒酱', 'chili sauce'], 60],
      [['豆瓣酱', 'bean paste'], 60],
      [['芝麻酱', 'sesame paste'], 60],
      [['火锅底料', 'hot pot base'], 90]
    ]},
    { name: '饮料 / 甜品', items: [
      [['果汁', 'juice'], 5],
      [['奶茶', 'milk tea'], 1],
      [['可乐', 'cola'], 3],
      [['雪碧', 'sprite'], 3],
      [['汽水', 'soda'], 3],
      [['啤酒', 'beer'], 30],
      [['红酒', 'red wine'], 3],
      [['白酒', 'baijiu'], 365],
      [['咖啡', 'coffee'], 7],
      [['绿茶', 'green tea'], 7],
      [['红茶', 'black tea'], 7],
      [['茶', 'tea'], 1],
      [['矿泉水', 'mineral water'], 365],
      [['巧克力', 'chocolate'], 60],
      [['糖果', 'candy'], 180],
      [['布丁', 'pudding'], 3],
      [['果冻', 'jelly'], 7],
      [['冰淇淋', 'ice cream'], 30],
      [['雪糕', 'ice cream bar'], 30]
    ]},
    { name: '坚果 / 其他', items: [
      [['坚果', 'nuts'], 30],
      [['花生', 'peanut'], 30],
      [['核桃', 'walnut'], 30],
      [['板栗', 'chestnut'], 7],
      [['瓜子', 'sunflower seeds'], 90]
    ]}
  ];

  /* 英文按整词匹配；中文按子串匹配 */
  function matchFoodKey(text, key) {
    if (!key) return -1;
    if (/^[a-z0-9 ]+$/i.test(key)) {
      var safe = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      var re = new RegExp('(^|[^a-z0-9])' + safe + '($|[^a-z0-9])', 'i');
      var m = re.exec(text);
      return m ? m.index + m[1].length : -1;
    }
    return text.indexOf(key);
  }

  function defaultFoodDays(text) {
    var best = null;
    for (var g = 0; g < FOOD_DEFAULT_GROUPS.length; g++) {
      var list = FOOD_DEFAULT_GROUPS[g].items;
      for (var i = 0; i < list.length; i++) {
        var keys = list[i][0], days = list[i][1];
        for (var k = 0; k < keys.length; k++) {
          var idx = matchFoodKey(text, keys[k]);
          if (idx < 0) continue;
          if (!best || idx < best.idx || (idx === best.idx && keys[k].length > best.len)) {
            best = { days: days, idx: idx, len: keys[k].length };
          }
        }
      }
    }
    return best ? best.days : null;
  }

  function parseInput(text) {
    text = (text || '').trim();
    if (!text) return null;

    var days = null;
    var until = null;

    // 「已过期 / 坏了 / 馊了」说的是当前状态，不是保质期：
    // 先把这个词摘掉，后面按「已经过期」处理，不能再拿默认保质期往前推
    var expiredFlag = false;
    var expM = text.match(/(?:已经|已|早已|都)?\s*(?:过期|过保|坏了|坏掉|放坏了|馊了|变质)(?:了|的)?/);
    if (expM) { expiredFlag = true; text = text.replace(expM[0], ' '); }
    // 支持「到12月20日」和「2027 年 12 月 1 日」；写全年份时精确到当天 23:59
    var dateMatch = text.match(/(?:(\d{4})\s*年\s*)?(?:到|至)?\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日?/);
    if (dateMatch) {
      var now = new Date();
      var year = dateMatch[1] ? parseInt(dateMatch[1], 10) : now.getFullYear();
      var month = parseInt(dateMatch[2], 10);
      var day = parseInt(dateMatch[3], 10);
      var target = new Date(year, month - 1, day, 23, 59, 59, 999);
      if (!dateMatch[1] && target < now) target.setFullYear(target.getFullYear() + 1);
      days = Math.ceil((target - now) / 86400000);
      if (dateMatch[1]) until = target.getTime();
      text = text.replace(dateMatch[0], '');
    }

    // 具体时间点到期：明早8点 / 今晚9点 / 下午3点 / 20点 / 中午12点
    if (days === null) {
      var tm = text.match(/(?:(今|明|后)(天|日|早|晚))?\s*(?:(上午|早上|早晨|凌晨|中午|下午|傍晚|晚上|夜里|夜间)\s*)?(\d{1,2}|[一二三四五六七八九十]{1,2})\s*(?:点|[時时])/);
      if (tm) {
        var hour = cnToInt(tm[4]);
        if (!isNaN(hour) && hour >= 0 && hour <= 24) {
          var dayWord = tm[1] || '';
          var dayUnit = tm[2] || '';
          // 「明早」「今晚」这种把时间词并在一起的，补出上午/晚上
          var ap = tm[3] || (dayUnit === '早' ? '早上' : (dayUnit === '晚' ? '晚上' : ''));
          if (/下午|傍晚|晚上|夜里|夜间/.test(ap) && hour < 12) hour += 12;
          if (/上午|早上|早晨|凌晨/.test(ap) && hour === 12) hour = 0;
          var base = new Date();
          var off = dayWord === '明' ? 1 : (dayWord === '后' ? 2 : 0);
          base.setDate(base.getDate() + off);
          base.setHours(hour, 0, 0, 0);
          // 没说哪天且该时刻今天已过，顺延到明天同一时刻
          if (off === 0 && base.getTime() <= Date.now()) base.setDate(base.getDate() + 1);
          until = base.getTime();
          days = (until - Date.now()) / 86400000;
          text = text.replace(tm[0], '');
        }
      }
    }

    // 没有钟点的说法：后天中午 / 明早 / 今晚 / 明天下午……
    if (days === null) {
      var apM = text.match(/(今|明|后)(?:天)?\s*(早上|早晨|上午|中午|下午|傍晚|晚上|夜里|夜间|早|晚)/);
      if (apM) {
        var ap = apM[2];
        var hour = /早/.test(ap) ? 8 : (ap === '中午' ? 12 : (/下午|傍晚/.test(ap) ? 14 : 20));
        var off = apM[1] === '明' ? 1 : (apM[1] === '后' ? 2 : 0);
        var base = new Date();
        base.setDate(base.getDate() + off);
        base.setHours(hour, 0, 0, 0);
        if (off === 0 && base.getTime() <= Date.now()) base.setDate(base.getDate() + 1);
        until = base.getTime();
        days = (until - Date.now()) / 86400000;
        text = text.replace(apM[0], '');
      }
    }

    // 惯用说法先认（长的在前，避免"一年半"被"半年"截断）
    if (days === null) {
      var FIXED = [['大后天', 3], ['一年半', 548], ['后天', 2], ['明天', 1], ['半年', 183], ['半个月', 15], ['一年', 365]];
      for (var f = 0; f < FIXED.length; f++) {
        if (text.indexOf(FIXED[f][0]) >= 0) {
          days = FIXED[f][1];
          text = text.replace(FIXED[f][0], '');
          break;
        }
      }
    }

    // 半天（「半个月」已被上面的 FIXED 先吃掉，不会冲突）
    if (days === null) {
      var halfM = text.match(/半\s*个?\s*天/);
      if (halfM) { days = 0.5; text = text.replace(halfM[0], ''); }
    }

    // 英文说法：banana two days / milk 2 days / yogurt 3d / apple a week / egg 1 hour
    if (days === null) {
      var EN_NUM = {
        one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
        eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, twenty: 20, thirty: 30
      };
      var enM = text.match(/\b(\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|twenty|thirty|an?)\s*(days?|d|hours?|hrs?|weeks?|wks?|months?|years?)\b/i);
      if (enM) {
        var ev = enM[1].toLowerCase();
        var enNum = /^\d/.test(ev) ? parseFloat(ev) : ((ev === 'a' || ev === 'an') ? 1 : EN_NUM[ev]);
        if (!isNaN(enNum)) {
          var eu = enM[2].toLowerCase();
          if (eu === 'd' || eu.indexOf('day') === 0) days = enNum;
          else if (eu.indexOf('hour') === 0 || eu.indexOf('hr') === 0) days = enNum / 24;
          else if (eu.indexOf('week') === 0 || eu.indexOf('wk') === 0) days = enNum * 7;
          else if (eu.indexOf('month') === 0) days = enNum * 30;
          else if (eu.indexOf('year') === 0) days = enNum * 365;
          if (days > 0 && days < 1 / 1440) days = 0;
          text = text.replace(enM[0], ' ');
        }
      }
    }

    // 半小时（放在「半天」旁边，奶茶这类常用）
    if (days === null) {
      var halfU = text.match(/半\s*个?\s*(?:小时|钟头|钟)/);
      if (halfU) { days = 0.5 / 24; text = text.replace(halfU[0], ' '); }
    }

    if (days === null) {
      // 单位：毫秒/秒/分钟/小时/天/周/月/年
      // 支持小数（0.000 天）与中文数字（零天、三天），整段要一起吃干净，别留在名字里
      var unitMatch = text.match(/(\d+(?:\.\d+)?|[零一二两三四五六七八九十百]+)\s*(?:个\s*)?(毫秒|秒钟|秒|分钟|小时|钟头|天|日|周|星期|个月|月|年)/);
      if (unitMatch) {
        var rawNum = unitMatch[1];
        var num = /^\d/.test(rawNum) ? parseFloat(rawNum) : cnToInt(rawNum);
        if (!isNaN(num)) {
          var unit = unitMatch[2];
          if (unit === '毫秒') days = num / 86400000;
          else if (unit.indexOf('秒') >= 0) days = num / 86400;
          else if (unit === '分钟') days = num / 1440;
          else if (unit === '小时' || unit === '钟头') days = num / 24;
          else if (unit === '周' || unit === '星期') days = num * 7;
          else if (unit.indexOf('月') >= 0) days = num * 30;
          else if (unit === '年') days = num * 365;
          else days = num;
          // 不到 1 分钟一律算「今天」，不显示成 0.000001 天这种数
          if (days > 0 && days < 1 / 1440) days = 0;
          text = text.replace(unitMatch[0], ' ');
        }
      }
    }

    // 语音常把「零天」听成「零」，只剩一个零字也要认（「牛奶零」= 牛奶今天到期）
    if (days === null) {
      var tailZero = text.match(/(?:零|[0O])\s*$/);
      if (tailZero) { days = 0; text = text.replace(tailZero[0], ' '); }
    }

    // 语音常把「零天」听成「零点」，也当今天吃掉
    if (days === null) {
      var zeroM = text.match(/(?:零|[0O])\s*[点時时]/);
      if (zeroM) { days = 0; text = text.replace(zeroM[0], ''); }
    }
    // 「今天」「当天」兜底（放在单位解析之后，避免抢掉"今天买的酸奶 3天"里的 3 天）
    if (days === null) {
      var todayM = text.match(/今[天日]|当[天日]/);
      if (todayM) { days = 0; text = text.replace(todayM[0], ''); }
    }

    // 说过「已过期」就别再拿默认保质期往上补，否则「霸王茶姬已过期」会被记成 1 天
    var defaulted = false;
    if (days === null && !expiredFlag) {
      var def = defaultFoodDays(text);
      if (def !== null) { days = def; defaulted = true; }
    }
    if (days === null && !expiredFlag) { days = 7; defaulted = true; }

    // 已经过期：说了「过期 N 天」就往前推 N 天，没说天数就是刚刚过期
    if (expiredFlag) days = (!days) ? 0 : -Math.abs(days);

    // 名字清洗：时间片段被摘走后留下的标点、孤立小数（「0.」「.5」）和连接词一并去掉
    var name = text
      .replace(/[，,。！!、；;：:]+/g, ' ')
      .replace(/\s*[\d]*\.[\d]*\s*$/, ' ')
      .replace(/^[\s\d.]+$/, '')
      .replace(/^[\s的]+|[\s的]+$/g, '')
      .replace(/\s*(?:到了|到期|到|至|还剩|剩)\s*$/, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!name) return null;
    return { name: name, days: days, until: until, defaulted: defaulted, expired: expiredFlag };
  }

  /* ---------- 添加 ---------- */
  function addItem(text) {
    var parsed = parseInput(text);
    if (!parsed) { toast('没听清楚，再说一次试试'); return; }
    var addedAt = Date.now();
    var expireAt;
    if (parsed.expired) {
      // 已经过期：刚过期就是现在（往前 1 分钟以保证落进「已过期」栏），说了「过期 2 天」就再往前推
      expireAt = parsed.days < 0 ? addedAt + parsed.days * 86400000 : addedAt - 60000;
    } else if (parsed.until) {
      // 说了具体钟点，就精确到那一刻
      expireAt = parsed.until;
    } else if (parsed.days === 0) {
      // 「今天到期」给到当天结束，而不是立刻算过期
      var endOfDay = new Date(addedAt);
      endOfDay.setHours(23, 59, 59, 999);
      expireAt = endOfDay.getTime();
    } else {
      expireAt = addedAt + parsed.days * 86400000;
    }
    items.push({
      id: uid(),
      fridgeId: db.active,
      name: parsed.name,
      days: parsed.days,
      addedAt: addedAt,
      expireAt: expireAt,
      createdText: text,
      archived: false,
      archivedAt: null,
      updatedAt: addedAt
    });
    save();
    render();
    var whenText = parsed.expired
      ? (parsed.days < 0 ? '过期 ' + Math.abs(parsed.days) + ' 天' : '过期')
      : ((parsed.defaulted ? '默认 ' : '') + fmtWhen(parsed));
    toast('已记录：' + parsed.name + ' · ' + whenText);
  }

  /* ---------- 分级 ---------- */
  function fmtDays(d) {
    if (d === 0) return '今天';
    if (d === 0.5) return '半天';
    if (d < 1) return Math.max(1, Math.round(d * 24)) + ' 小时';
    if (Math.abs(d - Math.round(d)) > 0.02) return Math.round(d * 24) + ' 小时';
    return Math.round(d) + ' 天';
  }
  // 说了具体钟点时，反馈成「明天 08:00」这种确定性说法，避免歧义
  function fmtWhen(p) {
    if (!p.until) return fmtDays(p.days);
    var d = new Date(p.until), n = new Date();
    var hh = ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
    if (d.toDateString() === n.toDateString()) return '今天 ' + hh;
    var t = new Date(n.getTime() + 86400000);
    if (d.toDateString() === t.toDateString()) return '明天 ' + hh;
    if (d.getFullYear() !== n.getFullYear()) {
      return d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate() + ' ' + hh;
    }
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + hh;
  }

  // 「已移出冰箱」列表用：今天 / 昨天 / 几月几日，带时:分，方便区分同名食物
  function fmtArchivedAt(ts) {
    if (!ts) return '移出时间不详';
    var d = new Date(ts), n = new Date();
    var hh = ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
    function sameDay(a, b) {
      return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth()
        && a.getDate() === b.getDate();
    }
    if (sameDay(d, n)) return '今天 ' + hh + ' 移出';
    if (sameDay(d, new Date(n.getTime() - 86400000))) return '昨天 ' + hh + ' 移出';
    if (d.getFullYear() === n.getFullYear()) {
      return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + hh + ' 移出';
    }
    return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + hh + ' 移出';
  }
  function levelOf(item) {
    var ms = item.expireAt - Date.now();
    if (ms <= 0) {
      // 过期单独一档：已经不能吃了，不该混在「今天」里
      var overHours = Math.floor(-ms / 3600000);
      var overText = overHours < 24 ? '过期' : '过期 ' + Math.floor(overHours / 24) + ' 天';
      return { key: 'expired', label: overText };
    }
    var hours = ms / 3600000;
    // 说的是「今天 / 0 天」：就显示「今天」，别折算成「只剩 3 小时」让人以为是保质期 3 小时
    if (item.days === 0 && hours > 0) {
      return { key: 'danger', remain: 1, label: '今天' };
    }
    // 不足一天显示小时，避免「半天」被四舍五入成 1 天
    if (hours <= 12) return { key: 'danger', label: Math.max(1, Math.round(hours)) + ' 小时' };
    var remain = Math.ceil(hours / 24);
    if (remain <= 1) return { key: 'danger', label: remain + ' 天' };
    if (remain <= 3) return { key: 'warn', remain: remain, label: remain + ' 天' };
    if (remain <= 7) return { key: 'safe', remain: remain, label: remain + ' 天' };
    return { key: 'later', remain: remain, label: remain + ' 天' };
  }
  /* 食物 → 图标。匹配规则：取名称里出现位置最靠前的关键词；
   * 位置相同则取更长的（「奶酪」优先于「奶」）。
   * 名称里明显有两种食材（「芒果菠萝」/「牛肉 鸡蛋」/「番茄+鸡蛋」）时显示两个图标。 */
  var EMOJI_MAP = [
    // 水果
    ['芒果','🥭'], ['菠萝','🍍'], ['凤梨','🍍'], ['猕猴桃','🥝'], ['奇异果','🥝'],
    ['橙子','🍊'], ['橘子','🍊'], ['橙','🍊'], ['柠檬','🍋'], ['梨','🍐'],
    ['水蜜桃','🍑'], ['桃子','🍑'], ['桃','🍑'], ['樱桃','🍒'], ['车厘子','🍒'],
    ['蓝莓','🫐'], ['树莓','🫐'], ['桑葚','🫐'], ['草莓','🍓'], ['西瓜','🍉'],
    ['哈密瓜','🍈'], ['甜瓜','🍈'], ['香瓜','🍈'], ['火龙果','🍈'], ['榴莲','🍈'],
    ['木瓜','🍈'], ['椰子','🥥'], ['牛油果','🥑'], ['葡萄','🍇'], ['提子','🍇'],
    ['龙眼','🍇'], ['香蕉','🍌'], ['苹果','🍎'], ['青苹果','🍏'], ['水果','🍇'],
    ['柚子','🍊'], ['西柚','🍊'], ['葡萄柚','🍊'], ['香柚','🍊'],
    // 蔬菜
    ['西红柿','🍅'], ['小番茄','🍅'], ['番茄','🍅'], ['黄瓜','🥒'], ['青瓜','🥒'],
    ['丝瓜','🥒'], ['苦瓜','🥒'], ['冬瓜','🥒'], ['土豆','🥔'], ['马铃薯','🥔'],
    ['红薯','🍠'], ['地瓜','🍠'], ['山药','🥔'], ['芋头','🥔'], ['胡萝卜','🥕'],
    ['白萝卜','🥕'], ['萝卜','🥕'], ['洋葱','🧅'], ['大蒜','🧄'], ['蒜','🧄'],
    ['玉米','🌽'], ['金针菇','🍄'], ['香菇','🍄'], ['蘑菇','🍄'], ['木耳','🍄'],
    ['茄子','🍆'], ['辣椒','🌶️'], ['青椒','🌶️'], ['尖椒','🌶️'], ['西兰花','🥦'],
    ['花菜','🥦'], ['白菜','🥬'], ['青菜','🥬'], ['油菜','🥬'], ['菠菜','🥬'],
    ['生菜','🥬'], ['韭菜','🥬'], ['芹菜','🥬'], ['包菜','🥬'], ['卷心菜','🥬'],
    ['甘蓝','🥬'], ['芦笋','🥬'], ['豆芽','🌱'], ['南瓜','🎃'], ['豆腐','🧈'],
    ['豆干','🧈'], ['腐竹','🧈'], ['西葫芦','🥒'], ['海带','🥬'], ['紫菜','🥬'],
    ['裙带菜','🥬'], ['银耳','🍄'], ['秋葵','🥬'], ['莲藕','🥬'],
    // 肉蛋水产
    ['五花肉','🥩'], ['猪肉','🥩'], ['牛肉','🥩'], ['肉','🥩'], ['羊肉','🍖'],
    ['排骨','🍖'], ['鸡腿','🍗'], ['鸡翅','🍗'], ['鸡肉','🍗'], ['鸡','🍗'],
    ['鸭','🍗'], ['鹅','🍗'], ['鸡蛋','🥚'], ['鸭蛋','🥚'], ['蛋','🥚'],
    ['香肠','🌭'], ['火腿','🌭'], ['培根','🥓'], ['腊肉','🥓'], ['三文鱼','🐟'],
    ['带鱼','🐟'], ['鱼','🐟'], ['龙虾','🦞'], ['虾','🦐'], ['螃蟹','🦀'],
    ['蟹','🦀'], ['生蚝','🦪'], ['贝','🦪'], ['鱿鱼','🦑'], ['章鱼','🐙'],
    ['花甲','🦪'], ['扇贝','🦪'], ['花蛤','🦪'], ['蛤蜊','🦪'], ['皮蛋','🥚'],
    ['咸蛋','🥚'], ['鸭脖','🍗'], ['鸡爪','🍗'], ['猪蹄','🍖'], ['牛腩','🥩'],
    // 主食
    ['剩菜','🍱'], ['盒饭','🍱'], ['便当','🍱'], ['剩饭','🍚'], ['米饭','🍚'],
    ['饭','🍚'], ['方便面','🍜'], ['挂面','🍜'], ['拉面','🍜'], ['面条','🍜'],
    ['米线','🍜'], ['螺蛳粉','🍜'], ['饺子','🥟'], ['馄饨','🥟'], ['包子','🥟'],
    ['馒头','🍞'], ['花卷','🍞'], ['吐司','🍞'], ['面包','🍞'], ['蛋糕','🍰'],
    ['饼干','🍪'], ['月饼','🥮'], ['粥','🥣'], ['麻辣烫','🍲'], ['火锅','🍲'],
    ['汤','🍲'], ['披萨','🍕'], ['汉堡','🍔'], ['三明治','🥪'], ['薯条','🍟'],
    ['炸鸡','🍗'], ['寿司','🍣'], ['汤圆','🍡'], ['年糕','🍡'],
    ['粽子','🍙'], ['面粉','🌾'], ['燕麦','🥣'], ['麦片','🥣'], ['小米','🍚'],
    ['糯米','🍚'], ['大米','🍚'], ['馕','🍞'], ['油条','🥖'], ['烧麦','🥟'],
    // 奶饮调料
    ['牛奶','🥛'], ['酸奶','🥛'], ['豆浆','🥛'], ['奶','🥛'], ['奶酪','🧀'],
    ['芝士','🧀'], ['黄油','🧈'], ['冰淇淋','🍦'], ['雪糕','🍦'], ['果汁','🧃'],
    ['奶茶','🧋'], ['可乐','🥤'], ['雪碧','🥤'], ['汽水','🥤'], ['饮料','🥤'],
    ['咖啡','☕'], ['绿茶','🍵'], ['红茶','🍵'], ['茶','🍵'], ['啤酒','🍺'],
    ['红酒','🍷'], ['白酒','🥃'], ['酒','🥃'], ['矿泉水','💧'], ['水','💧'],
    ['蜂蜜','🍯'], ['果酱','🍯'], ['巧克力','🍫'], ['糖果','🍬'], ['糖','🍬'],
    ['布丁','🍮'], ['果冻','🍮'], ['养乐多','🥛'], ['乳酸菌','🥛'], ['豆奶','🥛'],
    ['椰汁','🥤'], ['酸梅汤','🥤'], ['气泡水','💧'], ['苏打水','💧'],
    // 其他
    ['维生素','💊'], ['胶囊','💊'], ['药','💊'], ['花生','🥜'], ['核桃','🌰'],
    ['板栗','🌰'], ['坚果','🌰'], ['瓜子','🌰']
  ];

  /* 英文别名：按整词匹配（\b），避免 steak 命中 tea、hamburger 命中 ham */
  var EMOJI_EN = [
    ['watermelon','🍉'], ['apple','🍎'], ['orange','🍊'], ['lemon','🍋'], ['banana','🍌'],
    ['grape','🍇'], ['strawberry','🍓'], ['blueberry','🫐'], ['raspberry','🫐'], ['pear','🍐'],
    ['peach','🍑'], ['cherry','🍒'], ['mango','🥭'], ['pineapple','🍍'], ['coconut','🥥'],
    ['kiwi','🥝'], ['avocado','🥑'], ['melon','🍈'], ['tomato','🍅'], ['cucumber','🥒'],
    ['potato','🥔'], ['carrot','🥕'], ['onion','🧅'], ['garlic','🧄'], ['corn','🌽'],
    ['mushroom','🍄'], ['eggplant','🍆'], ['pumpkin','🎃'], ['broccoli','🥦'], ['cabbage','🥬'],
    ['lettuce','🥬'], ['spinach','🥬'], ['pepper','🌶️'], ['celery','🥬'],
    ['beef','🥩'], ['pork','🥩'], ['steak','🥩'], ['chicken','🍗'], ['egg','🥚'],
    ['bacon','🥓'], ['sausage','🌭'], ['ham','🌭'], ['fish','🐟'], ['salmon','🐟'],
    ['shrimp','🦐'], ['crab','🦀'], ['lobster','🦞'], ['squid','🦑'], ['oyster','🦪'],
    ['rice','🍚'], ['noodle','🍜'], ['dumpling','🥟'], ['bread','🍞'], ['toast','🍞'],
    ['cake','🍰'], ['cookie','🍪'], ['pizza','🍕'], ['sandwich','🥪'], ['hamburger','🍔'],
    ['sushi','🍣'], ['soup','🍲'], ['porridge','🥣'], ['bento','🍱'], ['fries','🍟'],
    ['milk','🥛'], ['yogurt','🥛'], ['yoghurt','🥛'], ['cheese','🧀'], ['butter','🧈'],
    ['ice cream','🍦'], ['juice','🧃'], ['coffee','☕'], ['tea','🍵'], ['beer','🍺'],
    ['wine','🍷'], ['water','💧'], ['honey','🍯'], ['chocolate','🍫'], ['candy','🍬'],
    ['pudding','🍮'], ['popcorn','🍿'], ['medicine','💊'], ['pill','💊'], ['peanut','🥜'],
    ['walnut','🌰'], ['nut','🌰'], ['ice','🧊']
  ];

  function emojiHits(name) {
    var hits = [];
    for (var i = 0; i < EMOJI_MAP.length; i++) {
      var k = EMOJI_MAP[i][0];
      var p = name.indexOf(k);
      if (p < 0) continue;
      hits.push({ p: p, len: k.length, e: EMOJI_MAP[i][1] });
    }
    var lower = name.toLowerCase();
    for (var j = 0; j < EMOJI_EN.length; j++) {
      var w = EMOJI_EN[j][0];
      var re = new RegExp('(^|[^a-z])(' + w + ')(s|es)?(?![a-z])');
      var m = re.exec(lower);
      if (!m) continue;
      var at = m.index + m[1].length;
      hits.push({ p: at, len: m[2].length, e: EMOJI_EN[j][1] });
    }
    hits.sort(function (a, b) { return a.p - b.p || b.len - a.len; });
    return hits;
  }

  /* 老安卓（8 及以下）缺 Emoji 11+ 字形，新图标会变成方框，这里按系统版本降级 */
  var ANDROID_MAJOR = (function () {
    var m = /Android\s+(\d+)/.exec(navigator.userAgent || '');
    return m ? parseInt(m[1], 10) : 99;
  })();
  var EMOJI_FALLBACK = {
    '🥭': '🍈', '🥬': '🥦', '🥟': '🍥', '🥮': '🍰', '🦞': '🦐', '🫐': '🍇',
    '🧋': '🥤', '🧈': '🧀', '🧅': '🥕', '🧄': '🥕', '🦪': '🦀', '🧃': '🥤',
    '🥣': '🍲'
  };

  /* 通用食物图标：词表里实在认不出来的食物（火龙果的邻居、亲戚送的腌菜……）
   * 一律用它顶替，绝不再用「便当盒」这类会误导的图标。 */
  var EMOJI_GENERIC = '🥘';

  /* 认不出具体食材时，退一步看名称里有没有类别字，给一个同类通用图标，
   * 至少让图标「有个归属」。按顺序匹配，先命中先用。 */
  var EMOJI_FUZZY = [
    [/瓜/, '🍈'],
    [/汁|奶|饮|汽水|苏打|气泡|咖啡|茶|酒/, '🥤'],
    [/蛋/, '🥚'],
    [/鱼|虾|蟹|贝|蛤|蚬|螺|鱿|墨斗|海参|海蜇/, '🐟'],
    [/肉|排|骨|蹄|肘|肝|肚|肠|筋|腩|腱|翅|爪|脖|舌/, '🥩'],
    [/果|莓|桃|梨|橙|柑|橘|柚|蕉|葡|提|枣|柿|杏|李|梅|荔|榴|芒|枇杷|山楂/, '🍎'],
    [/椒/, '🌶️'],
    [/油|酱|醋|盐|糖|香料|调料|料包/, '🧂'],
    [/零食|小吃|薯片|虾条|果脯/, '🍪'],
    [/菜|苗|芽|菇|菌|笋|藕|豆|葱|蒜|姜|薯|芋|茄|萝卜|芹|菠|苋|蒿|蓝|藻|耳/, '🥬'],
    [/面|饭|米|粉|饼|包|馒|饺|粽|粥|糕|卷|馍|团|酥/, '🍚'],
    [/坚果|仁|籽|核|干/, '🥜'],
    [/药|胶囊|维生素|丸/, '💊']
  ];

  function emojiFuzzy(name) {
    for (var i = 0; i < EMOJI_FUZZY.length; i++) {
      if (EMOJI_FUZZY[i][0].test(name)) return EMOJI_FUZZY[i][1];
    }
    return EMOJI_GENERIC;
  }

  /* 数「有几个图标」，用于决定要不要缩小字号。
   * 像 🍽️ 这种带变体选择符（U+FE0F）的单图标，字符长度是 3，得折算成 1。 */
  function emojiLen(s) {
    var arr = Array.from ? Array.from(s) : String(s).split('');
    var n = 0;
    for (var i = 0; i < arr.length; i++) {
      var c = arr[i];
      if (c === '\uFE0F' || c === '\u200D') continue;
      n++;
    }
    return n;
  }

  function emojiOf(name) {
    name = String(name || '');
    if (!name) return EMOJI_GENERIC;
    var hits = emojiHits(name);
    if (!hits.length) return emojiFuzzy(name);

    var first = hits[0];
    var out = [first.e];
    // 明显是两样食材才配第二个图标，避免「鸡胸肉」被拆成 🍗🥩
    var hasSep = /[、,，+\/\s]|和|跟|与/.test(name);
    for (var j = 1; j < hits.length && out.length < 2; j++) {
      var h = hits[j];
      if (out.indexOf(h.e) >= 0) continue;
      if (h.p < first.p + first.len) continue;   // 和第一个图标重叠（ice cream 里的 ice）
      var ok = hasSep || (first.len >= 2 && h.len >= 2);
      if (ok) out.push(h.e);
    }
    if (ANDROID_MAJOR < 9) {
      out = out.map(function (e) { return EMOJI_FALLBACK[e] || e; });
    }
    return out.join('');
  }

  /* 用户自己挑过图标就用挑的；没挑过就按名称自动匹配 */
  function iconOf(item) {
    var ic = String((item && item.icon) || '');
    if (ic) return ANDROID_MAJOR < 9 ? (EMOJI_FALLBACK[ic] || ic) : ic;
    return emojiOf((item && item.name) || '');
  }

  /* 图标选择器的候选清单，按类别分组 */
  var ICON_GROUPS = [
    { name: '水果', list: ['🍎','🍏','🍐','🍊','🍋','🍌','🍉','🍇','🍓','🫐','🍈','🍒','🍑','🥭','🍍','🥥','🥝','🥑'] },
    { name: '蔬菜', list: ['🥬','🥦','🥒','🌶️','🌽','🥕','🧅','🧄','🥔','🍠','🍄','🍆','🎃','🌱','🥗'] },
    { name: '肉蛋水产', list: ['🥩','🍖','🍗','🥚','🍳','🥓','🌭','🐟','🦐','🦀','🦞','🦑','🐙','🦪','🐔'] },
    { name: '主食熟食', list: ['🍚','🍜','🥟','🍞','🥖','🥐','🍰','🍪','🥮','🥣','🍲','🍕','🥪','🍟','🍣','🍡','🍙','🍱'] },
    { name: '奶饮甜品', list: ['🥛','🧀','🧈','🍦','🧃','🧋','🥤','☕','🍵','🍺','🍷','🥃','💧','🍯','🍫','🍬','🍮','🍿'] },
    { name: '其他', list: ['🥘','🍽️','🥫','💊','🥜','🌰','🧊'] }
  ];

  /* ---------- 渲染 ---------- */
  function fridgeName(id) {
    for (var i = 0; i < db.fridges.length; i++) {
      if (db.fridges[i].id === id) return db.fridges[i].name;
    }
    return '冰箱';
  }

  function renderFridgeBar() {
    var bar = $('fridgeBar');
    if (!bar) return;
    bar.innerHTML = '';
    db.fridges.forEach(function (f) {
      var n = items.filter(function (i) { return i.fridgeId === f.id && !i.archived; }).length;
      var b = document.createElement('button');
      b.className = 'fridge-chip' + (f.id === db.active ? ' on' : '');
      b.innerHTML = '<span>' + escapeHtml(f.name) + '</span><i>' + n + '</i>';
      b.addEventListener('click', function () {
        if (db.active === f.id) return;
        db.active = f.id;
        persist();
        render();
      });
      bar.appendChild(b);
    });
  }

  function render() {
    var keepY = window.scrollY;      // 重建列表时页面高度会短暂塌陷，滚动位置得自己守住
    renderFridgeBar();
    var scope = items.filter(function (i) { return i.fridgeId === db.active; });
    var active = scope.filter(function (i) { return !i.archived; });
    var groups = { expired: [], danger: [], warn: [], safe: [], later: [] };
    active.forEach(function (item) {
      var lv = levelOf(item);
      groups[lv.key].push({ item: item, lv: lv });
    });

    // 每组统一按到期时间从早到晚排：过期栏里「过期最久」的在最上面，
    // 其余各栏也是越早到期越靠前，先该吃的排在前面。
    Object.keys(groups).forEach(function (key) {
      groups[key].sort(function (a, b) { return (a.item.expireAt || 0) - (b.item.expireAt || 0); });
    });

    Object.keys(groups).forEach(function (key) {
      var box = document.querySelector('.card-list[data-level="' + key + '"]');
      box.innerHTML = '';
      groups[key].forEach(function (entry) { box.appendChild(makeCard(entry.item, entry.lv)); });
      var section = box.closest('.group');
      section.style.display = groups[key].length ? '' : 'none';
    });

    $('cntExpired').textContent = groups.expired.length;
    $('cntDanger').textContent = groups.danger.length;
    $('cntWarn').textContent = groups.warn.length;
    $('cntSafe').textContent = groups.safe.length;
    $('emptyState').hidden = active.length > 0;
    renderSettingsInfo();
    renderShareList();

    // 按移出时间从近到远排，最近移出的在最上面
    var archived = scope.filter(function (i) { return i.archived; }).sort(function (a, b) {
      return (b.archivedAt || b.updatedAt || 0) - (a.archivedAt || a.updatedAt || 0);
    });
    $('archiveCount').textContent = archived.length;
    var al = $('archiveList');
    al.innerHTML = '';
    archived.forEach(function (item) {
      var div = document.createElement('div');
      div.className = 'archive-item';
      // 同名食物常有多个，显示移出日期 + 时间才能区分
      var when = item.archivedAt || item.updatedAt || item.addedAt;
      var delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn danger' + (armDel === item.id ? ' armed' : '');
      delBtn.dataset.id = item.id;
      delBtn.textContent = armDel === item.id ? '确认删除' : '永久删除';
      delBtn.onclick = function () {
        if (armDel !== item.id) { armForDelete(item.id); return; }
        purgeItem(item);
      };
      var backBtn = document.createElement('button');
      backBtn.type = 'button';
      backBtn.className = 'btn';
      backBtn.textContent = '放回冰箱';
      backBtn.onclick = function () {
        resetArms();
        item.archived = false; item.archivedAt = null; item.updatedAt = Date.now();
        save(); render();
      };

      div.innerHTML = '<span class="arc-emoji">' + iconOf(item) + '</span>' +
        '<span class="arc-main"><span class="n">' + escapeHtml(item.name) + '</span>' +
        '<span class="arc-meta">' + fmtArchivedAt(when) + '</span></span>';
      div.appendChild(delBtn);
      div.appendChild(backBtn);
      al.appendChild(div);
    });

    // 归档为空时把列表收起来，标题和「清空」都不显示数量
    var clearBtn = $('archiveClear');
    if (clearBtn) clearBtn.hidden = archived.length === 0;
    if (!archived.length) {
      al.hidden = true;
      armDel = null; armClear = 0;
    }
    paintArms();
    if (keepY > 0 && Math.abs(window.scrollY - keepY) > 1) window.scrollTo(0, keepY);
  }

  /* 归档区的两步确认：先点一次按钮变红，再点一次才真的删；4 秒没动手自动复位。
     复位只原地改按钮文字，不整表重渲染 —— 重渲染会让列表瞬间清空、页面高度塌陷，
     滚动位置被带跑，用户第二次点就落到空处（真机踩过这个坑）。 */
  var armDel = null;      // 正在等第二次确认的食物 id
  var armClear = 0;       // 「清空」的确认时间戳，0 = 未激活
  var armTimer = null;

  function paintArms() {
    Array.prototype.forEach.call(document.querySelectorAll('.archive-item .btn.danger'), function (b) {
      var on = !!armDel && b.dataset.id === armDel;
      b.classList.toggle('armed', on);
      b.textContent = on ? '确认删除' : '永久删除';
    });
    var c = $('archiveClear');
    if (c) {
      var armed = armClear > 0;
      c.textContent = armed ? '真的清空？' : '清空';
      c.classList.toggle('armed', armed);
    }
  }
  function resetArms() {
    armDel = null; armClear = 0;
    clearTimeout(armTimer); armTimer = null;
    paintArms();
  }
  function armTimeout() {
    clearTimeout(armTimer);
    armTimer = setTimeout(function () { resetArms(); }, 4000);
  }
  function armForDelete(id) {
    armClear = 0;
    armDel = id;
    armTimeout();
    paintArms();
  }

  function purgeItem(item) {
    resetArms();
    for (var k = items.length - 1; k >= 0; k--) {
      if (items[k].id === item.id) items.splice(k, 1);
    }
    markDeleted(item.id, item.fridgeId);
    save();
    render();
    toast('已永久删除：' + item.name);
  }

  function clearArchived() {
    var n = 0;
    for (var k = items.length - 1; k >= 0; k--) {
      if (items[k].fridgeId === db.active && items[k].archived) {
        markDeleted(items[k].id, items[k].fridgeId);
        items.splice(k, 1);
        n++;
      }
    }
    resetArms();
    if (!n) { render(); toast('没有可清空的记录'); return; }
    save();
    render();
    toast('已永久删除 ' + n + ' 条');
  }

  function archiveItem(item) {
    item.archived = true;
    item.archivedAt = Date.now();
    item.updatedAt = Date.now();
    save();
    render();
    toast('已移出冰箱：' + item.name);
  }

  /* ---------- 编辑食物：名称 / 图标 / 到期日期 ---------- */
  var editingItem = null;
  var editingIcon = '';

  function dateValue(ts) {
    var d = new Date(ts);
    return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' +
      ('0' + d.getDate()).slice(-2);
  }
  function fmtDate(ts) {
    var d = new Date(ts);
    return d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate();
  }
  function fmtDefaultDays(d) {
    if (d >= 365 && d % 365 === 0) return (d / 365) + ' 年';
    if (d >= 30 && d % 30 === 0) return (d / 30) + ' 个月';
    return d + ' 天';
  }

  function renderIconPicker() {
    var box = $('iconPicker');
    if (!box) return;
    box.innerHTML = '';

    var auto = document.createElement('button');
    auto.type = 'button';
    auto.className = 'icon-auto' + (editingIcon ? '' : ' on');
    auto.textContent = '自动（按名称匹配）';
    auto.addEventListener('click', function () { editingIcon = ''; renderIconPicker(); });
    box.appendChild(auto);

    ICON_GROUPS.forEach(function (g) {
      var h = document.createElement('h5');
      h.textContent = g.name;
      box.appendChild(h);
      var grid = document.createElement('div');
      grid.className = 'icon-grid';
      g.list.forEach(function (raw) {
        var e = ANDROID_MAJOR < 9 ? (EMOJI_FALLBACK[raw] || raw) : raw;
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'icon-cell' + (editingIcon === e ? ' on' : '');
        b.textContent = e;
        b.addEventListener('click', function () { editingIcon = e; renderIconPicker(); });
        grid.appendChild(b);
      });
      box.appendChild(grid);
    });
    updateIconHint();
  }

  function updateIconHint() {
    var hint = $('iconHint');
    if (!hint) return;
    if (editingIcon) { hint.textContent = '已选 ' + editingIcon; return; }
    var inp = $('itemNameInput');
    hint.textContent = '自动 ' + emojiOf((inp && inp.value || '').trim());
  }

  function openDateEditor(item) {
    editingItem = item;
    editingIcon = item.icon || '';
    var nameInp = $('itemNameInput');
    if (nameInp) nameInp.value = item.name;
    var cur = $('dateCurrent');
    if (cur) cur.textContent = '当前到期：' + fmtDate(item.expireAt) + ' · ' + levelOf(item).label;
    var inp = $('dateInput');
    if (inp) inp.value = dateValue(item.expireAt);
    renderIconPicker();
    openSheet('datePanel');
  }

  function setDateDays(offset) {
    var d = new Date();
    d.setDate(d.getDate() + offset);
    var inp = $('dateInput');
    if (inp) inp.value = dateValue(d.getTime());
  }

  function saveDateEditor() {
    if (!editingItem) return;
    var nameInp = $('itemNameInput');
    var nm = (nameInp && nameInp.value || '').replace(/\s+/g, ' ').trim();
    if (!nm) { toast('名称不能为空'); return; }
    var inp = $('dateInput');
    var v = (inp && inp.value) || '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) { toast('先选一个日期'); return; }
    var p = v.split('-');
    var now = new Date();
    var d = new Date(parseInt(p[0], 10), parseInt(p[1], 10) - 1, parseInt(p[2], 10),
      now.getHours(), now.getMinutes(), now.getSeconds(), 0);
    if (isNaN(d.getTime())) { toast('日期不对'); return; }
    // 选今天 = 到今晚结束；选以后 = 按现在的时间算，保证「7 天后」就是 7 天
    if (dateValue(d.getTime()) === dateValue(now.getTime())) d.setHours(23, 59, 59, 999);
    if (d.getTime() < editingItem.addedAt) { toast('到期日期不能早于放入日期'); return; }
    editingItem.name = nm;
    editingItem.icon = editingIcon;
    editingItem.expireAt = d.getTime();
    editingItem.days = (editingItem.expireAt - editingItem.addedAt) / 86400000;
    editingItem.updatedAt = Date.now();
    var item = editingItem;
    editingItem = null;
    save();
    render();
    closeSheet('datePanel');
    toast('已保存：' + item.name);
  }

  function renderDefaults() {
    var box = $('defaultsList');
    if (!box) return;
    box.innerHTML = '';
    FOOD_DEFAULT_GROUPS.forEach(function (g) {
      var sec = document.createElement('div');
      sec.className = 'defaults-group';
      var h = document.createElement('h4');
      h.textContent = g.name;
      sec.appendChild(h);
      g.items.forEach(function (row) {
        var line = document.createElement('div');
        line.className = 'defaults-row';
        var name = document.createElement('span');
        name.textContent = row[0][0];
        var days = document.createElement('span');
        days.textContent = fmtDefaultDays(row[1]);
        line.appendChild(name);
        line.appendChild(days);
        sec.appendChild(line);
      });
      box.appendChild(sec);
    });
  }

  function makeCard(item, lv) {
    var card = document.createElement('div');
    card.className = 'food-card';
    var swipeBg = document.createElement('button');
    swipeBg.type = 'button';
    swipeBg.className = 'swipe-bg';
    swipeBg.textContent = '移出冰箱';
    var content = document.createElement('div');
    content.className = 'content';
    var meta = new Date(item.addedAt);
    var dateStr = (meta.getMonth() + 1) + '/' + meta.getDate() + ' 放入';
    var em = iconOf(item);
    // 两个图标时缩小一点，别挤掉食物名
    var emCls = emojiLen(em) > 1 ? 'food-emoji two' : 'food-emoji';
    content.innerHTML =
      '<span class="' + emCls + '">' + em + '</span>' +
      '<span class="food-info"><span class="food-name">' + escapeHtml(item.name) + '</span>' +
      '<span class="food-meta">' + dateStr + '</span></span>' +
      '<span class="days-badge ' + lv.key + '">' + lv.label + '</span>';
    card.appendChild(swipeBg);
    card.appendChild(content);

    // 红色按钮：点了才真的移出（第二道确认）
    swipeBg.addEventListener('click', function (e) {
      e.stopPropagation();
      archiveItem(item);
    });

    // 左滑只负责露出按钮，松手不执行任何操作
    var startX = null;
    content.addEventListener('touchstart', function (e) {
      startX = e.touches[0].clientX;
    }, { passive: true });
    content.addEventListener('touchmove', function (e) {
      if (startX === null) return;
      var dx = e.touches[0].clientX - startX;
      if (dx < -25) {
        // 同时只保留一张滑开的卡片，避免列表全散开
        var open = document.querySelectorAll('.food-card.swiped');
        for (var i = 0; i < open.length; i++) if (open[i] !== card) open[i].classList.remove('swiped');
        card.classList.add('swiped');
      }
      if (dx > 15) card.classList.remove('swiped');
    }, { passive: true });
    content.addEventListener('touchend', function () { startX = null; });
    content.addEventListener('touchcancel', function () { startX = null; });

    // 点卡片本体 = 修改到期日期；滑开时先收回，避免误触
    content.addEventListener('click', function () {
      if (card.classList.contains('swiped')) { card.classList.remove('swiped'); return; }
      openDateEditor(item);
    });
    return card;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c];
    });
  }

  /* ---------- 冰箱管理 ---------- */
  function openSheet(id) { var el = $(id); if (el) el.hidden = false; }
  function closeSheet(id) { var el = $(id); if (el) el.hidden = true; }

  /* 设置面板里的统计：冰箱数 + 食物数（原来重复显示在标题下的那句搬到这里） */
  function renderSettingsInfo() {
    var hint = $('menuFridgeHint');
    if (!hint) return;
    var total = items.filter(function (i) { return !i.archived; }).length;
    hint.textContent = db.fridges.length + ' 个冰箱 · ' + total + ' 样';
  }

  function renderFridgeEdit() {
    var box = $('fridgeEditList');
    if (!box) return;
    box.innerHTML = '';
    db.fridges.forEach(function (f) {
      var row = document.createElement('div');
      row.className = 'fridge-edit-row';
      var main = document.createElement('div');
      main.className = 'fridge-edit-main';

      var inp = document.createElement('input');
      inp.type = 'text';
      inp.className = 'fridge-edit-name';
      inp.maxLength = 12;
      inp.value = f.name;
      inp.addEventListener('change', function () {
        var v = inp.value.trim();
        if (!v) { inp.value = f.name; return; }
        f.name = v;
        persist(); render();
      });
      inp.addEventListener('blur', function () {
        var v = inp.value.trim();
        if (v && v !== f.name) { f.name = v; persist(); render(); }
      });

      // 统计这个冰箱里还在的食物（已移出的不算，避免永远删不掉）
      var cnt = items.filter(function (i) { return i.fridgeId === f.id && !i.archived; }).length;
      var del = document.createElement('button');
      del.className = 'mini-danger';
      del.textContent = '删除';
      del.disabled = db.fridges.length <= 1;
      del.addEventListener('click', function () {
        if (db.fridges.length <= 1) { toast('至少要留一个冰箱'); return; }
        if (cnt > 0) { toast('「' + f.name + '」里还有 ' + cnt + ' 样，先移出再删'); return; }
        db.fridges = db.fridges.filter(function (x) { return x.id !== f.id; });
        db.shares = (db.shares || []).filter(function (s) { return s.fridgeId !== f.id; });
        // 这个冰箱里已移出的旧记录一起清掉，否则数据会挂在已经不存在的冰箱上
        var kept = (db.items || items).filter(function (x) { return x.fridgeId !== f.id; });
        db.items = items = kept;
        if (db.active === f.id) db.active = db.fridges[0].id;
        persist(); render(); renderFridgeEdit();
        toast('已删除冰箱：' + f.name);
      });

      main.appendChild(inp);
      var codeRow = document.createElement('span');
      codeRow.className = 'fridge-edit-code';
      codeRow.textContent = '共享码 ' + (f.code || '--------') + (shareOf(f.id) ? '' : ' · 未发布');
      main.appendChild(codeRow);

      var shareBtn = document.createElement('button');
      shareBtn.className = 'mini-share';
      shareBtn.textContent = shareOf(f.id) ? '复制码' : '共享';
      shareBtn.addEventListener('click', function () { publishFridge(f.id); });

      row.appendChild(main);
      if (cnt > 0) {
        var badge = document.createElement('span');
        badge.className = 'fridge-edit-cnt';
        badge.textContent = cnt;
        row.appendChild(badge);
      }
      row.appendChild(shareBtn);
      row.appendChild(del);
      box.appendChild(row);
    });
  }

  function addFridge() {
    var inp = $('newFridgeName');
    var v = (inp.value || '').trim();
    if (!v) { toast('先给新冰箱起个名字'); return; }
    if (db.fridges.some(function (f) { return f.name === v; })) { toast('已经有同名冰箱了'); return; }
    var taken = db.fridges.map(function (x) { return x.code; });
    var f = normFridge({ name: v }, taken);
    db.fridges.push(f);
    db.active = f.id;
    if (!db.shares) db.shares = [];
    db.shares.push({ fridgeId: f.id, code: f.code, lastSync: 0 });
    inp.value = '';
    persist(); renderFridgeEdit(); render();
    toast('已新建冰箱：' + v + ' · 码 ' + f.code);
  }

  /* ---------- 冰箱级共享：每冰箱一个固定码 ---------- */
  function fridgeById(id) {
    for (var i = 0; i < db.fridges.length; i++) if (db.fridges[i].id === id) return db.fridges[i];
    return null;
  }
  function shareOf(id) {
    var list = db.shares || [];
    for (var i = 0; i < list.length; i++) if (list[i].fridgeId === id) return list[i];
    return null;
  }

  function copyText(text, okMsg) {
    if (!text) { toast('还没有可复制的码'); return; }
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, ta.value.length);
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) {}
    document.body.removeChild(ta);
    if (ok) { toast(okMsg || '已复制'); return; }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast(okMsg || '已复制'); })
        .catch(function () { toast('长按码手动复制'); });
    } else {
      toast('长按码手动复制');
    }
  }

  async function publishFridge(id) {
    var f = fridgeById(id);
    if (!f) return;
    var existing = shareOf(id);
    if (existing && existing.lastSync) {
      copyText(f.code, '码 ' + f.code + ' 已复制，发给对方就行'); return;
    }
    if (!navigator.onLine) { toast('首次发布冰箱需要联网'); return; }
    if (!window.FGCloud || typeof window.FGCloud.publishFridge !== 'function') {
      toast('同步模块没加载'); return;
    }
    toast('正在发布……');
    try {
      await window.FGCloud.publishFridge(id, f.code, buildPayload(id));
      renderFridgeEdit(); renderShareList();
      copyText(f.code, '码 ' + f.code + ' 已复制，发给对方就行');
    } catch (e) {
      toast('发布失败：' + ((e && e.message) || '网络问题'));
    }
  }

  async function joinFridge() {
    var inp = $('joinFridgeCodeInput');
    var code = ((inp && inp.value) || '').replace(/\s/g, '').toUpperCase();
    if (code.length !== 8) { toast('冰箱码是 8 位，检查一下'); return; }
    if (!navigator.onLine) { toast('加入共享冰箱需要联网'); return; }
    if (!window.FGCloud || typeof window.FGCloud.joinFridge !== 'function') {
      toast('同步模块没加载'); return;
    }
    toast('正在加入……');
    try {
      var r = await window.FGCloud.joinFridge(code);
      if (!r || !r.ok) throw new Error((r && r.message) || '码不对或网络问题');
      inp.value = '';
      render(); renderFridgeEdit();
      toast('已加入「' + (r.fridgeName || '共享冰箱') + '」');
    } catch (e) {
      toast('加入失败：' + ((e && e.message) || '网络问题'));
    }
  }

  async function stopShare(id) {
    if (!window.FGCloud || typeof window.FGCloud.stopShare !== 'function') return;
    await window.FGCloud.stopShare(id);
    renderShareList(); renderFridgeEdit();
    toast('已暂停共享，原码失效');
  }

  async function syncShareNow(id) {
    var s = shareOf(id);
    if (!s || !window.FGCloud) return;
    toast('正在同步……');
    var r = await window.FGCloud.syncShare(s);
    renderShareList();
    toast(r && r.ok ? '同步完成' : ('同步失败：' + ((r && r.message) || '网络问题')));
  }

  var armStop = null;
  var armStopTimer = null;
  function renderShareList() {
    var box = $('fridgeShareList');
    if (!box) return;
    box.innerHTML = '';
    var list = db.shares || [];
    if (!list.length) {
      box.innerHTML = '<p class="share-empty">还没有共享冰箱。新建冰箱后会自动生成一个 8 位码。</p>';
      return;
    }
    list.forEach(function (s) {
      var f = fridgeById(s.fridgeId);
      if (!f) return;
      var row = document.createElement('div');
      row.className = 'share-row';
      var main = document.createElement('div');
      main.className = 'share-main';
      var st = window.FGCloud && window.FGCloud.shareStatus
        ? window.FGCloud.shareStatus(s.code) : { text: '还没同步' };
      main.innerHTML = '<b>' + escapeHtml(f.name) + '</b>' +
        '<span class="share-code">' + escapeHtml(f.code) + '</span>' +
        '<span class="share-state">' + escapeHtml(st.text || '还没同步') + '</span>';
      var syncBtn = document.createElement('button');
      syncBtn.className = 'mini-share';
      syncBtn.textContent = '同步';
      syncBtn.onclick = function () { syncShareNow(s.fridgeId); };
      var stopBtn = document.createElement('button');
      stopBtn.className = 'mini-danger';
      stopBtn.textContent = armStop === s.fridgeId ? '确认暂停' : '暂停';
      stopBtn.onclick = function () {
        if (armStop !== s.fridgeId) {
          armStop = s.fridgeId;
          clearTimeout(armStopTimer);
          armStopTimer = setTimeout(function () { armStop = null; renderShareList(); }, 4000);
          renderShareList();
          return;
        }
        armStop = null;
        clearTimeout(armStopTimer);
        stopShare(s.fridgeId);
      };
      var copyBtn = document.createElement('button');
      copyBtn.className = 'mini-share';
      copyBtn.textContent = '复制码';
      copyBtn.onclick = function () { copyText(f.code, '码 ' + f.code + ' 已复制'); };
      row.appendChild(main);
      row.appendChild(copyBtn);
      row.appendChild(syncBtn);
      row.appendChild(stopBtn);
      box.appendChild(row);
    });
  }

  /* ---------- 冰箱级同步数据包 ---------- */
  /* 只打包一台冰箱；没有传 id 时用当前正在看的冰箱 */
  function buildPayload(fridgeId) {
    var id = fridgeId || db.active;
    var fridges = db.fridges.filter(function (f) { return f.id === id; });
    var ids = fridges.map(function (f) { return f.id; });
    return {
      v: 2,
      t: Date.now(),
      f: fridges.map(function (f) { return [f.id, f.name, f.code]; }),
      i: items.filter(function (i) { return ids.indexOf(i.fridgeId) >= 0; }).map(function (i) {
        return [i.id, i.fridgeId, i.name, i.days, i.addedAt,
                i.archived ? 1 : 0, i.archivedAt || 0, i.updatedAt || i.addedAt,
                i.icon || ''];
      }),
      x: (db.deleted instanceof Array ? db.deleted : []).filter(function (d) {
        return ids.indexOf(d.fridgeId) >= 0;
      }).map(function (d) {
        return [d.id, d.at || 0, d.fridgeId || ''];
      })
    };
  }

  /* 把一台远端冰箱的清单合并进来，返回实际变更条数 */
  function applyPayload(data) {
    if (!data || !data.f || !data.i) return 0;
    var changes = 0, map = {};

    // 先处理对方的永久删除（x = [[id, at], ...]），本地有也一起删掉
    if (data.x instanceof Array) {
      data.x.forEach(function (row) {
        var did = String(row[0]);
        markDeleted(did, row[2] || data.fridge || null);
        for (var k = items.length - 1; k >= 0; k--) {
          if (items[k].id === did) { items.splice(k, 1); changes++; }
        }
      });
    }

    data.f.forEach(function (row) {
      var id = String(row[0]);
      var name = String(row[1] || '共享冰箱');
      var remoteCode = String(row[2] || '').toUpperCase();
      var hit = null;
      for (var k = 0; k < db.fridges.length; k++) if (db.fridges[k].id === id) hit = db.fridges[k];
      if (!hit) {
        var taken = db.fridges.map(function (f) { return f.code; }).filter(Boolean);
        var code = remoteCode.length === 8 && taken.indexOf(remoteCode) < 0
          ? remoteCode : fridgeCode(taken);
        hit = { id: id, name: name, createdAt: Date.now(), code: code };
        db.fridges.push(hit);
        changes++;
      } else if (remoteCode.length === 8 && remoteCode !== hit.code
                 && !db.fridges.some(function (f) { return f !== hit && f.code === remoteCode; })) {
        // 对方冰箱的固定码就是共享码，加入后以对方为准
        hit.code = remoteCode;
        changes++;
      }
      map[id] = hit.id;
    });

    data.i.forEach(function (row) {
      var id = String(row[0]);
      if (tombOf(id)) return;              // 已被永久删除，不许回来
      var addedAt = Number(row[4]) || Date.now();
      var daysNum = Number(row[3]);
      var days = isFinite(daysNum) && daysNum >= 0 ? daysNum : 7;
      var obj = {
        id: id,
        fridgeId: map[String(row[1])] || db.active,
        name: String(row[2] || '未命名'),
        days: days,
        addedAt: addedAt,
        expireAt: addedAt + days * 86400000,
        createdText: '',
        icon: String(row[8] || ''),      // 旧数据包没有第 9 项，按自动图标处理
        archived: !!row[5],
        archivedAt: Number(row[6]) || null,
        updatedAt: Number(row[7]) || addedAt
      };
      var ex = null;
      for (var k = 0; k < items.length; k++) if (items[k].id === id) ex = items[k];
      if (!ex) {
        items.push(obj);
        changes++;
      } else if (obj.updatedAt > (ex.updatedAt || 0)) {
        ex.name = obj.name; ex.days = obj.days; ex.addedAt = obj.addedAt;
        ex.expireAt = obj.expireAt; ex.archived = obj.archived;
        ex.archivedAt = obj.archivedAt; ex.updatedAt = obj.updatedAt;
        ex.fridgeId = obj.fridgeId; ex.icon = obj.icon;
        changes++;
      }
    });

    return changes;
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
    var local = {};
    try { local = JSON.parse(localStorage.getItem(ASR_KEY) || '{}') || {}; } catch (e) { local = {}; }

    // 1) 手填过且与内置不同 → 以手填为准（换密钥时不必改代码）
    var builtin = (window.FG_ASR_KEY && window.FG_ASR_KEY.ak && window.FG_ASR_KEY.sk)
      ? window.FG_ASR_KEY : null;
    if (local.ak && local.sk && (!builtin || local.ak !== builtin.ak)) return local;

    // 2) 走内置密钥（随 APK 打包，用户无需填写）
    if (builtin) return { ak: builtin.ak, sk: builtin.sk, builtin: true };

    // 3) 都没有 → 让用户填
    return local;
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
    // 内置密钥不在界面上显示明文，输入框留空即为「使用内置」
    $('asrAk').value = cfg.builtin ? '' : (cfg.ak || '');
    $('asrSk').value = cfg.builtin ? '' : (cfg.sk || '');
    var d = $('asrDesc');
    if (d) {
      d.innerHTML = cfg.builtin
        ? '本机已内置语音密钥，点「点击录入」直接就能说话，这里不用填。<br>只有想换成你自己的百度账号时，才需要填下面两项。'
        : '还没有可用密钥，请填下面两项。<br>密钥在「百度智能云 → 语音技术」创建应用后获得。';
    }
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

  /* 手机网络抖动时（最常见是「Unable to resolve host vop.baidu.com」这种域名
   * 临时解析失败）自动再试两次，并把英文报错换成看得懂的中文提示。 */
  function isNetErr(m) {
    return /Unable to resolve host|UnknownHost|no address associated|Failed to fetch|NetworkError|net::ERR|timeout|timed out|ETIMEDOUT|ENETUNREACH|ECONNRESET|Connection reset/i.test(m);
  }

  function netErrText(err) {
    var m = String((err && err.message) || err || '');
    if (/Unable to resolve host|UnknownHost|no address associated/i.test(m)) {
      return '网络没连上（域名解析失败），请检查手机网络，切换一下 WiFi / 移动数据再试';
    }
    if (/timeout|timed out|ETIMEDOUT/i.test(m)) return '网络超时，请稍后再试';
    return '网络连接失败，请检查网络后再试';
  }

  async function httpRetry(fn) {
    var last = null;
    for (var i = 0; i < 3; i++) {
      try { return await fn(); }
      catch (e) {
        last = e;
        if (!isNetErr(String((e && e.message) || e))) throw e;
        if (i < 2) await new Promise(function (r) { setTimeout(r, 700 * (i + 1)); });
      }
    }
    throw new Error(netErrText(last));
  }

  async function httpGetJson(url) {
    return httpRetry(async function () {
      var H = nativeHttp();
      if (H) {
        var r = await H.get({ url: url });
        return r.data || {};
      }
      var res = await fetch(url, { method: 'GET' });
      return res.json();
    });
  }

  async function httpPostJson(url, body) {
    return httpRetry(async function () {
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
    });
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
  var hintBtn = $('hintBtn');
  var hintPanel = $('hintPanel');
  function closeHint() { if (hintPanel) hintPanel.hidden = true; }
  if (hintBtn) hintBtn.addEventListener('click', function (e) {
    e.stopPropagation();
    if (!hintPanel) return;
    hintPanel.hidden = !hintPanel.hidden;
  });
  var hintClose = $('hintClose');
  if (hintClose) hintClose.addEventListener('click', function (e) {
    e.stopPropagation(); closeHint();
  });
  if (hintPanel) hintPanel.addEventListener('click', function (e) { e.stopPropagation(); });
  document.addEventListener('click', closeHint);
  Array.prototype.forEach.call(document.querySelectorAll('#hintPanel .hint-row'), function (row) {
    row.addEventListener('click', function () {
      $('manualInput').value = row.getAttribute('data-example') || '';
      closeHint();
      $('manualInput').focus();
    });
  });
  $('manualBtn').addEventListener('click', function () {
    var v = $('manualInput').value.trim();
    if (v) { addItem(v); $('manualInput').value = ''; }
  });
  $('manualInput').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') $('manualBtn').click();
  });

  /* ---------- 设置（标题右侧三点） ---------- */
  var settingsBtn = $('settingsBtn');
  if (settingsBtn) settingsBtn.addEventListener('click', function () {
    renderSettingsInfo();
    openSheet('settingsPanel');
  });
  var settingsMask = document.querySelector('#settingsPanel .sheet-mask');
  if (settingsMask) settingsMask.addEventListener('click', function () { closeSheet('settingsPanel'); });

  var menuVoice = $('menuVoice');
  if (menuVoice) menuVoice.addEventListener('click', function () {
    closeSheet('settingsPanel');
    openAsrPanel();
  });
  var menuNotify = $('menuNotify');
  if (menuNotify) menuNotify.addEventListener('click', function () {
    closeSheet('settingsPanel');
    var p = nativePlugin('ExpiryNotify');
    if (!p || typeof p.test !== 'function') { toast('提醒组件还没就绪，重启 APP 再试'); return; }
    p.test().then(function () { toast('测试通知已发出'); })
      .catch(function () { toast('通知没发出去，检查系统通知权限'); });
  });
  var menuShare = $('menuShare');
  if (menuShare) menuShare.addEventListener('click', function () {
    closeSheet('settingsPanel');
    openSheet('sharePanel');
    renderShareList();
    if (window.FGCloud && window.FGCloud.updateUI) window.FGCloud.updateUI();
  });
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

  /* ---------- 冰箱与共享面板事件 ---------- */
  var menuFridge = $('menuFridge');
  if (menuFridge) menuFridge.addEventListener('click', function () {
    closeSheet('settingsPanel');
    renderFridgeEdit();
    openSheet('fridgePanel');
  });
  var fridgeClose = $('fridgeClose');
  if (fridgeClose) fridgeClose.addEventListener('click', function () { closeSheet('fridgePanel'); });

  var menuDefaults = $('menuDefaults');
  if (menuDefaults) menuDefaults.addEventListener('click', function () {
    closeSheet('settingsPanel');
    renderDefaults();
    openSheet('defaultsPanel');
  });
  var defaultsClose = $('defaultsClose');
  if (defaultsClose) defaultsClose.addEventListener('click', function () { closeSheet('defaultsPanel'); });
  var defaultsMask = document.querySelector('#defaultsPanel .sheet-mask');
  if (defaultsMask) defaultsMask.addEventListener('click', function () { closeSheet('defaultsPanel'); });

  var addFridgeBtn = $('addFridgeBtn');
  if (addFridgeBtn) addFridgeBtn.addEventListener('click', addFridge);
  var newFridgeName = $('newFridgeName');
  if (newFridgeName) newFridgeName.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') addFridge();
  });

  var openShareBtn = $('openShareBtn');
  if (openShareBtn) openShareBtn.addEventListener('click', function () {
    closeSheet('fridgePanel');
    openSheet('sharePanel');
    renderShareList();
    if (window.FGCloud && window.FGCloud.updateUI) window.FGCloud.updateUI();
  });

  var shareClose = $('shareClose');
  if (shareClose) shareClose.addEventListener('click', function () { closeSheet('sharePanel'); });
  var joinFridgeBtn = $('joinFridgeBtn');
  if (joinFridgeBtn) joinFridgeBtn.addEventListener('click', joinFridge);
  var joinFridgeCodeInput = $('joinFridgeCodeInput');
  if (joinFridgeCodeInput) joinFridgeCodeInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') joinFridge();
  });
  var fridgeMask = document.querySelector('#fridgePanel .sheet-mask');
  if (fridgeMask) fridgeMask.addEventListener('click', function () { closeSheet('fridgePanel'); });
  var shareMask = document.querySelector('#sharePanel .sheet-mask');
  if (shareMask) shareMask.addEventListener('click', function () { closeSheet('sharePanel'); });

  var dateCancel = $('dateCancel');
  if (dateCancel) dateCancel.addEventListener('click', function () {
    editingItem = null;
    closeSheet('datePanel');
  });
  var dateSave = $('dateSave');
  if (dateSave) dateSave.addEventListener('click', saveDateEditor);
  var dateMask = document.querySelector('#datePanel .sheet-mask');
  if (dateMask) dateMask.addEventListener('click', function () {
    editingItem = null;
    closeSheet('datePanel');
  });
  var dateChips = document.querySelectorAll('.date-chip');
  for (var dc = 0; dc < dateChips.length; dc++) {
    dateChips[dc].addEventListener('click', function () {
      setDateDays(parseInt(this.getAttribute('data-days'), 10) || 0);
    });
  }
  // 改名称时，如果图标还是「自动」，提示里实时跟着变
  var itemNameInput = $('itemNameInput');
  if (itemNameInput) itemNameInput.addEventListener('input', updateIconHint);

  $('archiveToggle').addEventListener('click', function () {
    var al = $('archiveList');
    al.hidden = !al.hidden;
    if (al.hidden) { resetArms(); $('archiveClear').classList.remove('armed'); }
  });

  var archiveClearBtn = $('archiveClear');
  if (archiveClearBtn) archiveClearBtn.addEventListener('click', function () {
    if (!armClear) {
      armDel = null; armClear = Date.now();
      armTimeout();
      paintArms();
      return;
    }
    clearArchived();
  });

  var toastTimer;
  function toast(msg) {
    var t = $('toast');
    t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, 2200);
  }

  /* ---------- 对外接口（云同步模块用） ---------- */
  window.FG = {
    get db() { return db; },
    persist: persist,
    render: render,
    renderFridgeEdit: renderFridgeEdit,
    renderShareList: renderShareList,
    toast: toast,
    buildPayload: buildPayload,
    applyPayload: applyPayload,
    parseInput: parseInput   // 方便自测四种录入说法
  };

  render();
  restoreFromNative();
  if (window.FGCloud) {
    if (window.FGCloud.updateUI) window.FGCloud.updateUI();
    if (window.FGCloud.syncAll && navigator.onLine) window.FGCloud.syncAll();
  }
})();
