/* 迷雾山庄 —— 手机端 */
(function () {
  'use strict';
  var D = window.GAME_DATA;
  var W = D.W, H = D.H;
  var TYPE_LABEL = { suspect: '嫌疑人', weapon: '凶器', room: '房间' };

  function $(s, r) { return (r || document).querySelector(s); }
  function $all(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pct(n) { return (n * 100 / W) + '%'; }

  /* ---------- 颜色工具（不用 color-mix，兼容老 iOS） ---------- */
  function rgb(hex) {
    var h = hex.replace('#', '');
    return [parseInt(h.substr(0, 2), 16), parseInt(h.substr(2, 2), 16), parseInt(h.substr(4, 2), 16)];
  }
  function mix(a, b, t) {
    var x = rgb(a), y = rgb(b);
    return 'rgb(' + [0, 1, 2].map(function (i) { return Math.round(x[i] * t + y[i] * (1 - t)); }).join(',') + ')';
  }

  /* ---------- 本地存储 ---------- */
  var mem = {};
  function sget(k) { try { var v = localStorage.getItem(k); return v === null ? mem[k] : v; } catch (e) { return mem[k]; } }
  function sset(k, v) { mem[k] = v; try { localStorage.setItem(k, v); } catch (e) { /* 隐私模式 */ } }
  function sdel(k) { delete mem[k]; try { localStorage.removeItem(k); } catch (e) { /* ignore */ } }

  // ?p=2 让同一台电脑开多个标签页模拟多个玩家
  var slot = new URLSearchParams(location.search).get('p') || '';
  function skey(k) { return k + (slot ? '.' + slot : ''); }
  var CID_KEY = skey('mist.cid');
  var HOSTING_KEY = skey('mist.hosting');     // 我正在当房主的房间码（刷新后自动恢复）
  var LAST_ROOM_KEY = skey('mist.lastRoom');  // 我上次加入的房间码（刷新后自动重连）
  var cid = sget(CID_KEY);
  if (!cid || !/^[a-zA-Z0-9_-]{8,64}$/.test(cid)) {
    var arr = new Uint8Array(12);
    (window.crypto || window.msCrypto).getRandomValues(arr);
    cid = Array.prototype.map.call(arr, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
    sset(CID_KEY, cid);
  }

  /* ---------- 全局状态 ---------- */
  var V = null;           // 服务器推来的视图
  var ui = {
    screen: null, tab: 'hand', sel: null, zoom: false, spectate: false,
    animSeq: null, animating: {}, seenLogId: null, lastTurnKey: null,
    modal: null, sugg: {}, acc: {}, boardBuilt: false, diceKey: null, busy: false,
    overShownFor: null, wasMember: false,
    mode: null, connecting: null, pendingJoinName: null
  };

  /* ---------- 连接（具体实现见 net.js） ---------- */
  var net = null;
  var netSeq = 0;
  var connOk = true, connTimer = null;
  function setConn(ok, msg) {
    connOk = ok;
    clearTimeout(connTimer);
    var banner = $('#conn-banner');
    if (ok) { banner.classList.add('hidden'); return; }
    var text = '⚠️ ' + (msg || '连接断开，正在重连…');
    if (!banner.classList.contains('hidden')) banner.textContent = text;
    else connTimer = setTimeout(function () { if (!connOk) { banner.textContent = text; banner.classList.remove('hidden'); } }, 2500);
  }
  // 每次新建连接都换一个序号，旧连接迟到的消息会被忽略
  function callbacks(extra) {
    var my = ++netSeq;
    function live() { return my === netSeq; }
    var base = {
      cid: cid,
      onState: function (v) { if (live()) onState(v); },
      onConn: function (ok, msg) { if (live()) setConn(ok, msg); }
    };
    Object.keys(extra || {}).forEach(function (k) {
      base[k] = typeof extra[k] === 'function' ? function () { if (live()) return extra[k].apply(null, arguments); } : extra[k];
    });
    return base;
  }

  function act(type, data) {
    if (!net) return Promise.resolve({ ok: false });
    return net.send(Object.assign({ type: type }, data || {})).then(function (res) {
      res = res || { ok: false, error: '操作失败' };
      if (!res.ok && res.error) toast(res.error, 'err');
      return res;
    });
  }

  /* ---------- 模式：局域网 / 房间码 ---------- */
  function startLan() {
    ui.mode = 'lan';
    net = MistNet.createLan(callbacks());
  }

  function startRoomMode(prefill) {
    ui.mode = 'room';
    if (prefill) $('#join-code').value = prefill;
    var hosting = sget(HOSTING_KEY);
    var last = sget(LAST_ROOM_KEY);
    if (hosting) hostRoom(hosting);
    else if (last && (!prefill || prefill === last)) joinRoom(last, true);
    else showLanding();
  }

  function showLanding() {
    netSeq++;
    V = null;
    ui.connecting = null;
    ui.spectate = false;
    setConn(true);
    pickScreen();
    renderJoin();
  }

  function hostRoom(resumeCode) {
    var name = $('#join-name').value.trim();
    if (!resumeCode && !name) { toast('先起个名字', 'err'); $('#join-name').focus(); return; }
    if (name) sset('mist.name', name);
    ui.connecting = resumeCode || '…';
    renderJoin();
    MistNet.loadPeerJS().then(function () {
      net = MistNet.createHost(callbacks({
        code: resumeCode || null,
        onRoom: function (code) { sset(HOSTING_KEY, code); },
        onFatal: function (msg) { toast(msg, 'err', 6000); },
        load: sget,
        save: sset
      }));
      sset(HOSTING_KEY, net.code);
      if (!resumeCode) act('join', { name: name });
      keepAwake();
    }).catch(function (e) {
      ui.connecting = null;
      toast(e.message, 'err', 5000);
      renderJoin();
    });
  }

  function joinRoom(code, auto) {
    code = MistNet.normCode(code);
    if (code.length < 4) { toast('房间码是 4 位字母或数字', 'err'); return; }
    if (!auto) {
      var name = $('#join-name').value.trim();
      if (!name) { toast('先起个名字', 'err'); $('#join-name').focus(); return; }
      sset('mist.name', name);
      ui.pendingJoinName = name;
    }
    ui.connecting = code;
    renderJoin();
    MistNet.loadPeerJS().then(function () {
      net = MistNet.createGuest(callbacks({
        code: code,
        onNotFound: function (c, msg) {
          net = null;
          ui.pendingJoinName = null;
          sdel(LAST_ROOM_KEY);
          $('#join-code').value = c;
          toast(msg || ('连不上房间 ' + c + '：房间码不对，或者房主没开着页面'), 'err', 5000);
          showLanding();
        },
        onClosed: function () {
          net = null;
          sdel(LAST_ROOM_KEY);
          toast('房主解散了房间', 'big', 3500);
          showLanding();
        }
      }));
      sset(LAST_ROOM_KEY, code);
    }).catch(function (e) {
      ui.connecting = null;
      toast(e.message, 'err', 5000);
      renderJoin();
    });
  }

  function leaveRoom() {
    if (!net || net.mode !== 'room') return;
    var n = net;
    if (n.isHost) {
      if (!confirm('解散房间？所有人都会断开，本局进度会清空。')) return;
      sdel(HOSTING_KEY);
      sdel('mist.host.' + n.code);
      releaseWake();
      n.close();
    } else {
      if (!confirm('离开这个房间？')) return;
      sdel(LAST_ROOM_KEY);
      var p = V && V.you && V.phase === 'lobby' ? act('leave') : Promise.resolve();
      p.then(function () { n.close(); });
    }
    net = null;
    showLanding();
  }

  // 房主的手机就是服务器：尽量保持屏幕常亮（iOS 16.4+ 的 Safari 支持，需要 https）
  var wakeLock = null;
  function keepAwake() {
    if (!net || !net.isHost || wakeLock || !('wakeLock' in navigator)) return;
    navigator.wakeLock.request('screen').then(function (l) {
      wakeLock = l;
      l.addEventListener('release', function () { wakeLock = null; });
    }).catch(function () { /* 需要用户点击后才能申请 */ });
  }
  function releaseWake() { if (wakeLock) { try { wakeLock.release(); } catch (e) { /* ignore */ } wakeLock = null; } }
  document.addEventListener('visibilitychange', function () { if (!document.hidden) keepAwake(); });
  document.addEventListener('click', keepAwake);

  /* ---------- 小工具 ---------- */
  function toast(msg, kind, ms) {
    var el = document.createElement('div');
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.textContent = msg;
    $('#toast-root').appendChild(el);
    setTimeout(function () { el.style.transition = 'opacity .3s'; el.style.opacity = '0'; }, ms || 2600);
    setTimeout(function () { el.remove(); }, (ms || 2600) + 350);
  }
  function suspect(id) { return D.SUSPECTS.filter(function (s) { return s.id === id; })[0]; }
  function player(id) { return V && V.players.filter(function (p) { return p.id === id; })[0]; }
  function playerByChar(charId) { return V && V.players.filter(function (p) { return p.charId === charId; })[0]; }
  function pname(id, withChar) {
    var p = player(id);
    if (!p) return '?';
    var s = suspect(p.charId);
    return esc(p.name) + (withChar !== false && s ? '〔' + s.name + '〕' : '');
  }
  function cname(id) { var c = D.cardById[id]; return c ? '【' + c.name + '】' : '?'; }
  function myId() { return V && V.you ? V.you.id : null; }
  function isMyTurn() { return V && V.game && V.phase === 'playing' && V.you && V.game.turn === V.you.id; }
  function myPos() { return V && V.you && V.game ? V.game.positions[V.you.charId] : null; }
  function charDot(charId) { var s = suspect(charId); return s ? '<span class="cdot" style="background:' + s.color + '"></span>' : ''; }

  function cardHTML(id, cls, attrs) {
    var c = D.cardById[id];
    if (!c) return '';
    var style = 'background:linear-gradient(160deg,' + mix(c.color, '#222222', 0.6) + ',' + mix(c.color, '#111111', 0.25) + ');border-color:' + mix(c.color, '#ffffff', 0.7);
    return '<div class="gcard ' + (cls || '') + '" style="' + style + '" ' + (attrs || '') + '>' +
      '<div class="e">' + c.emoji + '</div><div class="n">' + esc(c.name) + '</div><div class="t">' + TYPE_LABEL[c.type] + '</div></div>';
  }

  /* ---------- 状态到达 ---------- */
  function onState(v) {
    var prev = V;
    V = v;
    ui.connecting = null;
    if (prev && prev.you && !v.you && v.phase === 'lobby') toast('你已离开大厅');
    // 房间码模式：连上房间后自动用刚才输入的名字加入
    if (!v.you && ui.pendingJoinName) {
      var nm = ui.pendingJoinName;
      ui.pendingJoinName = null;
      act('join', { name: nm });
    }
    pickScreen();
    if (ui.screen === 'join') renderJoin();
    if (ui.screen === 'lobby') renderLobby();
    if (ui.screen === 'game') renderGame(prev);
    handleEvents(prev);
  }

  function pickScreen() {
    var s;
    if (V && V.you) s = V.phase === 'lobby' ? 'lobby' : 'game';
    else s = (V && V.phase !== 'lobby' && ui.spectate) ? 'game' : 'join';
    if (s !== ui.screen) {
      ['join', 'lobby', 'game'].forEach(function (n) { $('#screen-' + n).classList.toggle('hidden', n !== s); });
      ui.screen = s;
      if (s !== 'game') closeModal();
      window.scrollTo(0, 0);
    }
  }

  /* ---------- 加入页 ---------- */
  function renderJoin() {
    var room = ui.mode === 'room';
    var busy = !!ui.connecting && !V;              // 正在加载 / 连接房间
    var landing = room && !net && !busy;           // 还没进任何房间
    var playing = !!(V && V.phase !== 'lobby');
    $('#room-entry').classList.toggle('hidden', !landing);
    $('#btn-join').classList.toggle('hidden', !V);
    $('#btn-leave-room').classList.toggle('hidden', !(room && net));
    $('#btn-spectate').classList.toggle('hidden', !playing);
    var st = $('#room-status');
    if (room && (net || busy)) {
      var code = net ? net.code : ui.connecting;
      st.innerHTML = busy ? '⏳ 正在连接房间 <b>' + esc(code) + '</b>…' : '🔑 已连上房间 <b>' + esc(code) + '</b>';
      st.classList.remove('hidden');
    } else st.classList.add('hidden');
    var hint;
    if (landing) hint = '创建房间会得到一个 4 位房间码，发给朋友就能一起玩（需要联网，不在一起也能玩）。';
    else if (playing) hint = '游戏正在进行中。掉线的玩家输入原来的名字就能回到自己的座位。';
    else if (room) hint = '';
    else hint = '同一个热点下的朋友都能看到你。';
    $('#join-hint').textContent = hint;
    var n = V ? V.players.length : 0;
    $('#join-devices').textContent = !V ? '' : n ? '已有 ' + n + ' 人加入：' + V.players.map(function (p) { return p.name; }).join('、') : '还没有人加入，你来当房主吧！';
  }
  $('#join-form').addEventListener('submit', function (e) {
    e.preventDefault();
    if (!V) {
      if (ui.mode === 'room' && !net && !ui.connecting) {
        if ($('#join-code').value.trim()) joinRoom($('#join-code').value, false);
        else toast('输入朋友给的房间码，或者点「创建房间」', 'err');
      }
      return;
    }
    var name = $('#join-name').value.trim();
    if (!name) { toast('先起个名字', 'err'); return; }
    sset('mist.name', name);
    $('#join-name').blur();
    act('join', { name: name });
  });
  $('#join-name').value = sget('mist.name') || '';
  $('#btn-create').addEventListener('click', function () { hostRoom(null); });
  $('#btn-join-room').addEventListener('click', function () { joinRoom($('#join-code').value, false); });
  $('#join-code').addEventListener('input', function (e) { e.target.value = MistNet.normCode(e.target.value); });
  $('#btn-leave-room').addEventListener('click', leaveRoom);
  $('#btn-spectate').addEventListener('click', function () { ui.spectate = true; pickScreen(); renderGame(null); });

  /* ---------- 大厅 ---------- */
  function inviteLink() { return location.origin + location.pathname + '?room=' + V.room.code; }
  function renderRoomShare() {
    $('#share-title').textContent = '🔑 房间码 —— 朋友打开同一个网址输入它，或直接点你分享的链接';
    $('#share-urls').innerHTML = '<div class="room-code-big">' + esc(V.room.code) + '</div>' +
      '<div class="share-link">' + esc(inviteLink().replace(/^https?:\/\//, '')) + '</div>' +
      '<button class="btn btn-sm" id="btn-share">📤 分享邀请链接</button>' +
      (net && net.isHost ? '<p class="hint host-warn">📌 你是房主，这台手机就是游戏服务器。请让本页面一直开着，不要锁屏或切到别的 App，否则大家会暂停（回来后自动恢复）。</p>' : '');
  }
  function renderLanShare() {
    var urls = [];
    var local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
    if (!local) urls.push({ url: location.origin, note: '当前地址' });
    (V.server && V.server.urls || []).forEach(function (u) {
      if (!urls.some(function (x) { return x.url === u.url; })) urls.push({ url: u.url, note: u.url.indexOf('172.20.10.') >= 0 ? 'iPhone 热点' : u.iface });
    });
    var port = (V.server && V.server.port) || location.port || 80;
    if (!urls.length) urls.push({ url: 'http://172.20.10.1:' + port, note: '服务器在开热点的 iPhone 上时' });
    $('#share-title').textContent = '📶 其他人连上热点后，用浏览器打开：';
    $('#share-urls').innerHTML = urls.slice(0, 3).map(function (u) {
      return '<div class="share-url">' + esc(u.url.replace(/^http:\/\//, '')) + '<small>' + esc(u.note || '') + '</small></div>';
    }).join('');
  }
  function shareInvite() {
    var link = inviteLink();
    var data = { title: '迷雾山庄', text: '来玩推理桌游「迷雾山庄」，房间码 ' + V.room.code, url: link };
    if (navigator.share) { navigator.share(data).catch(function () { /* 用户取消 */ }); return; }
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(link).then(function () { toast('邀请链接已复制'); }, function () { prompt('复制这个链接发给朋友：', link); });
    } else prompt('复制这个链接发给朋友：', link);
  }

  function renderLobby() {
    var me = V.you;
    var isHost = me && me.isHost;
    if (ui.mode === 'room' && V.room) renderRoomShare();
    else renderLanShare();

    $('#lobby-count').textContent = V.players.length + ' / ' + D.SUSPECTS.length;
    $('#lobby-players').innerHTML = V.players.map(function (p) {
      var s = suspect(p.charId);
      return '<li><span class="dot ' + (p.online ? 'on' : '') + '"></span>' +
        '<span class="pl-name">' + esc(p.name) + '</span>' +
        (p.id === V.hostId ? '<span class="tag host">👑 房主</span>' : '') +
        (me && p.id === me.id ? '<span class="tag me">你</span>' : '') +
        '<span class="pl-char">' + (s ? s.emoji + ' ' + s.name : '未选角色') + '</span>' +
        (isHost && p.id !== me.id ? '<button class="x-btn" data-kick="' + p.id + '" aria-label="移除">×</button>' : '') +
        '</li>';
    }).join('');
    var d = V.devices || { connected: 0, unjoined: 0 };
    var offline = V.players.filter(function (p) { return !p.online; }).length;
    var parts = [];
    parts.push('📱 在线设备 ' + d.connected + ' 台');
    if (d.unjoined) parts.push(d.unjoined + ' 台已打开页面、还没取名');
    if (offline) parts.push(offline + ' 人暂时离线');
    $('#lobby-devices').textContent = parts.join(' · ');

    $('#char-picker').innerHTML = D.SUSPECTS.map(function (s) {
      var owner = playerByChar(s.id);
      var mine = owner && me && owner.id === me.id;
      return '<button class="char-opt ' + (mine ? 'mine' : owner ? 'taken' : '') + '" data-char="' + s.id + '">' +
        '<span class="swatch" style="background:' + s.color + '"></span>' +
        '<div class="ce">' + s.emoji + '</div><div class="cn">' + s.name + '</div><div class="ct">' + s.title + '</div>' +
        '<div class="cby">' + (owner ? esc(owner.name) : '') + '</div></button>';
    }).join('');

    var host = player(V.hostId);
    var html = '';
    if (isHost) {
      var n = V.players.length;
      html += '<button class="btn btn-primary btn-block" id="btn-start" ' + (n < 2 ? 'disabled' : '') + '>' +
        (n < 2 ? '至少 2 人才能开始' : '🔍 开始游戏（' + n + ' 人）') + '</button>';
    } else {
      html += '<div class="card-box center hint" style="margin:0">⏳ 等待房主 <b>' + esc(host ? host.name : '') + '</b> 开始游戏…</div>';
    }
    var leaveLabel = ui.mode !== 'room' ? '退出大厅' : (net && net.isHost ? '解散房间' : '退出房间');
    html += '<button class="btn btn-ghost btn-sm" id="btn-leave">' + leaveLabel + '</button>';
    $('#lobby-actions').innerHTML = html;
  }
  $('#screen-lobby').addEventListener('click', function (e) {
    var t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.char) {
      var mine = V.you && V.you.charId === t.dataset.char;
      act('pickChar', { charId: mine ? null : t.dataset.char });
    } else if (t.dataset.kick) {
      var p = player(t.dataset.kick);
      if (p && confirm('把 ' + p.name + ' 移出游戏？')) act('kick', { playerId: p.id });
    } else if (t.id === 'btn-start') {
      act('start');
    } else if (t.id === 'btn-leave') {
      if (ui.mode === 'room') leaveRoom();
      else if (confirm('确定退出大厅？')) act('leave');
    } else if (t.id === 'btn-share') {
      shareInvite();
    }
  });

  /* ---------- 棋盘 ---------- */
  var tokenEls = {}, weaponEls = {}, cellEls = {}, roomEls = {};
  function buildBoard() {
    var b = $('#board');
    b.innerHTML = '';
    var startColor = {};
    D.SUSPECTS.forEach(function (s) { startColor[s.start[0] + ',' + s.start[1]] = s.color; });
    var doorArrow = {};
    D.ROOMS.forEach(function (r) {
      r.doors.forEach(function (d) {
        var x = d[0], y = d[1], arrow = '';
        if (D.cellAt(x + 1, y) === r.letter) arrow = '▶';
        else if (D.cellAt(x - 1, y) === r.letter) arrow = '◀';
        else if (D.cellAt(x, y + 1) === r.letter) arrow = '▼';
        else if (D.cellAt(x, y - 1) === r.letter) arrow = '▲';
        doorArrow[x + ',' + y] = arrow;
      });
    });
    var frag = document.createDocumentFragment();
    for (var y = 0; y < H; y++) {
      for (var x = 0; x < W; x++) {
        if (!D.isCorridor(x, y)) continue;
        var k = x + ',' + y;
        var c = document.createElement('div');
        c.className = 'cell' + ((x + y) % 2 ? ' alt' : '') + (doorArrow[k] ? ' door' : '');
        c.dataset.key = k;
        if (doorArrow[k]) c.dataset.arrow = doorArrow[k];
        c.style.left = pct(x); c.style.top = pct(y); c.style.width = pct(1); c.style.height = pct(1);
        if (startColor[k]) { c.classList.add('start'); c.style.setProperty('--sc', mix(startColor[k], '#c9b99a', 0.6)); }
        cellEls[k] = c;
        frag.appendChild(c);
      }
    }
    D.ROOMS.forEach(function (r) {
      var el = document.createElement('div');
      el.className = 'room';
      el.dataset.key = 'room:' + r.id;
      el.style.left = pct(r.rect.x); el.style.top = pct(r.rect.y);
      el.style.width = pct(r.rect.w); el.style.height = pct(r.rect.h);
      el.style.setProperty('--rbg', mix(r.color, '#1a1a24', 0.45));
      el.style.setProperty('--rbd', mix(r.color, '#ffffff', 0.8));
      el.innerHTML = '<div class="room-label">' + r.name + '</div><div class="room-emoji">' + r.emoji + '</div>' +
        (r.tunnel ? '<div class="tunnel-badge">🕳️' + D.roomById[r.tunnel].name + '</div>' : '');
      roomEls['room:' + r.id] = el;
      frag.appendChild(el);
    });
    D.WEAPONS.forEach(function (w) {
      var el = document.createElement('div');
      el.className = 'weapon-icon';
      el.textContent = w.emoji;
      el.style.width = pct(1); el.style.height = pct(1);
      weaponEls[w.id] = el;
      frag.appendChild(el);
    });
    D.SUSPECTS.forEach(function (s) {
      var el = document.createElement('div');
      el.className = 'token';
      el.textContent = s.name.charAt(0);
      el.style.background = s.color;
      el.style.width = pct(0.86); el.style.height = pct(0.86);
      tokenEls[s.id] = el;
      frag.appendChild(el);
    });
    b.appendChild(frag);
    ui.boardBuilt = true;
  }

  // 棋子中心坐标（格子单位）
  function tokenCenter(charId, pos, positions) {
    if (!pos.room) return { x: pos.x + 0.5, y: pos.y + 0.5 };
    var r = D.roomById[pos.room];
    var list = D.SUSPECTS.filter(function (s) { var p = positions[s.id]; return p && p.room === pos.room; }).map(function (s) { return s.id; });
    var i = Math.max(0, list.indexOf(charId));
    var gap = 1.05;
    var cols = Math.max(1, Math.min(list.length || 1, Math.floor((r.rect.w - 0.4) / gap), 4));
    var row = Math.floor(i / cols), col = i % cols;
    var n = Math.min(cols, list.length - row * cols) || 1;
    return { x: r.rect.x + r.rect.w / 2 - (n * gap) / 2 + gap / 2 + col * gap, y: r.rect.y + 1.75 + row * 1.1 };
  }
  function placeToken(charId, c) {
    var el = tokenEls[charId];
    el.style.left = pct(c.x - 0.43);
    el.style.top = pct(c.y - 0.43);
  }

  function renderBoard() {
    if (!ui.boardBuilt) buildBoard();
    var g = V.game;
    var me = V.you;
    // 棋子
    D.SUSPECTS.forEach(function (s) {
      var el = tokenEls[s.id];
      var owner = playerByChar(s.id);
      el.classList.toggle('me', !!(me && me.charId === s.id));
      el.classList.toggle('turn', !!(owner && owner.id === g.turn && V.phase === 'playing'));
      el.classList.toggle('unplayed', !owner);
      if (!ui.animating[s.id]) placeToken(s.id, tokenCenter(s.id, g.positions[s.id], g.positions));
    });
    // 凶器
    var byRoom = {};
    D.WEAPONS.forEach(function (w) { var r = g.weapons[w.id]; (byRoom[r] = byRoom[r] || []).push(w.id); });
    // 凶器靠右下角排列，左下角留给地道标签
    Object.keys(byRoom).forEach(function (rid) {
      var r = D.roomById[rid];
      var ws = byRoom[rid];
      var avail = r.rect.w - (r.tunnel ? 2.4 : 0.3) - 0.2;
      var perRow = Math.max(1, Math.floor(avail / 0.95));
      ws.forEach(function (wid, i) {
        var el = weaponEls[wid];
        var row = Math.floor(i / perRow), col = i % perRow;
        el.style.left = pct(r.rect.x + r.rect.w - 0.2 - (col + 1) * 0.95);
        el.style.top = pct(r.rect.y + r.rect.h - 1.1 - row * 0.95);
      });
    });
    // 可到达的位置
    var reach = {};
    (g.reachable || []).forEach(function (k) { reach[k] = true; });
    if (ui.sel && !reach[ui.sel]) ui.sel = null;
    Object.keys(cellEls).forEach(function (k) {
      cellEls[k].classList.toggle('reach', !!reach[k]);
      cellEls[k].classList.toggle('sel', ui.sel === k);
    });
    Object.keys(roomEls).forEach(function (k) {
      roomEls[k].classList.toggle('reach', !!reach[k]);
      roomEls[k].classList.toggle('sel', ui.sel === k);
    });
    $('#legend').textContent = g.reachable ? '点亮的格子/房间都能去，点一下选中，再点一下确认' : '';
  }

  // 沿路径播放移动动画
  function animateMove(lm) {
    var g = V.game;
    var charId = lm.charId;
    if (!lm.path || lm.path.length < 2) return;
    ui.animating[charId] = true;
    var el = tokenEls[charId];
    var steps = lm.path.slice(1);
    function keyCenter(k) {
      if (k.indexOf('room:') === 0) return tokenCenter(charId, { room: k.slice(5) }, g.positions);
      var p = k.split(',');
      return { x: Number(p[0]) + 0.5, y: Number(p[1]) + 0.5 };
    }
    if (lm.kind !== 'walk') {
      el.style.transition = 'opacity .25s';
      el.style.opacity = '0';
      setTimeout(function () {
        placeToken(charId, keyCenter(steps[steps.length - 1]));
        el.style.opacity = '1';
        setTimeout(function () { el.style.transition = ''; delete ui.animating[charId]; renderBoard(); }, 260);
      }, 260);
      return;
    }
    var i = 0;
    (function next() {
      if (i >= steps.length) { delete ui.animating[charId]; renderBoard(); return; }
      placeToken(charId, keyCenter(steps[i++]));
      setTimeout(next, 150);
    })();
  }

  $('#board').addEventListener('click', function (e) {
    if (!V || !V.game || !V.game.reachable) return;
    var t = e.target.closest('[data-key]');
    if (!t) return;
    var k = t.dataset.key;
    if (V.game.reachable.indexOf(k) < 0) return;
    if (ui.sel === k) { doMove(); return; }
    ui.sel = k;
    renderBoard();
    renderActions();
  });
  function doMove() {
    if (!ui.sel || ui.busy) return;
    var k = ui.sel;
    ui.busy = true;
    act('move', { target: k }).then(function () { ui.busy = false; ui.sel = null; });
  }

  $('#btn-zoom').addEventListener('click', function () {
    ui.zoom = !ui.zoom;
    $('#board-wrap').classList.toggle('zoomed', ui.zoom);
    $('#btn-zoom').textContent = ui.zoom ? '🔍 缩小棋盘' : '🔍 放大棋盘';
    if (ui.zoom && V && V.you && V.game) {
      // 把自己的棋子滚到视野中间
      var c = tokenCenter(V.you.charId, V.game.positions[V.you.charId], V.game.positions);
      var wrap = $('#board-wrap');
      var bw = $('#board').offsetWidth;
      wrap.scrollLeft = Math.max(0, c.x / W * bw - wrap.clientWidth / 2);
      wrap.scrollTop = Math.max(0, c.y / H * bw - wrap.clientHeight / 2);
    }
  });

  /* ---------- 游戏页 ---------- */
  function renderGame(prev) {
    if (!V.game) return;
    var g = V.game;
    // 新的移动 -> 动画
    if (g.lastMove && ui.animSeq !== null && g.lastMove.seq !== ui.animSeq) {
      ui.animSeq = g.lastMove.seq;
      renderBoard();
      animateMove(g.lastMove);
    } else {
      ui.animSeq = g.lastMove ? g.lastMove.seq : 0;
      renderBoard();
    }
    renderStatus();
    renderActions();
    renderTab();
  }

  function stepText(g) {
    var s = g.suggestion;
    var turnP = player(g.turn);
    var pos = turnP ? g.positions[turnP.charId] : null;
    var mine = isMyTurn();
    if (V.phase === 'over') {
      var w = player(g.winner);
      return w ? '🎉 <b>' + pname(w.id) + '</b> ' + (g.overReason === 'solved' ? '破解了案件！' : '坚持到了最后，获胜！') : '游戏结束';
    }
    if (s) {
      var line = (mine ? '你' : pname(s.by, false)) + ' 推理：<b>' + cname(s.suspect) + cname(s.weapon) + cname(s.room) + '</b>';
      if (g.step === 'disprove') line += ' → 等待 <b>' + pname(s.waitingFor, false) + '</b> 出示…';
      else if (s.noOne) line += ' → 😮 无人能反驳';
      else if (s.shownBy) line += ' → ' + pname(s.shownBy, false) + (s.shownCard && V.you && V.you.id === s.by ? ' 给你看了 <b>' + cname(s.shownCard) + '</b>' : ' 出示了一张牌');
      return line;
    }
    switch (g.step) {
      case 'start': return pos && pos.room ? '在 ' + D.roomById[pos.room].name + '，准备行动' : '准备掷骰子';
      case 'move': return '掷出 <b>' + (g.dice[0] + g.dice[1]) + '</b> 点，' + (mine ? '请选择要去的位置' : '正在选择去哪里');
      case 'suggest': return '来到 <b>' + (pos && pos.room ? D.roomById[pos.room].name : '') + '</b>，' + (mine ? '可以提出推理' : '正在思考推理…');
      case 'post': return mine ? '可以指控，或结束回合' : '即将结束回合';
    }
    return '';
  }

  function renderStatus() {
    var g = V.game;
    var tp = player(g.turn);
    var mine = isMyTurn();
    var dice = '';
    if (g.dice && V.phase === 'playing') {
      var key = g.turnNo + ':' + g.dice.join(',');
      var rolling = ui.diceKey !== null && ui.diceKey !== key;
      ui.diceKey = key;
      dice = '<span class="dice">' + g.dice.map(function (d) { return '<span class="die' + (rolling ? ' rolling' : '') + '">' + d + '</span>'; }).join('') + '</span>';
    } else if (ui.diceKey === null) {
      ui.diceKey = '';
    }
    var who = V.phase === 'over' ? '🏁 游戏结束' :
      (tp ? charDot(tp.charId) + (mine ? '<span class="your-turn-flag">轮到你了！</span>' : '轮到 ' + pname(tp.id)) : '');
    $('#status-bar').innerHTML =
      '<div class="sb-row"><div class="sb-turn">' + who + '</div>' + dice +
      '<span class="pill">第 ' + g.turnNo + ' 回合</span></div>' +
      '<div class="sb-sub">' + stepText(g) + '</div>';
  }

  /* ---------- 底部操作栏 ---------- */
  function renderActions() {
    var bar = $('#action-bar');
    var g = V.game;
    if (!g) { bar.innerHTML = ''; return; }
    var me = V.you;
    var html = '', msg = '', btns = [];
    var pos = myPos();
    var room = pos && pos.room ? D.roomById[pos.room] : null;
    if (V.phase === 'over') {
      msg = '游戏结束';
      btns.push('<button class="btn btn-primary" data-a="showOver">查看真相</button>');
      if (me && me.isHost) btns.push('<button class="btn" data-a="backToLobby">回到大厅再来一局</button>');
    } else if (!me) {
      msg = '<span class="ab-msg wait">👀 旁观中</span>';
    } else if (isMyTurn()) {
      switch (g.step) {
        case 'start':
          msg = '<span class="your-turn-flag">轮到你了！</span>' + (room ? '你在' + room.name + '。' : '');
          btns.push('<button class="btn btn-primary" data-a="roll">🎲 掷骰子</button>');
          if (room && room.tunnel) btns.push('<button class="btn" data-a="tunnel">🕳️ 地道→' + D.roomById[room.tunnel].name + '</button>');
          if (g.canStay) btns.push('<button class="btn" data-a="stay">🔎 留在这里推理</button>');
          btns.push('<button class="btn btn-danger" data-a="accuse">⚖️ 指控</button>');
          break;
        case 'move':
          if (ui.sel) {
            var label = ui.sel.indexOf('room:') === 0 ? D.roomById[ui.sel.slice(5)].name : '这一格';
            msg = '已选中：<b>' + label + '</b>';
            btns.push('<button class="btn btn-primary" data-a="move">✅ 移动到' + label + '</button>');
            btns.push('<button class="btn" data-a="unsel">取消</button>');
          } else {
            msg = '掷出 <b>' + (g.dice[0] + g.dice[1]) + '</b> 点，点击棋盘上发光的位置' + ((g.reachable || []).length ? '' : '（无路可走）');
            btns.push('<button class="btn" data-a="endTurn">结束回合</button>');
            btns.push('<button class="btn btn-danger" data-a="accuse">⚖️ 指控</button>');
          }
          break;
        case 'suggest':
          msg = '你在 <b>' + (room ? room.name : '') + '</b>，提出推理吧';
          btns.push('<button class="btn btn-primary" data-a="suggest">🔎 推理</button>');
          btns.push('<button class="btn" data-a="skipSuggest">不推理</button>');
          btns.push('<button class="btn btn-danger" data-a="accuse">⚖️ 指控</button>');
          break;
        case 'disprove':
          msg = '<span class="ab-msg wait">⏳ 等待 ' + pname(g.suggestion.waitingFor, false) + ' 出示…</span>';
          break;
        case 'post':
          var s = g.suggestion;
          if (s && s.shownCard) msg = pname(s.shownBy, false) + ' 给你看了 <b>' + cname(s.shownCard) + '</b>';
          else if (s && s.noOne) msg = '😮 没人能反驳！要不要直接指控？';
          else msg = '还要指控吗？';
          btns.push('<button class="btn btn-danger" data-a="accuse">⚖️ 指控</button>');
          btns.push('<button class="btn btn-primary" data-a="endTurn">结束回合 ➜</button>');
          break;
      }
    } else {
      var tp = player(g.turn);
      if (g.step === 'disprove' && g.suggestion.waitingFor === me.id) {
        msg = '需要你出示一张牌';
        btns.push('<button class="btn btn-primary" data-a="openShow">🃏 选择要出示的牌</button>');
      } else {
        msg = '<span class="ab-msg wait">' + (me.eliminated ? '你已出局，但仍要帮别人反驳。' : '') + '等待 ' + pname(g.turn) + ' 行动…</span>';
      }
      if (me.isHost) {
        if (g.step === 'disprove') {
          var wp = player(g.suggestion.waitingFor);
          if (wp && !wp.online && wp.id !== me.id) btns.push('<button class="btn btn-sm" data-a="hostAutoShow">替离线的 ' + esc(wp.name) + ' 出示</button>');
        } else if (tp && !tp.online) {
          btns.push('<button class="btn btn-sm" data-a="hostSkipTurn">跳过离线的 ' + esc(tp.name) + '</button>');
        }
      }
    }
    html = '<div class="inner">' + (msg ? '<div class="ab-msg">' + msg + '</div>' : '') +
      (btns.length ? '<div class="ab-btns">' + btns.join('') + '</div>' : '') + '</div>';
    bar.innerHTML = html;
    // 留出底部空间
    requestAnimationFrame(function () { $('#action-spacer').style.height = (bar.offsetHeight + 12) + 'px'; });
  }

  $('#action-bar').addEventListener('click', function (e) {
    var b = e.target.closest('[data-a]');
    if (!b || b.disabled) return;
    var a = b.dataset.a;
    if (a === 'unsel') { ui.sel = null; renderBoard(); renderActions(); return; }
    if (a === 'move') { doMove(); return; }
    if (a === 'suggest') { openSuggest(); return; }
    if (a === 'accuse') { openAccuse(); return; }
    if (a === 'openShow') { openShow(); return; }
    if (a === 'showOver') { openOver(); return; }
    if (a === 'backToLobby') { if (confirm('结束本局，所有人回到大厅？')) act('backToLobby'); return; }
    if (a === 'hostSkipTurn' && !confirm('跳过这名玩家的回合？')) return;
    if (ui.busy) return;
    ui.busy = true;
    b.disabled = true;
    act(a).then(function () { ui.busy = false; });
  });

  /* ---------- 标签页 ---------- */
  $('#tabs').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-tab]');
    if (!b) return;
    ui.tab = b.dataset.tab;
    $all('#tabs button').forEach(function (x) { x.classList.toggle('active', x === b); });
    renderTab();
  });

  function renderTab() {
    var el = $('#tab-content');
    if (ui.tab === 'hand') el.innerHTML = handHTML();
    else if (ui.tab === 'notes') el.innerHTML = notesHTML();
    else if (ui.tab === 'log') el.innerHTML = logHTML();
    else el.innerHTML = playersHTML();
  }

  function handHTML() {
    var me = V.you;
    if (!me) return '<p class="hint">旁观中，看不到任何人的手牌。</p>';
    var html = '<div class="section-title">我的手牌（' + me.hand.length + ' 张）—— 这些一定不是答案</div><div class="cards">' +
      me.hand.map(function (c) { return cardHTML(c); }).join('') + '</div>';
    if (me.seen.length) {
      html += '<div class="section-title">别人给我看过的牌</div><div class="cards">' +
        me.seen.map(function (s) {
          return '<div style="width:calc((100% - 16px)/3)">' + cardHTML(s.card, 'full') +
            '<div class="hint center" style="margin-top:2px">来自 ' + pname(s.from, false) + '</div></div>';
        }).join('') + '</div>';
    }
    var s = suspect(me.charId);
    if (s) html += '<p class="hint">你扮演 ' + s.emoji + ' <b>' + s.name + '</b>（' + s.title + '），棋盘上带白色光圈的就是你。</p>';
    return html;
  }

  /* ---------- 侦探笔记 ---------- */
  function nbKey() { return 'mist.nb.' + (V.game ? V.game.id : 'x') + '.' + cid; }
  function nbLoad() { try { return JSON.parse(sget(nbKey()) || '{}'); } catch (e) { return {}; } }
  function nbSave(nb) { sset(nbKey(), JSON.stringify(nb)); }

  // 确定的事实（不能手动修改，且优先于手动标记）：
  //   我的手牌 / 别人给我看过的牌 → 持有者 ✓，其他人 ✗
  //   某人"无法反驳" → 他肯定没有那三张牌 ✗
  function autoMarks() {
    var g = V.game, me = V.you;
    var auto = {}; // auto[card][pid] = 'yes' | 'no'
    function set(card, pid, v) { (auto[card] = auto[card] || {}); if (auto[card][pid] !== 'yes') auto[card][pid] = v; }
    function owns(card, pid) { g.order.forEach(function (o) { set(card, o, o === pid ? 'yes' : 'no'); }); }
    if (!me) return auto;
    me.hand.forEach(function (c) { owns(c, me.id); });
    // 我知道自己全部的手牌：不在手里的牌，我这一列肯定是 ✗
    Object.keys(D.cardById).forEach(function (c) { if (me.hand.indexOf(c) < 0) set(c, me.id, 'no'); });
    me.seen.forEach(function (s) { owns(s.card, s.from); });
    (g.history || []).forEach(function (h) {
      (h.passed || []).forEach(function (pid) { [h.suspect, h.weapon, h.room].forEach(function (c) { set(c, pid, 'no'); }); });
      if (h.shownCard && h.shownBy) owns(h.shownCard, h.shownBy);
    });
    if (V.phase === 'over' && g.hands) Object.keys(g.hands).forEach(function (pid) { g.hands[pid].forEach(function (c) { owns(c, pid); }); });
    return auto;
  }

  // readOnly：推理 / 指控弹窗里的笔记只能看，不能改
  function notesHTML(readOnly) {
    var g = V.game, me = V.you;
    var nb = nbLoad();
    var marks = nb.marks || {}, flags = nb.flags || {};
    var auto = autoMarks();
    var order = g.order;
    var SYM = { yes: '✓', no: '✗', maybe: '?' };
    var groups = [['嫌疑人', D.SUSPECTS], ['凶器', D.WEAPONS], ['房间', D.ROOMS]];
    var remain = groups.map(function (gr) {
      return gr[1].filter(function (c) { return !isKnown(c.id); }).length;
    });
    function certainHolder(card) { var a = auto[card] || {}; return order.some(function (pid) { return a[pid] === 'yes'; }); }
    function isKnown(card) {
      var a = auto[card] || {};
      var m = marks[card] || {};
      return flags[card] === 'known' || order.some(function (pid) { return (a[pid] || m[pid]) === 'yes'; });
    }
    var html = '<p class="hint" style="margin-top:4px">还可能是答案：嫌疑人 <b>' + remain[0] + '</b> · 凶器 <b>' + remain[1] + '</b> · 房间 <b>' + remain[2] + '</b>。' +
      (readOnly ? '<b>这里只能查看</b>，要修改请关掉弹窗，到下方「📝 笔记」页。' :
        '点名字标记怀疑/排除，点格子记录谁有这张牌（✗→✓→?）。<span class="lock-legend">带底色</span>的是确定信息（你的牌、别人给你看过的牌、谁无法反驳），不能修改。') + '</p>';
    var many = order.length > 6;
    html += '<table class="nb' + (many ? ' many' : '') + (readOnly ? ' ro' : '') + '"><thead><tr><th class="nm">线索</th>' + order.map(function (pid) {
      var p = player(pid);
      return '<th class="' + (pid === myId() ? 'me' : '') + '">' + esc(p ? p.name.slice(0, many ? 2 : 3) : '?') + '</th>';
    }).join('') + '</tr></thead><tbody>';
    groups.forEach(function (gr) {
      html += '<tr class="grp"><td colspan="' + (order.length + 1) + '">' + gr[0] + '</td></tr>';
      gr[1].forEach(function (c) {
        var known = isKnown(c.id);
        var cls = known ? 'known' : flags[c.id] === 'sus' ? 'sus' : '';
        var rowLocked = certainHolder(c.id); // 已确定在谁手里：整行都不能改
        html += '<tr class="' + cls + '"><td class="nm' + (rowLocked ? ' locked' : '') + '"' + (readOnly ? '' : ' data-nbrow="' + c.id + '"' + (rowLocked ? ' data-locked="1"' : '')) + '>' + c.emoji + ' ' + c.name + '</td>';
        order.forEach(function (pid) {
          var a = (auto[c.id] || {})[pid];
          var m = a ? '' : (marks[c.id] || {})[pid];
          var v = a || m || '';
          html += '<td class="mk ' + v + (a ? ' locked' : '') + '"' + (readOnly ? '' : ' data-nbcell="' + c.id + '|' + pid + '"' + (a ? ' data-locked="1"' : '')) + '>' + (SYM[v] || '') + '</td>';
        });
        html += '</tr>';
      });
    });
    html += '</tbody></table>';
    if (!me) html = '<p class="hint">旁观者没有笔记。</p>';
    return html;
  }

  // 每张牌在我看来的状态：我有 / 笔记里记了谁有 / 被我手动排除
  function cardKnowledge() {
    var g = V.game, me = V.you;
    var nb = nbLoad(), marks = nb.marks || {}, flags = nb.flags || {};
    var auto = autoMarks();
    var res = {};
    Object.keys(D.cardById).forEach(function (id) {
      var holder = null;
      g.order.forEach(function (pid) {
        var v = (auto[id] || {})[pid] || (marks[id] || {})[pid];
        if (v === 'yes' && !holder) holder = pid;
      });
      var mine = !!(me && me.hand.indexOf(id) >= 0);
      res[id] = { mine: mine, holder: mine ? myId() : holder, excluded: flags[id] === 'known' };
    });
    return res;
  }

  // 笔记表格的点击（标签页和指控弹窗里共用）；处理了返回 true
  function handleNotesClick(e) {
    var row = e.target.closest('[data-nbrow]');
    var cell = e.target.closest('[data-nbcell]');
    if (!row && !cell) return false;
    var target = cell || row;
    var parts0 = cell ? cell.dataset.nbcell.split('|') : [row.dataset.nbrow];
    var a = autoMarks()[parts0[0]] || {};
    var locked = target.dataset.locked === '1' ||
      (cell ? !!a[parts0[1]] : Object.keys(a).some(function (pid) { return a[pid] === 'yes'; }));
    if (locked) { toast('这是确定的信息，不能修改'); return true; }
    var nb = nbLoad();
    nb.marks = nb.marks || {}; nb.flags = nb.flags || {};
    if (row) {
      var id = row.dataset.nbrow;
      var order = ['', 'sus', 'known'];
      nb.flags[id] = order[(order.indexOf(nb.flags[id] || '') + 1) % order.length];
    } else {
      var parts = cell.dataset.nbcell.split('|');
      var cyc = ['', 'no', 'yes', 'maybe'];
      var cur = (nb.marks[parts[0]] || {})[parts[1]] || '';
      (nb.marks[parts[0]] = nb.marks[parts[0]] || {})[parts[1]] = cyc[(cyc.indexOf(cur) + 1) % cyc.length];
    }
    nbSave(nb);
    return true;
  }
  $('#tab-content').addEventListener('click', function (e) { if (handleNotesClick(e)) renderTab(); });

  function logHTML() {
    var items = V.log.slice().reverse();
    return '<ul class="log">' + items.map(function (e) {
      var d = new Date(e.t);
      var tm = ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
      var cls = e.to ? 'private' : e.kind;
      return '<li class="' + cls + '"><span class="tm">' + tm + '</span>' + esc(e.text) + '</li>';
    }).join('') + '</ul>';
  }

  function playersHTML() {
    var g = V.game, me = V.you;
    var html = '<ul class="player-list">' + g.order.map(function (pid) {
      var p = player(pid);
      if (!p) return '';
      var s = suspect(p.charId);
      return '<li><span class="dot ' + (p.online ? 'on' : '') + '"></span>' +
        '<span class="pl-name">' + (s ? s.emoji + ' ' : '') + esc(p.name) + '</span>' +
        (pid === g.turn && V.phase === 'playing' ? '<span class="tag turn">回合中</span>' : '') +
        (p.eliminated ? '<span class="tag out">出局</span>' : '') +
        (pid === V.hostId ? '<span class="tag host">👑</span>' : '') +
        (me && pid === me.id ? '<span class="tag me">你</span>' : '') +
        '<span class="pl-char">' + (s ? s.name : '') + ' · ' + p.handCount + ' 张</span></li>';
    }).join('') + '</ul>';
    html += '<p class="hint">绿点表示在线。手机锁屏后会暂时离线，解锁回到页面会自动重连。</p>';
    if (ui.mode === 'room' && V.room) {
      html += '<p class="hint">🔑 房间码 <b>' + esc(V.room.code) + '</b>' +
        (net && net.isHost ? '。你是房主：这台手机就是服务器，请保持页面开着、不要锁屏。' : '') + '</p>';
    }
    if (me && me.isHost) {
      html += '<div class="section-title">房主工具</div>' +
        '<button class="btn btn-sm" data-host="backToLobby">结束本局，回到大厅</button>';
    }
    return html;
  }
  $('#tab-content').addEventListener('click', function (e) {
    var b = e.target.closest('[data-host]');
    if (!b) return;
    if (b.dataset.host === 'backToLobby' && confirm('确定结束本局？所有人都会回到大厅。')) act('backToLobby');
  });

  /* ---------- 弹窗 ---------- */
  function openModal(kind, html, opts) {
    opts = opts || {};
    var root = $('#modal-root');
    root.innerHTML = '<div class="modal-mask' + (opts.centered ? ' centered' : '') + '"><div class="modal' + (opts.centered ? ' center-modal' : '') + '">' + html + '</div></div>';
    ui.modal = kind;
    var mask = root.firstChild;
    mask.addEventListener('click', function (e) {
      if (e.target === mask && opts.dismissable !== false) closeModal();
    });
    return mask.firstChild;
  }
  function closeModal() { $('#modal-root').innerHTML = ''; ui.modal = null; }

  function knownForPicker() {
    // 用于在选项上标"我有/已知"
    var me = V.you;
    var info = {};
    if (!me) return info;
    me.hand.forEach(function (c) { info[c] = '我有'; });
    me.seen.forEach(function (s) { if (!info[s.card]) info[s.card] = '见过'; });
    return info;
  }
  function optGrid(list, field, state, info) {
    return '<div class="opt-grid' + (list.length % 4 === 0 ? ' cols-4' : '') + '">' + list.map(function (c) {
      return '<button class="opt ' + (state[field] === c.id ? 'sel' : '') + '" data-f="' + field + '" data-v="' + c.id + '">' +
        (info[c.id] ? '<span class="mine-mark">' + info[c.id] + '</span>' : '') +
        '<span class="oe">' + c.emoji + '</span>' + c.name + '</button>';
    }).join('') + '</div>';
  }

  function pickOpt(modalEl, opt, state) {
    state[opt.dataset.f] = opt.dataset.v;
    $all('.opt[data-f="' + opt.dataset.f + '"]', modalEl).forEach(function (x) { x.classList.toggle('sel', x === opt); });
  }

  function openSuggest() {
    var pos = myPos();
    if (!pos || !pos.room) return;
    var room = D.roomById[pos.room];
    ui.sugg = {};
    var info = knownForPicker();
    var el = openModal('suggest',
      '<div class="modal-tabs"><button data-mt="suggest" class="active">🔎 推理</button><button data-mt="notes">📝 笔记</button></div>' +
      '<div id="sug-pane">' +
        '<h2>🔎 在' + room.emoji + room.name + '提出推理</h2>' +
        '<p class="desc">房间固定为当前房间。被点名的人物和凶器会被带到这里。</p>' +
        '<div class="section-title">凶手是谁？</div>' + optGrid(D.SUSPECTS, 'suspect', ui.sugg, info) +
        '<div class="section-title">用的什么凶器？</div>' + optGrid(D.WEAPONS, 'weapon', ui.sugg, info) +
        '<div class="modal-actions"><button class="btn" data-m="cancel">取消</button>' +
        '<button class="btn btn-primary" data-m="ok" disabled>提出推理</button></div>' +
      '</div><div id="sug-notes" class="hidden"></div>');
    function showTab(t) {
      $all('[data-mt]', el).forEach(function (b) { b.classList.toggle('active', b.dataset.mt === t); });
      if (t === 'notes') $('#sug-notes').innerHTML = notesHTML(true);
      $('#sug-pane').classList.toggle('hidden', t !== 'suggest');
      $('#sug-notes').classList.toggle('hidden', t !== 'notes');
      el.scrollTop = 0;
    }
    el.addEventListener('click', function (e) {
      var mt = e.target.closest('[data-mt]');
      if (mt) { showTab(mt.dataset.mt); return; }
      var o = e.target.closest('.opt');
      if (o) { pickOpt(el, o, ui.sugg); el.querySelector('[data-m=ok]').disabled = !(ui.sugg.suspect && ui.sugg.weapon); return; }
      var m = e.target.closest('[data-m]');
      if (!m) return;
      if (m.dataset.m === 'cancel') closeModal();
      if (m.dataset.m === 'ok' && !m.disabled) {
        m.disabled = true;
        act('suggest', { suspect: ui.sugg.suspect, weapon: ui.sugg.weapon }).then(function (r) { if (r.ok) closeModal(); else m.disabled = false; });
      }
    });
  }

  // 指控用的选项：我有的牌灰掉且不能选；笔记里记了别人有 / 手动排除的牌灰掉但仍可选
  function accuseGrid(list, field, know) {
    return '<div class="opt-grid' + (list.length % 4 === 0 ? ' cols-4' : '') + '">' + list.map(function (c) {
      var k = know[c.id];
      var cls = ui.acc[field] === c.id ? ' sel' : '';
      var mark = '';
      if (k.mine) { cls += ' mine'; mark = '我有'; }
      else if (k.holder) { var hp = player(k.holder); cls += ' known'; mark = (hp ? esc(hp.name.slice(0, 3)) : '别人') + '有'; }
      else if (k.excluded) { cls += ' known'; mark = '已排除'; }
      return '<button class="opt' + cls + '" data-f="' + field + '" data-v="' + c.id + '"' + (k.mine ? ' disabled' : '') + '>' +
        (mark ? '<span class="mine-mark">' + mark + '</span>' : '') +
        '<span class="oe">' + c.emoji + '</span>' + c.name + '</button>';
    }).join('') + '</div>';
  }

  function openAccuse() {
    ui.acc = {};
    var know0 = cardKnowledge();
    var pos = myPos();
    if (pos && pos.room && !know0[pos.room].mine) ui.acc.room = pos.room;
    var el = openModal('accuse',
      '<div class="modal-tabs"><button data-mt="accuse" class="active">⚖️ 指控</button><button data-mt="notes">📝 笔记</button></div>' +
      '<div id="acc-pane"></div><div id="acc-notes" class="hidden"></div>');
    function ready() { return !!(ui.acc.suspect && ui.acc.weapon && ui.acc.room); }
    function drawAccuse() {
      var know = cardKnowledge();
      $('#acc-pane').innerHTML =
        '<h2>⚖️ 最终指控</h2>' +
        '<p class="desc">指控可以选任意房间。<b style="color:#ff8787">猜错就会出局！</b>（出局后仍需帮别人反驳）</p>' +
        '<p class="desc legend"><span class="lg mine">我有</span> 你手里的牌，不可能是答案，不能选　<span class="lg known">某某有</span> 笔记里记了别人有，仍可选</p>' +
        '<div class="section-title">凶手</div>' + accuseGrid(D.SUSPECTS, 'suspect', know) +
        '<div class="section-title">凶器</div>' + accuseGrid(D.WEAPONS, 'weapon', know) +
        '<div class="section-title">案发房间</div>' + accuseGrid(D.ROOMS, 'room', know) +
        '<div class="modal-actions"><button class="btn" data-m="cancel">再想想</button>' +
        '<button class="btn btn-danger" data-m="ok" ' + (ready() ? '' : 'disabled') + '>确认指控</button></div>';
    }
    function drawNotes() { $('#acc-notes').innerHTML = notesHTML(true); }
    function showTab(t) {
      $all('[data-mt]', el).forEach(function (b) { b.classList.toggle('active', b.dataset.mt === t); });
      if (t === 'notes') drawNotes(); else drawAccuse();  // 切回来时按最新笔记重新标灰
      $('#acc-pane').classList.toggle('hidden', t !== 'accuse');
      $('#acc-notes').classList.toggle('hidden', t !== 'notes');
      el.scrollTop = 0;
    }
    drawAccuse();
    el.addEventListener('click', function (e) {
      var mt = e.target.closest('[data-mt]');
      if (mt) { showTab(mt.dataset.mt); return; }
      var o = e.target.closest('.opt');
      if (o) {
        if (o.disabled || o.classList.contains('mine')) return;
        pickOpt(el, o, ui.acc);
        el.querySelector('[data-m=ok]').disabled = !ready();
        return;
      }
      var m = e.target.closest('[data-m]');
      if (!m) return;
      if (m.dataset.m === 'cancel') closeModal();
      if (m.dataset.m === 'ok' && !m.disabled) {
        var know = cardKnowledge();
        var warn = [ui.acc.suspect, ui.acc.weapon, ui.acc.room].filter(function (c) { return know[c].holder || know[c].excluded; })
          .map(function (c) {
            var hp = player(know[c].holder);
            return cname(c) + (hp ? ' 在笔记里记的是 ' + hp.name + ' 有' : ' 被你标记为已排除');
          });
        var txt = '确定指控：' + cname(ui.acc.suspect) + ' 在' + cname(ui.acc.room) + ' 用' + cname(ui.acc.weapon) + '？' +
          (warn.length ? '\n\n⚠️ 注意：' + warn.join('；') : '');
        if (!confirm(txt)) return;
        m.disabled = true;
        act('accuse', { suspect: ui.acc.suspect, weapon: ui.acc.weapon, room: ui.acc.room }).then(function (r) { if (r.ok) closeModal(); else m.disabled = false; });
      }
    });
  }

  function openShow() {
    var g = V.game;
    var opts = g.mustShow;
    if (!opts || !opts.length) return;
    var s = g.suggestion;
    var el = openModal('show',
      '<h2>🃏 你需要出示一张牌</h2>' +
      '<p class="desc"><b>' + pname(s.by) + '</b> 推理：凶手是' + cname(s.suspect) + '，在' + cname(s.room) + '，用' + cname(s.weapon) + '。<br>' +
      '你手里有 ' + opts.length + ' 张相关的牌，选一张<b>悄悄</b>给 TA 看：</p>' +
      '<div class="cards">' + opts.map(function (c) { return cardHTML(c, 'pick big', 'data-card="' + c + '"'); }).join('') + '</div>',
      { centered: true, dismissable: false });
    el.addEventListener('click', function (e) {
      var c = e.target.closest('[data-card]');
      if (!c || ui.busy) return;
      ui.busy = true;
      act('show', { card: c.dataset.card }).then(function (r) { ui.busy = false; if (r.ok) { closeModal(); toast('已出示' + cname(c.dataset.card)); } });
    });
  }

  function openReveal(title, cardId, sub) {
    var el = openModal('reveal',
      '<div class="big-reveal"><h2>' + title + '</h2>' + cardHTML(cardId) + '<p class="desc">' + (sub || '') + '</p></div>' +
      '<div class="modal-actions"><button class="btn btn-primary" data-m="ok">记下了</button></div>',
      { centered: true });
    el.addEventListener('click', function (e) { if (e.target.closest('[data-m]')) closeModal(); });
  }

  function openOver() {
    var g = V.game;
    if (!g || !g.solution) return;
    var w = player(g.winner);
    var me = V.you;
    var head = w ? (me && w.id === me.id ? '🎉 你赢了！' : '🏆 ' + pname(w.id) + ' 获胜') : '游戏结束';
    var html = '<h2>' + head + '</h2><p class="desc">' + (g.overReason === 'solved' ? '案件真相大白：' : '其他人都指控失败了。真相是：') + '</p>' +
      '<div class="solution-row">' + cardHTML(g.solution.suspect) + cardHTML(g.solution.weapon) + cardHTML(g.solution.room) + '</div>';
    if (g.hands) {
      html += '<div class="section-title">大家的手牌</div>' + g.order.map(function (pid) {
        return '<p style="margin:6px 0;font-size:14px"><b>' + pname(pid) + '</b>：' + (g.hands[pid] || []).map(function (c) { return D.cardById[c].emoji + D.cardById[c].name; }).join('、') + '</p>';
      }).join('');
    }
    html += '<div class="modal-actions"><button class="btn" data-m="close">看看棋盘</button>' +
      (me && me.isHost ? '<button class="btn btn-primary" data-m="lobby">回到大厅再来一局</button>' : '') + '</div>';
    var el = openModal('over', html, { centered: true });
    el.addEventListener('click', function (e) {
      var m = e.target.closest('[data-m]');
      if (!m) return;
      if (m.dataset.m === 'close') closeModal();
      if (m.dataset.m === 'lobby') act('backToLobby');
    });
  }

  /* ---------- 事件：弹窗、提示 ---------- */
  function handleEvents(prev) {
    var g = V.game;
    var maxId = V.log.length ? V.log[V.log.length - 1].id : 0;
    var firstLoad = ui.seenLogId === null;
    var fresh = firstLoad ? [] : V.log.filter(function (e) { return e.id > ui.seenLogId; });
    ui.seenLogId = maxId;

    if (!g || ui.screen !== 'game') return;

    // 需要我出示：强制弹出
    if (g.mustShow && g.mustShow.length) {
      if (ui.modal !== 'show') openShow();
    } else if (ui.modal === 'show') closeModal();

    // 不再适用的弹窗自动关闭
    if (ui.modal === 'suggest' && !(isMyTurn() && g.step === 'suggest')) closeModal();
    if (ui.modal === 'accuse' && !(isMyTurn() && g.step !== 'disprove')) closeModal();

    fresh.forEach(function (e) {
      if (e.kind === 'private-shown') {
        openReveal(pname(e.from) + ' 向你出示了', e.card, '只有你看到了这张牌，笔记已自动更新。');
      } else if (e.kind === 'private-solution') {
        var sol = e.text;
        var el = openModal('elim', '<h2>❌ 指控错误，你出局了</h2><p class="desc">' + esc(sol) + '</p><p class="desc">你不能再移动和推理，但别人推理时仍需要你出示手牌。</p>' +
          '<div class="modal-actions"><button class="btn btn-primary" data-m="ok">知道了</button></div>', { centered: true });
        el.addEventListener('click', function (ev) { if (ev.target.closest('[data-m]')) closeModal(); });
      } else if (e.kind === 'noone' && g.suggestion && V.you && g.suggestion.by === V.you.id) {
        toast('😮 没有任何人能反驳你的推理！', 'big', 3500);
      } else if (e.kind === 'wrong' || e.kind === 'accuse') {
        if (!(V.you && e.text.indexOf(V.you.name) >= 0)) toast(e.text, '', 3500);
      }
    });

    // 轮到我
    var turnKey = V.phase === 'playing' ? g.turnNo + ':' + g.turn : null;
    if (turnKey && turnKey !== ui.lastTurnKey) {
      if (isMyTurn() && ui.lastTurnKey !== null) {
        toast('🔔 轮到你了！', 'big', 2500);
        try { if (navigator.vibrate && navigator.userActivation && navigator.userActivation.hasBeenActive) navigator.vibrate([120, 60, 120]); } catch (e) { /* iOS 不支持 */ }
      }
      ui.lastTurnKey = turnKey;
      ui.sel = null;
    }

    // 游戏结束
    if (V.phase === 'over' && ui.overShownFor !== g.id && ui.modal !== 'elim') {
      ui.overShownFor = g.id;
      setTimeout(openOver, firstLoad ? 0 : 900);
    }
  }

  /* ---------- 启动：判断用哪种模式 ---------- */
  //  - 页面由 node server.js 提供（有 api/info）→ 局域网模式
  //  - GitHub Pages 等静态网站，或网址带 ?room= / ?mode=room → 房间码模式
  (function boot() {
    var params = new URLSearchParams(location.search);
    var roomParam = MistNet.normCode(params.get('room') || '');
    if (params.get('mode') === 'room' || roomParam || /\.github\.io$/i.test(location.hostname) || location.protocol === 'file:') {
      startRoomMode(roomParam);
      return;
    }
    fetch('api/info', { cache: 'no-store' }).then(function (r) {
      var ct = r.headers.get('content-type') || '';
      if (r.ok && ct.indexOf('json') >= 0) startLan(); else startRoomMode(roomParam);
    }).catch(function () { startLan(); });
  })();
})();
