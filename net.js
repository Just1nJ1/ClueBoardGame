/*
 * 迷雾山庄 —— 联机层
 *
 * 两种模式，对上层（app.js）提供同样的接口：
 *   net.send(action) -> Promise<{ok, error?}>      玩家操作
 *   opts.onState(view)                              收到自己的视图
 *   opts.onConn(ok, message)                        连接状态
 *
 * 1. 局域网模式（createLan）：页面由 node server.js 提供，推送用 SSE，操作用 POST。
 * 2. 房间码模式（createHost / createGuest）：页面放在 GitHub Pages 等静态网站上。
 *    房主的浏览器运行规则引擎（GameEngine）当裁判，其他人用 WebRTC（PeerJS）直连房主。
 *    房间码 = 房主在 PeerJS 公共信令服务器上的 ID。
 */
(function () {
  'use strict';

  var PEER_PREFIX = 'mistmanor-v1-';
  var PEERJS_URLS = [
    'https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js',
    'https://cdn.jsdelivr.net/npm/peerjs@1.5.4/dist/peerjs.min.js'
  ];
  var CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // 去掉了容易看错的 0 O 1 I L
  var CODE_LEN = 4;
  var CID_RE = /^[a-zA-Z0-9_-]{8,64}$/;

  function randomCode() {
    var buf = new Uint8Array(CODE_LEN);
    crypto.getRandomValues(buf);
    var s = '';
    for (var i = 0; i < CODE_LEN; i++) s += CODE_CHARS.charAt(buf[i] % CODE_CHARS.length);
    return s;
  }
  function normCode(s) { return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6); }

  /* ---------- 按需加载 PeerJS（局域网模式不需要，也不会去连外网） ---------- */
  var peerjsPromise = null;
  function loadPeerJS() {
    if (window.Peer) return Promise.resolve();
    if (peerjsPromise) return peerjsPromise;
    peerjsPromise = new Promise(function (resolve, reject) {
      var i = 0;
      (function tryNext() {
        if (i >= PEERJS_URLS.length) { peerjsPromise = null; reject(new Error('联机组件加载失败，请确认手机能上网')); return; }
        var s = document.createElement('script');
        s.src = PEERJS_URLS[i++];
        s.onload = function () { if (window.Peer) resolve(); else tryNext(); };
        s.onerror = function () { s.remove(); tryNext(); };
        document.head.appendChild(s);
      })();
    });
    return peerjsPromise;
  }

  function onVisible(fn) {
    function h() { if (!document.hidden) fn(); }
    document.addEventListener('visibilitychange', h);
    window.addEventListener('pageshow', h);
    return function () { document.removeEventListener('visibilitychange', h); window.removeEventListener('pageshow', h); };
  }

  /* ================= 局域网模式 ================= */
  function createLan(o) {
    var es = null, lastMsg = 0, closed = false;
    function connect() {
      if (closed) return;
      if (es) { try { es.close(); } catch (e) { /* ignore */ } }
      lastMsg = Date.now();
      es = new EventSource('events?cid=' + encodeURIComponent(o.cid));
      es.addEventListener('state', function (e) {
        lastMsg = Date.now();
        o.onConn(true);
        var v;
        try { v = JSON.parse(e.data); } catch (err) { return; }
        o.onState(v);
      });
      es.addEventListener('ping', function () { lastMsg = Date.now(); o.onConn(true); });
      es.onerror = function () { o.onConn(false, '与服务器的连接断开，正在重连…'); };
    }
    // iPhone 锁屏 / 切后台后连接可能悄悄断掉，这里兜底重连
    var timer = setInterval(function () { if (Date.now() - lastMsg > 25000) connect(); }, 5000);
    var offVis = onVisible(function () { if (Date.now() - lastMsg > 12000) connect(); });
    connect();
    return {
      mode: 'lan',
      isHost: false,
      code: null,
      send: function (action) {
        return fetch('api/action', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ cid: o.cid, action: action })
        }).then(function (r) { return r.json(); })
          .catch(function () { return { ok: false, error: '网络错误：请确认还连着热点' }; });
      },
      close: function () { closed = true; clearInterval(timer); offVis(); if (es) es.close(); }
    };
  }

  /* ================= 房间码模式：房主 ================= */
  // o: cid, code（恢复旧房间时传入）, onState, onConn, onRoom(code), onFatal(msg), load(key), save(key, str)
  function createHost(o) {
    var E = window.GameEngine;
    var resuming = !!o.code;
    var code = o.code || randomCode();
    var game = null;
    if (resuming) {
      try { game = E.Game.fromJSON(JSON.parse(o.load('mist.host.' + code))); } catch (e) { game = null; }
    }
    if (!game) game = new E.Game();
    var hostCid = o.cid;
    var conns = []; // { conn, cid }
    var peer = null, closed = false, opened = false, retryAt = 0;

    function online(c) {
      if (!c) return false;
      if (c === hostCid) return true;
      return conns.some(function (x) { return x.cid === c && x.conn.open; });
    }
    function stats() {
      var set = {};
      set[hostCid] = 1;
      conns.forEach(function (x) { if (x.cid && x.conn.open) set[x.cid] = 1; });
      var ids = Object.keys(set);
      return { connected: ids.length, unjoined: ids.filter(function (c) { return !game.playerByClient(c); }).length };
    }
    function view(c, st) {
      var v = game.viewFor(c, online, st);
      v.log = v.log.slice(-100);
      v.room = { code: code };
      return v;
    }
    function safeSend(conn, msg) { try { if (conn.open) conn.send(msg); } catch (e) { /* ignore */ } }
    var pending = false;
    function broadcast() {
      if (pending) return;
      pending = true;
      setTimeout(function () {
        pending = false;
        if (closed) return;
        var st = stats();
        conns.forEach(function (x) { if (x.cid) safeSend(x.conn, { t: 'state', view: view(x.cid, st) }); });
        o.onState(view(hostCid, st));
        o.save('mist.host.' + code, JSON.stringify(game));
      }, 0);
    }
    function handle(c, action) {
      try {
        var r = game.act(c, action, { online: online });
        broadcast();
        return Object.assign({ ok: true }, r);
      } catch (e) {
        if (e instanceof E.GameError) return { ok: false, error: e.message };
        console.error(e);
        return { ok: false, error: '出错了：' + e.message };
      }
    }
    function dropConn(rec) {
      var before = conns.length;
      conns = conns.filter(function (x) { return x !== rec; });
      if (conns.length !== before) broadcast();
    }

    function start() {
      if (closed) return;
      if (peer) { try { peer.destroy(); } catch (e) { /* ignore */ } }
      var p = new window.Peer(PEER_PREFIX + code, { debug: 1 });
      peer = p;
      p.on('open', function () {
        if (peer !== p) return;
        opened = true;
        o.onConn(true);
        o.onRoom(code);
        broadcast();
      });
      p.on('connection', function (conn) {
        var rec = { conn: conn, cid: null };
        conns.push(rec);
        conn.on('data', function (msg) {
          if (!msg || typeof msg !== 'object') return;
          if (msg.t === 'hello' && CID_RE.test(msg.cid) && msg.cid !== hostCid) {
            // 同一台手机重连：关掉旧连接
            conns.forEach(function (x) { if (x !== rec && x.cid === msg.cid) { try { x.conn.close(); } catch (e) { /* ignore */ } } });
            rec.cid = msg.cid;
            broadcast();
          } else if (msg.t === 'act' && rec.cid && msg.action) {
            safeSend(conn, { t: 'res', id: msg.id, result: handle(rec.cid, msg.action) });
          }
        });
        conn.on('close', function () { dropConn(rec); });
        conn.on('error', function () { dropConn(rec); });
      });
      p.on('disconnected', function () {
        // 和信令服务器断了（已建立的直连不受影响），稍后重新登记
        if (!closed && peer === p) o.onConn(false, '联机服务器断开，正在重连（已连上的玩家不受影响）…');
      });
      p.on('error', function (err) {
        if (peer !== p) return;
        var type = err && err.type;
        if (type === 'unavailable-id') {
          if (!resuming && !opened) { code = randomCode(); start(); return; } // 新房间撞码了，换一个
          // 恢复旧房间：服务器还没释放这个 ID，几秒后再试
          o.onConn(false, '正在恢复房间 ' + code + '…');
          try { p.destroy(); } catch (e) { /* ignore */ }
          retryAt = Date.now() + 3000;
          return;
        }
        if (type === 'peer-unavailable') return;
        if (type === 'browser-incompatible') { o.onFatal('这个浏览器不支持联机（WebRTC），请用 Safari 或 Chrome'); return; }
        o.onConn(false, '连不上联机服务器，正在重试…');
      });
    }

    function heal() {
      if (closed || Date.now() < retryAt) return;
      if (!peer || peer.destroyed) { start(); return; }
      if (peer.disconnected) { try { peer.reconnect(); } catch (e) { start(); } }
    }
    var timer = setInterval(function () {
      heal();
      conns.forEach(function (x) { if (x.cid) safeSend(x.conn, { t: 'ping' }); });
    }, 4000);
    var offVis = onVisible(heal);

    start();
    broadcast();

    return {
      mode: 'room',
      isHost: true,
      get code() { return code; },
      send: function (action) { return Promise.resolve(handle(hostCid, action)); },
      close: function () {
        conns.forEach(function (x) { safeSend(x.conn, { t: 'closed' }); });
        closed = true;
        clearInterval(timer);
        offVis();
        setTimeout(function () { try { peer.destroy(); } catch (e) { /* ignore */ } }, 400);
      }
    };
  }

  /* ================= 房间码模式：玩家 ================= */
  // o: cid, code, onState, onConn, onNotFound(code), onClosed()
  function createGuest(o) {
    var code = o.code;
    var peer = null, conn = null, connStarted = 0, closed = false, everConnected = false;
    var lastMsg = Date.now(), seq = 0, pending = {};

    function startPeer() {
      if (closed) return;
      if (peer) { try { peer.destroy(); } catch (e) { /* ignore */ } }
      conn = null;
      var p = new window.Peer({ debug: 1 });
      peer = p;
      p.on('open', function () { if (peer === p) connectHost(); });
      p.on('error', function (err) {
        if (peer !== p) return;
        var type = err && err.type;
        if (type === 'peer-unavailable') {
          conn = null;
          if (!everConnected) { o.onNotFound(code); shutdown(); return; }
          o.onConn(false, '房主暂时离线（可能锁屏了），等房主回来…');
          return;
        }
        if (type === 'browser-incompatible') { o.onNotFound(code, '这个浏览器不支持联机（WebRTC），请用 Safari 或 Chrome'); shutdown(); return; }
        o.onConn(false, '网络不稳定，正在重连…');
      });
    }
    function connectHost() {
      if (closed || !peer || peer.destroyed || peer.disconnected) return;
      if (conn) { try { conn.close(); } catch (e) { /* ignore */ } }
      var c = peer.connect(PEER_PREFIX + code, { reliable: true });
      conn = c;
      connStarted = Date.now();
      c.on('open', function () {
        if (conn !== c) return;
        lastMsg = Date.now();
        c.send({ t: 'hello', cid: o.cid });
      });
      c.on('data', function (msg) {
        if (conn !== c || !msg) return;
        lastMsg = Date.now();
        if (msg.t === 'state') { everConnected = true; o.onConn(true); o.onState(msg.view); }
        else if (msg.t === 'res' && pending[msg.id]) { pending[msg.id](msg.result); delete pending[msg.id]; }
        else if (msg.t === 'closed') { shutdown(); o.onClosed(); }
      });
      c.on('close', function () {
        if (conn !== c) return;
        conn = null;
        if (!closed) o.onConn(false, '和房主的连接断开，正在重连…');
      });
      c.on('error', function () { if (conn === c) conn = null; });
    }
    function heal(force) {
      if (closed) return;
      if (!peer || peer.destroyed || force) { startPeer(); return; }
      if (peer.disconnected) { try { peer.reconnect(); } catch (e) { startPeer(); } return; }
      var stale = conn && conn.open && Date.now() - lastMsg > 20000;
      var stuck = !conn || (!conn.open && Date.now() - connStarted > 8000);
      if (stale || stuck) connectHost();
    }
    function shutdown() {
      closed = true;
      clearInterval(timer);
      offVis();
      try { if (conn) conn.close(); } catch (e) { /* ignore */ }
      try { if (peer) peer.destroy(); } catch (e) { /* ignore */ }
    }
    var timer = setInterval(function () { heal(false); }, 4000);
    // 从后台回来：连接多半已经被 iOS 掐断了，直接整个重建
    var offVis = onVisible(function () { if (Date.now() - lastMsg > 12000) heal(true); });

    startPeer();

    return {
      mode: 'room',
      isHost: false,
      code: code,
      send: function (action) {
        if (!conn || !conn.open) return Promise.resolve({ ok: false, error: '还没连上房主，请稍等' });
        var id = ++seq;
        var c = conn;
        return new Promise(function (resolve) {
          pending[id] = resolve;
          try { c.send({ t: 'act', id: id, action: action }); } catch (e) { delete pending[id]; resolve({ ok: false, error: '发送失败，请重试' }); return; }
          setTimeout(function () {
            if (pending[id]) { delete pending[id]; resolve({ ok: false, error: '房主没有响应，请重试' }); }
          }, 10000);
        });
      },
      close: shutdown
    };
  }

  window.MistNet = {
    loadPeerJS: loadPeerJS,
    createLan: createLan,
    createHost: createHost,
    createGuest: createGuest,
    normCode: normCode
  };
})();
