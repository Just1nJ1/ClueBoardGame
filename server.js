#!/usr/bin/env node
'use strict';
/*
 * 迷雾山庄 —— 局域网服务器（零依赖，只需要 Node.js 14+）
 *
 *   node server.js            默认端口 3000
 *   PORT=8080 node server.js  换端口
 *   node server.js --reset    清掉上一局的存档重新开始
 *
 * 推送用 Server-Sent Events，玩家操作用 POST /api/action。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { Game, GameError } = require('./public/shared/game');
const D = require('./public/shared/data');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const SAVE_FILE = process.env.SAVE_FILE || path.join(__dirname, 'data', 'state.json');

const boardErrors = D.validate();
if (boardErrors.length) {
  console.error('棋盘数据有误：\n' + boardErrors.join('\n'));
  process.exit(1);
}

/* ---------- 存档：服务器重启后能接着玩 ---------- */
let game = new Game();
if (process.argv.indexOf('--reset') < 0) {
  try {
    game = Game.fromJSON(JSON.parse(fs.readFileSync(SAVE_FILE, 'utf8')));
    console.log('已恢复上次的进度（' + game.players.length + ' 名玩家，阶段：' + game.phase + '）。用 --reset 可以清空。');
  } catch (e) { /* 没有存档 */ }
}
let saveTimer = null;
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(path.dirname(SAVE_FILE), { recursive: true });
      fs.writeFileSync(SAVE_FILE + '.tmp', JSON.stringify(game));
      fs.renameSync(SAVE_FILE + '.tmp', SAVE_FILE);
    } catch (e) { console.warn('存档失败：', e.message); }
  }, 400);
}

/* ---------- 局域网地址 ---------- */
let urlCache = { t: 0, urls: [] };
function lanUrls() {
  if (Date.now() - urlCache.t < 10000) return urlCache.urls;
  const urls = [];
  let ifaces = {};
  try { ifaces = os.networkInterfaces(); } catch (e) { /* iSH 等环境可能不支持 */ }
  Object.keys(ifaces).forEach(name => {
    (ifaces[name] || []).forEach(a => {
      const v4 = a.family === 'IPv4' || a.family === 4;
      if (v4 && !a.internal) urls.push({ iface: name, url: 'http://' + a.address + ':' + PORT });
    });
  });
  // iPhone 热点网段 172.20.10.x 排最前面
  urls.sort((a, b) => (b.url.indexOf('172.20.10.') >= 0) - (a.url.indexOf('172.20.10.') >= 0));
  urlCache = { t: Date.now(), urls: urls };
  return urls;
}

/* ---------- 实时连接 ---------- */
const conns = new Set(); // { res, cid, ip }
function online(cid) {
  if (!cid) return false;
  for (const c of conns) if (c.cid === cid) return true;
  return false;
}
function deviceStats() {
  const cids = new Set();
  conns.forEach(c => cids.add(c.cid));
  let unjoined = 0;
  cids.forEach(cid => { if (!game.playerByClient(cid)) unjoined++; });
  return { connected: cids.size, unjoined: unjoined };
}
function send(conn, event, data) {
  try { conn.res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n'); } catch (e) { /* 已断开 */ }
}
function pushState(conn, stats) {
  const view = game.viewFor(conn.cid, online, stats || deviceStats());
  view.server = { urls: lanUrls(), port: PORT };
  send(conn, 'state', view);
}
let broadcastPending = false;
function broadcast() {
  if (broadcastPending) return;
  broadcastPending = true;
  setImmediate(() => {
    broadcastPending = false;
    const stats = deviceStats();
    conns.forEach(c => pushState(c, stats));
  });
}
setInterval(() => conns.forEach(c => send(c, 'ping', Date.now())), 10000);

/* ---------- HTTP ---------- */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json'
};

function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function serveStatic(req, res, pathname) {
  if (pathname === '/') pathname = '/index.html';
  let file;
  try { file = path.normalize(path.join(PUBLIC_DIR, decodeURIComponent(pathname))); } catch (e) { file = ''; }
  if (!file || file.indexOf(PUBLIC_DIR + path.sep) !== 0) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('找不到页面'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}

function handleEvents(req, res, url) {
  const cid = String(url.searchParams.get('cid') || '').slice(0, 64);
  if (!/^[a-zA-Z0-9_-]{8,64}$/.test(cid)) { res.writeHead(400); return res.end(); }
  req.socket.setKeepAlive(true);
  req.socket.setNoDelay(true);
  req.socket.setTimeout(0);
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.write('retry: 1500\n\n');
  const conn = { res: res, cid: cid, ip: req.socket.remoteAddress };
  const wasOnline = online(cid);
  conns.add(conn);
  if (!wasOnline) {
    const p = game.playerByClient(cid);
    console.log('📱 设备连接 ' + conn.ip + (p ? '（' + p.name + '）' : ''));
  }
  pushState(conn);
  broadcast();
  req.on('close', () => {
    conns.delete(conn);
    if (!online(cid)) broadcast();
  });
}

function handleAction(req, res) {
  let body = '';
  req.on('data', chunk => {
    body += chunk;
    if (body.length > 10000) req.destroy();
  });
  req.on('end', () => {
    let msg;
    try { msg = JSON.parse(body); } catch (e) { return json(res, 400, { ok: false, error: '请求格式错误' }); }
    const cid = String(msg.cid || '');
    if (!/^[a-zA-Z0-9_-]{8,64}$/.test(cid)) return json(res, 400, { ok: false, error: '缺少设备标识' });
    try {
      const result = game.act(cid, msg.action, { online: online });
      json(res, 200, Object.assign({ ok: true }, result));
      scheduleSave();
      broadcast();
    } catch (e) {
      if (e instanceof GameError) return json(res, 200, { ok: false, error: e.message });
      console.error(e);
      json(res, 500, { ok: false, error: '服务器出错了：' + e.message });
    }
  });
}

const server = http.createServer((req, res) => {
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch (e) { res.writeHead(400); return res.end(); }
  if (req.method === 'GET' && url.pathname === '/events') return handleEvents(req, res, url);
  if (req.method === 'POST' && url.pathname === '/api/action') return handleAction(req, res);
  if (req.method === 'GET' && url.pathname === '/api/info') return json(res, 200, { urls: lanUrls(), port: PORT });
  if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, url.pathname);
  res.writeHead(405);
  res.end();
});
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;
server.requestTimeout = 0;

server.on('error', err => {
  if (err.code === 'EADDRINUSE') console.error('端口 ' + PORT + ' 已被占用，换一个：PORT=8080 node server.js');
  else console.error(err);
  process.exit(1);
});

server.listen(PORT, '0.0.0.0', () => {
  const urls = lanUrls();
  console.log('');
  console.log('🕵️  ' + D.GAME_NAME + ' 服务器已启动');
  console.log('   本机打开：  http://localhost:' + PORT);
  urls.forEach(u => console.log('   局域网（' + u.iface + '）：' + u.url));
  if (!urls.some(u => u.url.indexOf('172.20.10.') >= 0)) {
    console.log('   提示：如果服务器就运行在开热点的 iPhone 上，其他人访问 http://172.20.10.1:' + PORT);
  }
  console.log('   按 Ctrl+C 停止');
  console.log('');
});

function shutdown() {
  try {
    fs.mkdirSync(path.dirname(SAVE_FILE), { recursive: true });
    fs.writeFileSync(SAVE_FILE, JSON.stringify(game));
  } catch (e) { /* ignore */ }
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
