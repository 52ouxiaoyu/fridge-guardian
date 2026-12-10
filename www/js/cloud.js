/* 冰箱鲜管家 — 家庭组云端同步
 * 无账号方案：8 位家庭组码就是访问凭证。
 * 表 fg_groups 本身锁死（RLS 无任何策略），客户端只能通过 fg_get / fg_put 两个
 * 受控函数按组码读写自己那一组，读不到别人家。
 */
(function () {
  'use strict';

  var ENDPOINT = 'https://fridge-guardian-apk.app.workbuddy.host';
  var PUBLISHABLE_KEY = 'wbpk_sy0eGuaKxSp44XqvIoPbOb_bw7VUezypwtx1muBR2MDovy7YLQ890DI';

  var ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 去掉易看错的 I O 0 1
  var cloud = null;
  var syncing = false;
  var timer = null;
  var state = { lastAt: 0, error: '', };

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

  function groupCode() {
    var fg = FG();
    if (!fg || !fg.db || !fg.db.cloud) return '';
    return (fg.db.cloud.code || '').toUpperCase();
  }

  function randomCode() {
    var out = '';
    for (var i = 0; i < 8; i++) {
      out += ALPHABET.charAt(Math.floor(Math.random() * ALPHABET.length));
    }
    return out;
  }
  function newCode() { return randomCode(); }

  /* 8 位临时分享码：把整份清单存到一个随机码下面，对方凭码取整份。
     8 位装不下整份清单，只能让码当"钥匙"；为了不和家庭组码撞车，先探测再写。 */
  async function createShare(payload) {
    if (!client()) throw new Error('同步模块没准备好');
    if (!navigator.onLine) throw new Error('生成 8 位码需要联网');
    for (var attempt = 0; attempt < 5; attempt++) {
      var code = randomCode();
      var taken = null;
      try { taken = await pull(code); } catch (e) { taken = null; }
      if (taken && taken.v === 2 && taken.f && taken.i) continue;
      var data = null;
      try { data = JSON.parse(JSON.stringify(payload)); } catch (e) { data = payload; }
      data.s = 1; // 标记这是临时分享码，不是家庭组
      await push(code, data);
      return code;
    }
    throw new Error('暂时生成不了，再试一次');
  }

  async function getShare(code) {
    var data = await pull(code.toUpperCase());
    if (!data || !data.f || !data.i) throw new Error('码不对，或这份分享已经失效');
    return data;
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

  async function syncNow() {
    var code = groupCode();
    var fg = FG();
    if (!code || !fg) return { ok: false, message: '还没加入家庭组' };
    if (syncing) return { ok: false, message: '正在同步' };
    syncing = true;
    updateUI();
    try {
      var remote = await pull(code);
      var merged = 0;
      if (remote && remote.v === 2 && remote.f && remote.i) {
        merged = fg.applyPayload(remote) || 0;
      }
      await push(code, fg.buildPayload());
      state.lastAt = Date.now();
      state.error = '';
      if (fg.db.cloud) fg.db.cloud.lastSync = state.lastAt;
      fg.persist(null, true);   // silent：不触发再次推送
      if (merged && fg.render) fg.render();
      updateUI();
      return { ok: true, merged: merged };
    } catch (e) {
      state.error = String((e && e.message) || e || '网络问题');
      updateUI();
      return { ok: false, message: state.error };
    } finally {
      syncing = false;
      updateUI();
    }
  }

  /* 本地有改动后延时同步，避免连续操作打太多次请求 */
  function schedulePush() {
    if (!groupCode()) return;
    clearTimeout(timer);
    timer = setTimeout(function () {
      if (navigator.onLine) syncNow();
    }, 2500);
  }

  function join(code) {
    var fg = FG();
    if (!fg) return Promise.reject(new Error('APP 还没准备好'));
    fg.db.cloud = { code: code.toUpperCase(), lastSync: 0 };
    fg.persist(null, true);
    return syncNow().then(function (r) {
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
    state.lastAt = 0;
    state.error = '';
    updateUI();
  }

  function updateUI() {
    var code = groupCode();
    var joined = document.getElementById('cloudJoined');
    var joinBox = document.getElementById('cloudJoin');
    if (!joined || !joinBox) return;
    joined.hidden = !code;
    joinBox.hidden = !!code;

    var codeEl = document.getElementById('cloudCodeText');
    if (codeEl) codeEl.textContent = code || '--------';

    var st = document.getElementById('syncState');
    if (!st) return;
    if (syncing) { st.textContent = '正在同步……'; return; }
    if (state.error) { st.textContent = '同步失败：' + state.error; return; }
    if (state.lastAt) {
      var d = new Date(state.lastAt);
      var hh = ('0' + d.getHours()).slice(-2);
      var mm = ('0' + d.getMinutes()).slice(-2);
      st.textContent = '上次同步 ' + hh + ':' + mm;
      return;
    }
    st.textContent = '还没同步';
  }

  window.FGCloud = {
    syncNow: syncNow,
    schedulePush: schedulePush,
    createShare: createShare,
    getShare: getShare,
    join: join,
    create: create,
    leave: leave,
    updateUI: updateUI,
    groupCode: groupCode
  };
})();
