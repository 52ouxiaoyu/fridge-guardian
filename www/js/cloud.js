/* 冰箱鲜管家 — 冰箱级云端共享
 * 每台冰箱出生就带一个固定 8 位码，码即凭证。
 * 表 fg_groups 锁死，客户端只能通过 fg_get / fg_put 按码读写，读不到别人的冰箱。
 * 旧版「家庭组码」和「整份清单码」继续保留兼容。
 */
(function () {
  'use strict';

  var ENDPOINT = 'https://fridge-guardian-apk.app.workbuddy.host';
  var PUBLISHABLE_KEY = 'wbpk_sy0eGuaKxSp44XqvIoPbOb_bw7VUezypwtx1muBR2MDovy7YLQ890DI';

  var ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 去掉易看错的 I O 0 1
  var cloud = null;
  var legacySyncing = false;
  var shareBusy = {};
  var shareState = {};
  var timer = null;
  var legacyState = { lastAt: 0, error: '' };

  function client() {
    if (cloud) return cloud;
    if (!window.WorkBuddyCloud || !window.WorkBuddyCloud.createWorkBuddyCloud) return null;
    cloud = window.WorkBuddyCloud.createWorkBuddyCloud({
      endpoint: ENDPOINT,
      publishableKey: PUBLISHABLE_KEY
    });
    return cloud;
  }

  function FG() { return window.FG || null; }

  function randomCode() {
    var out = '';
    for (var i = 0; i < 8; i++) {
      out += ALPHABET.charAt(Math.floor(Math.random() * ALPHABET.length));
    }
    return out;
  }
  function newCode() { return randomCode(); }

  function groupCode() {
    var fg = FG();
    if (!fg || !fg.db || !fg.db.cloud) return '';
    return (fg.db.cloud.code || '').toUpperCase();
  }
  function shares() {
    var fg = FG();
    return (fg && fg.db && fg.db.shares instanceof Array) ? fg.db.shares : [];
  }
  function shareOf(code) {
    var list = shares();
    for (var i = 0; i < list.length; i++) if (list[i].code === code) return list[i];
    return null;
  }
  function clone(o) {
    try { return JSON.parse(JSON.stringify(o)); } catch (e) { return o; }
  }

  async function pull(code) {
    var c = client();
    if (!c) throw new Error('同步模块没准备好');
    var res = await c.database.rpc('fg_get', { p_code: code });
    if (res.error) throw new Error(res.error.message || '读取失败');
    return res.data || {};
  }
  async function push(code, payload) {
    var c = client();
    if (!c) throw new Error('同步模块没准备好');
    var res = await c.database.rpc('fg_put', { p_code: code, p_payload: payload });
    if (res.error) throw new Error(res.error.message || '上传失败');
    return res.data;
  }

  /* ---------- 冰箱级共享 ---------- */

  /** 把一台冰箱发布到它自带的固定码下面；重复调用只是重发一次 */
  async function publishFridge(fridgeId, code, payload) {
    if (!client()) throw new Error('同步模块没准备好');
    if (!navigator.onLine) throw new Error('发布冰箱需要联网');
    code = String(code || '').toUpperCase();
    if (code.length !== 8) throw new Error('冰箱码不是 8 位');
    var data = clone(payload);
    data.v = 2;
    data.sf = 1;
    data.fridge = fridgeId;
    data.t = Date.now();
    await push(code, data);

    var fg = FG();
    if (fg && fg.db) {
      if (!(fg.db.shares instanceof Array)) fg.db.shares = [];
      var s = null;
      for (var i = 0; i < fg.db.shares.length; i++) {
        if (fg.db.shares[i].fridgeId === fridgeId || fg.db.shares[i].code === code) s = fg.db.shares[i];
      }
      if (!s) { s = { fridgeId: fridgeId, code: code, lastSync: 0 }; fg.db.shares.push(s); }
      s.fridgeId = fridgeId; s.code = code; s.lastSync = Date.now();
      fg.persist(null, true);
    }
    updateUI();
    return code;
  }

  /** 用别人给的冰箱码加入；只合并这一台冰箱，之后进入本机共享列表 */
  async function joinFridge(rawCode) {
    var code = String(rawCode || '').replace(/\s/g, '').toUpperCase();
    if (code.length !== 8) throw new Error('冰箱码是 8 位');
    if (!client()) throw new Error('同步模块没准备好');
    var data = await pull(code);
    if (data.revoked) throw new Error('这个码已经暂停共享');
    if (!data || !data.f || !data.i) throw new Error('码不对，或还没有发布过');

    var fg = FG();
    if (!fg) throw new Error('APP 还没准备好');
    var merged = fg.applyPayload(data) || 0;
    var fridgeId = data.sf === 1 ? String(data.fridge || data.f[0][0]) : '';
    var fridgeName = data.f[0] ? String(data.f[0][1]) : '共享冰箱';

    if (fridgeId) {
      if (!(fg.db.shares instanceof Array)) fg.db.shares = [];
      var s = null;
      for (var i = 0; i < fg.db.shares.length; i++) {
        if (fg.db.shares[i].fridgeId === fridgeId) s = fg.db.shares[i];
      }
      if (!s) { s = { fridgeId: fridgeId, code: code, lastSync: 0 }; fg.db.shares.push(s); }
      s.code = code;
      var f = fg.db.fridges.filter(function (x) { return x.id === fridgeId; })[0];
      if (f) f.code = code;
    }
    fg.persist(null, true);
    if (fg.render) fg.render();
    if (fg.renderFridgeEdit) fg.renderFridgeEdit();
    updateUI();

    if (fridgeId) {
      try { await syncShare(shareOf(code) || { fridgeId: fridgeId, code: code }); } catch (e) {}
    }
    return { ok: true, fridgeId: fridgeId, fridgeName: fridgeName, merged: merged,
             mode: fridgeId ? 'share' : 'snapshot' };
  }

  /** 单台冰箱同步：拉对方改动 → 合并 → 推本机这一台的清单 */
  async function syncShare(s) {
    if (!s || !s.code) return { ok: false, message: '没有这个共享' };
    if (shareBusy[s.code]) return { ok: false, message: '正在同步' };
    shareBusy[s.code] = true;
    updateUI();
    try {
      var remote = await pull(s.code);
      if (remote.revoked) {
        var fg0 = FG();
        if (fg0 && fg0.db) {
          fg0.db.shares = shares().filter(function (x) { return x.code !== s.code; });
          fg0.persist(null, true);
          if (fg0.render) fg0.render();
          if (fg0.renderFridgeEdit) fg0.renderFridgeEdit();
        }
        delete shareState[s.code];
        return { ok: true, revoked: true, message: '对方已暂停共享' };
      }
      var merged = 0;
      if (remote.v === 2 && remote.f && remote.i) {
        merged = FG().applyPayload(remote) || 0;
      }
      var fg = FG();
      var f = fg.db.fridges.filter(function (x) { return x.id === s.fridgeId; })[0];
      if (!f) {
        fg.db.shares = shares().filter(function (x) { return x.code !== s.code; });
        fg.persist(null, true);
        return { ok: true, message: '冰箱已不存在，已取消共享' };
      }
      var data = clone(fg.buildPayload(s.fridgeId));
      data.sf = 1;
      data.fridge = s.fridgeId;
      data.t = Date.now();
      await push(s.code, data);
      s.lastSync = Date.now();
      shareState[s.code] = { lastAt: s.lastSync, error: '' };
      fg.persist(null, true);
      if (merged && fg.render) fg.render();
      updateUI();
      return { ok: true, merged: merged };
    } catch (e) {
      var msg = String((e && e.message) || e || '网络问题');
      shareState[s.code] = { error: msg };
      updateUI();
      return { ok: false, message: msg };
    } finally {
      shareBusy[s.code] = false;
      updateUI();
    }
  }

  /** 暂停共享：把远端写成已撤销，本地移除这条共享 */
  async function stopShare(fridgeId) {
    var s = null;
    shares().forEach(function (x) { if (x.fridgeId === fridgeId) s = x; });
    if (!s) return { ok: true };
    try {
      await push(s.code, { v: 2, sf: 1, revoked: 1, f: [], i: [], x: [], t: Date.now() });
    } catch (e) {}
    var fg = FG();
    if (fg && fg.db) {
      fg.db.shares = shares().filter(function (x) { return x.code !== s.code; });
      fg.persist(null, true);
      if (fg.render) fg.render();
      if (fg.renderFridgeEdit) fg.renderFridgeEdit();
    }
    delete shareState[s.code];
    updateUI();
    return { ok: true };
  }

  function shareStatus(code) {
    if (shareBusy[code]) return { syncing: true, text: '正在同步……' };
    var st = shareState[code] || {};
    if (st.error) return { error: st.error, text: '同步失败：' + st.error };
    var s = shareOf(code);
    var at = st.lastAt || (s && s.lastSync) || 0;
    if (at) {
      var d = new Date(at);
      return { lastAt: at, text: '上次同步 ' + ('0' + d.getHours()).slice(-2) + ':' +
        ('0' + d.getMinutes()).slice(-2) };
    }
    return { text: '还没同步' };
  }

  async function syncAll() {
    var results = [];
    var list = shares().slice();
    for (var i = 0; i < list.length; i++) {
      if (!navigator.onLine) break;
      results.push(await syncShare(list[i]));
    }
    if (navigator.onLine && groupCode()) results.push(await syncLegacy());
    return results;
  }

  /* 本地有改动后延时同步，避免连续操作打太多次请求 */
  function schedulePush() {
    if (!shares().length && !groupCode()) return;
    clearTimeout(timer);
    timer = setTimeout(function () {
      if (navigator.onLine) syncAll();
    }, 2500);
  }

  /* ---------- 旧版：整份清单临时码 ---------- */
  async function createShare(payload) {
    if (!client()) throw new Error('同步模块没准备好');
    if (!navigator.onLine) throw new Error('生成 8 位码需要联网');
    for (var attempt = 0; attempt < 5; attempt++) {
      var code = randomCode();
      var taken = null;
      try { taken = await pull(code); } catch (e) { taken = null; }
      if (taken && taken.v === 2 && taken.f && taken.i) continue;
      var data = clone(payload);
      data.s = 1;
      await push(code, data);
      return code;
    }
    throw new Error('暂时生成不了，再试一次');
  }
  async function getShare(code) {
    var data = await pull(String(code || '').toUpperCase());
    if (data.revoked) throw new Error('这份分享已经暂停');
    if (!data || !data.f || !data.i) throw new Error('码不对，或这份分享已经失效');
    return data;
  }

  /* ---------- 旧版：家庭组码（只读兼容） ---------- */
  async function syncLegacy() {
    var code = groupCode();
    var fg = FG();
    if (!code || !fg) return { ok: false, message: '还没加入旧家庭组' };
    if (legacySyncing) return { ok: false, message: '正在同步' };
    legacySyncing = true;
    updateUI();
    try {
      var remote = await pull(code);
      var merged = 0;
      if (remote && remote.v === 2 && remote.f && remote.i) {
        merged = fg.applyPayload(remote) || 0;
      }
      await push(code, fg.buildPayload());
      legacyState.lastAt = Date.now();
      legacyState.error = '';
      if (fg.db.cloud) fg.db.cloud.lastSync = legacyState.lastAt;
      fg.persist(null, true);
      if (merged && fg.render) fg.render();
      updateUI();
      return { ok: true, merged: merged };
    } catch (e) {
      legacyState.error = String((e && e.message) || e || '网络问题');
      updateUI();
      return { ok: false, message: legacyState.error };
    } finally {
      legacySyncing = false;
      updateUI();
    }
  }
  var syncNow = syncLegacy;

  function join(code) {
    var fg = FG();
    if (!fg) return Promise.reject(new Error('APP 还没准备好'));
    fg.db.cloud = { code: code.toUpperCase(), lastSync: 0 };
    fg.persist(null, true);
    return syncLegacy().then(function (r) {
      if (!r.ok) {
        fg.db.cloud = null;
        fg.persist(null, true);
        updateUI();
      }
      return r;
    });
  }
  function create() { return join(newCode()); }
  function leave() {
    var fg = FG();
    if (!fg) return;
    fg.db.cloud = null;
    fg.persist(null, true);
    legacyState.lastAt = 0;
    legacyState.error = '';
    updateUI();
  }

  function updateUI() {
    var code = groupCode();
    var joined = document.getElementById('cloudJoined');
    var joinBox = document.getElementById('cloudJoin');
    if (joined && joinBox) {
      joined.hidden = !code;
      joinBox.hidden = !!code;
      var codeEl = document.getElementById('cloudCodeText');
      if (codeEl) codeEl.textContent = code || '--------';
      var st = document.getElementById('syncState');
      if (st) {
        if (legacySyncing) st.textContent = '正在同步……';
        else if (legacyState.error) st.textContent = '同步失败：' + legacyState.error;
        else if (legacyState.lastAt) {
          var d = new Date(legacyState.lastAt);
          st.textContent = '上次同步 ' + ('0' + d.getHours()).slice(-2) + ':' +
            ('0' + d.getMinutes()).slice(-2);
        } else st.textContent = '还没同步';
      }
    }
    var fg = FG();
    if (fg && fg.renderShareList) fg.renderShareList();
  }

  window.FGCloud = {
    newCode: newCode,
    publishFridge: publishFridge,
    joinFridge: joinFridge,
    syncShare: syncShare,
    syncAll: syncAll,
    stopShare: stopShare,
    shareStatus: shareStatus,
    shares: shares,
    createShare: createShare,
    getShare: getShare,
    syncNow: syncNow,
    schedulePush: schedulePush,
    join: join,
    create: create,
    leave: leave,
    updateUI: updateUI,
    groupCode: groupCode
  };
})();
