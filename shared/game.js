/*
 * 迷雾山庄 —— 规则引擎
 * 服务器（局域网模式）和房主的浏览器（房间码模式）都运行这一份代码。
 * 所有玩家操作都经过 Game#act()，裁判方是唯一知道答案和所有手牌的一方，只把每个人该看的内容发出去。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./data'), require('crypto'));
  else root.GameEngine = factory(root.GAME_DATA, null);
})(this, function (D, nodeCrypto) {
'use strict';

const MAX_PLAYERS = D.SUSPECTS.length; // 每人一个角色，最多 8 人
const MIN_PLAYERS = 2;
const webCrypto = typeof crypto !== 'undefined' && crypto.getRandomValues ? crypto : null;

// 公平的随机数：Node 用 crypto.randomInt，浏览器用 getRandomValues（拒绝采样，避免取模偏差）
function randInt(n) {
  if (nodeCrypto) return nodeCrypto.randomInt(n);
  const buf = new Uint32Array(1);
  const lim = Math.floor(0x100000000 / n) * n;
  do { webCrypto.getRandomValues(buf); } while (buf[0] >= lim);
  return buf[0] % n;
}
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = randInt(i + 1);
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}
function newId(bytes) {
  if (nodeCrypto) return nodeCrypto.randomBytes(bytes || 6).toString('hex');
  const b = new Uint8Array(bytes || 6);
  webCrypto.getRandomValues(b);
  return Array.prototype.map.call(b, x => ('0' + x.toString(16)).slice(-2)).join('');
}
function cardName(id) { const c = D.cardById[id]; return c ? '【' + c.name + '】' : '?'; }
function posKey(pos) { return pos.room ? 'room:' + pos.room : pos.x + ',' + pos.y; }
function keyToPos(key) {
  if (key.indexOf('room:') === 0) return { room: key.slice(5) };
  const p = key.split(',');
  return { x: Number(p[0]), y: Number(p[1]) };
}

class GameError extends Error {
  constructor(msg) { super(msg); this.name = 'GameError'; }
}
function fail(msg) { throw new GameError(msg); }

class Game {
  constructor() {
    this.phase = 'lobby'; // lobby | playing | over
    this.players = [];
    this.hostId = null;
    this.log = [];
    this.logSeq = 0;
    this.g = null;
    this.version = 0;
  }

  /* ---------- 存档 ---------- */
  toJSON() {
    return { phase: this.phase, players: this.players, hostId: this.hostId, log: this.log, logSeq: this.logSeq, g: this.g };
  }
  static fromJSON(obj) {
    const game = new Game();
    Object.assign(game, obj);
    return game;
  }

  /* ---------- 工具 ---------- */
  player(id) { return this.players.find(p => p.id === id); }
  playerByClient(clientId) { return this.players.find(p => p.clientId === clientId); }
  playerByChar(charId) { return this.players.find(p => p.charId === charId); }
  pname(p) {
    if (!p) return '?';
    const ch = p.charId && D.SUSPECTS.find(s => s.id === p.charId);
    return ch ? p.name + '〔' + ch.name + '〕' : p.name;
  }
  addLog(text, opts) {
    const e = Object.assign({ id: ++this.logSeq, t: Date.now(), text: text, kind: 'info' }, opts || {});
    this.log.push(e);
    if (this.log.length > 400) this.log.splice(0, this.log.length - 400);
    return e;
  }
  activePlayers() { return this.g ? this.g.order.map(id => this.player(id)).filter(p => p && !p.eliminated) : []; }

  /* ---------- 入口 ---------- */
  // ctx.online(clientId) -> 该设备当前是否在线
  act(clientId, action, ctx) {
    if (!action || typeof action.type !== 'string') fail('无效操作');
    const handler = this['a_' + action.type];
    if (!handler) fail('未知操作: ' + action.type);
    const me = this.playerByClient(clientId);
    const result = handler.call(this, me, action, clientId, ctx || { online: () => false });
    this.version++;
    return result || {};
  }

  /* ---------- 大厅 ---------- */
  a_join(me, a, clientId, ctx) {
    const name = String(a.name || '').replace(/\s+/g, ' ').trim().slice(0, 12);
    if (!name) fail('请输入用户名');
    if (me) {
      if (this.phase !== 'lobby') return { playerId: me.id };
      if (this.players.some(p => p !== me && p.name === name)) fail('这个名字已经有人用了');
      me.name = name;
      return { playerId: me.id };
    }
    if (this.phase !== 'lobby') {
      // 游戏中：允许用同名重新认领掉线的座位（换了浏览器 / 清了缓存）
      const seat = this.players.find(p => p.name === name);
      if (seat && !ctx.online(seat.clientId)) {
        seat.clientId = clientId;
        this.addLog(seat.name + ' 重新连接了游戏');
        return { playerId: seat.id };
      }
      fail('游戏正在进行，暂时无法加入，可以先旁观');
    }
    if (this.players.length >= MAX_PLAYERS) fail('人数已满（最多 ' + MAX_PLAYERS + ' 人）');
    if (this.players.some(p => p.name === name)) fail('这个名字已经有人用了');
    const p = { id: newId(4), clientId: clientId, name: name, charId: null, hand: [], seen: [], eliminated: false, movedBySuggestion: false };
    this.players.push(p);
    if (!this.hostId) this.hostId = p.id;
    this.addLog(name + ' 加入了游戏');
    return { playerId: p.id };
  }

  a_leave(me) {
    if (!me) fail('你还没有加入');
    if (this.phase !== 'lobby') fail('游戏进行中不能退出');
    this.removePlayer(me);
    this.addLog(me.name + ' 离开了');
  }

  a_kick(me, a) {
    this.requireHost(me);
    if (this.phase !== 'lobby') fail('只能在大厅里移除玩家');
    const t = this.player(a.playerId);
    if (!t || t === me) fail('不能移除这个玩家');
    this.removePlayer(t);
    this.addLog(t.name + ' 被房主移出了游戏');
  }

  removePlayer(p) {
    this.players = this.players.filter(x => x !== p);
    if (this.hostId === p.id) this.hostId = this.players.length ? this.players[0].id : null;
  }

  a_pickChar(me, a) {
    if (!me) fail('你还没有加入');
    if (this.phase !== 'lobby') fail('游戏已经开始');
    if (a.charId === null || a.charId === me.charId) { me.charId = null; return; }
    if (!D.SUSPECTS.some(s => s.id === a.charId)) fail('没有这个角色');
    const owner = this.playerByChar(a.charId);
    if (owner && owner !== me) fail('这个角色已经被 ' + owner.name + ' 选了');
    me.charId = a.charId;
  }

  requireHost(me) {
    if (!me || me.id !== this.hostId) fail('只有房主可以这样做');
  }

  a_start(me) {
    this.requireHost(me);
    if (this.phase === 'playing') fail('游戏已经开始');
    if (this.players.length < MIN_PLAYERS) fail('至少需要 ' + MIN_PLAYERS + ' 名玩家');

    // 没选角色的随机分配
    const free = shuffle(D.SUSPECTS.map(s => s.id).filter(id => !this.playerByChar(id)));
    this.players.forEach(p => { if (!p.charId) p.charId = free.pop(); });

    const solution = {
      suspect: D.SUSPECTS[randInt(D.SUSPECTS.length)].id,
      weapon: D.WEAPONS[randInt(D.WEAPONS.length)].id,
      room: D.ROOMS[randInt(D.ROOMS.length)].id
    };
    const rest = shuffle(
      D.SUSPECTS.map(c => c.id).concat(D.WEAPONS.map(c => c.id), D.ROOMS.map(c => c.id))
        .filter(id => id !== solution.suspect && id !== solution.weapon && id !== solution.room)
    );

    const order = this.players.map(p => p.id);
    const first = randInt(order.length);
    this.players.forEach(p => { p.hand = []; p.seen = []; p.eliminated = false; p.movedBySuggestion = false; });
    rest.forEach((card, i) => this.player(order[(first + i) % order.length]).hand.push(card));

    const positions = {};
    D.SUSPECTS.forEach(s => { positions[s.id] = { x: s.start[0], y: s.start[1] }; });
    const weapons = {};
    const rooms = shuffle(D.ROOMS.map(r => r.id));
    D.WEAPONS.forEach((w, i) => { weapons[w.id] = rooms[i]; });

    this.g = {
      id: newId(6),
      order: order,
      turnIdx: first,
      turn: order[first],
      step: 'start',
      dice: null,
      reachable: null,
      startRoom: null,
      suggestion: null,
      solution: solution,
      positions: positions,
      weapons: weapons,
      winner: null,
      overReason: null,
      lastMove: null,
      moveSeq: 0,
      turnNo: 1,
      history: [] // 每次推理的公开结果，用于自动笔记
    };
    this.phase = 'playing';
    this.addLog('🔍 案件开始！山庄主人在雨夜遇害。凶手、凶器、案发地点的三张牌已经封进档案袋。', { kind: 'start' });
    this.addLog('第 1 回合：' + this.pname(this.player(order[first])) + ' 先行动', { kind: 'turn' });
  }

  a_backToLobby(me) {
    this.requireHost(me);
    if (this.phase === 'lobby') return;
    this.phase = 'lobby';
    this.g = null;
    this.players.forEach(p => { p.hand = []; p.seen = []; p.eliminated = false; p.movedBySuggestion = false; });
    this.addLog('房主把大家带回了大厅');
  }

  /* ---------- 回合 ---------- */
  requireTurn(me, steps) {
    if (this.phase !== 'playing') fail('游戏没有在进行');
    if (!me || me.id !== this.g.turn) fail('还没轮到你');
    if (steps && steps.indexOf(this.g.step) < 0) fail('现在不能这样做');
  }
  posOf(charId) { return this.g.positions[charId]; }

  a_roll(me) {
    this.requireTurn(me, ['start']);
    const g = this.g;
    const d1 = randInt(6) + 1, d2 = randInt(6) + 1;
    g.dice = [d1, d2];
    const pos = this.posOf(me.charId);
    g.startRoom = pos.room || null;
    g.reachable = this.computeReachable(me.charId, d1 + d2, g.startRoom);
    g.step = 'move';
    this.addLog(this.pname(me) + ' 掷出了 🎲' + d1+ ' + 🎲' + d2 + ' = ' + (d1 + d2), { kind: 'roll' });
  }

  // BFS：最多走 steps 步；进房间消耗 1 步并结束移动；走廊格子不能和别人重叠
  computeReachable(charId, steps, startRoom) {
    const g = this.g;
    const occupied = {};
    Object.keys(g.positions).forEach(cid => {
      const p = g.positions[cid];
      if (cid !== charId && !p.room) occupied[p.x + ',' + p.y] = true;
    });
    const from = g.positions[charId];
    const dist = {};
    const parent = {};
    const result = {};
    const queue = [];
    const startKey = posKey(from);
    if (from.room) {
      D.roomById[from.room].doors.forEach(d => {
        const k = d[0] + ',' + d[1];
        if (!occupied[k] && dist[k] === undefined) { dist[k] = 1; parent[k] = startKey; queue.push(k); }
      });
    } else {
      dist[startKey] = 0;
      queue.push(startKey);
    }
    while (queue.length) {
      const k = queue.shift();
      const d = dist[k];
      if (d >= 1) result[k] = { d: d, from: parent[k] };
      (D.doorIndex[k] || []).forEach(roomId => {
        if (roomId === startRoom) return;
        const rk = 'room:' + roomId;
        if (d + 1 <= steps && !result[rk]) result[rk] = { d: d + 1, from: k };
      });
      if (d >= steps) continue;
      const p = keyToPos(k);
      [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(o => {
        const nx = p.x + o[0], ny = p.y + o[1];
        const nk = nx + ',' + ny;
        if (!D.isCorridor(nx, ny) || occupied[nk] || dist[nk] !== undefined) return;
        dist[nk] = d + 1;
        parent[nk] = k;
        queue.push(nk);
      });
    }
    return result;
  }

  pathTo(key) {
    const g = this.g;
    const path = [key];
    let cur = g.reachable[key];
    let guard = 0;
    while (cur && cur.from && guard++ < 100) {
      path.unshift(cur.from);
      cur = g.reachable[cur.from];
    }
    const startKey = posKey(g.positions[this.player(g.turn).charId]);
    if (path[0] !== startKey) path.unshift(startKey);
    return path;
  }

  a_move(me, a) {
    this.requireTurn(me, ['move']);
    const g = this.g;
    const key = String(a.target || '');
    if (!g.reachable || !g.reachable[key]) fail('走不到那里');
    const path = this.pathTo(key);
    const to = keyToPos(key);
    g.positions[me.charId] = to;
    g.lastMove = { seq: ++g.moveSeq, charId: me.charId, path: path, kind: 'walk' };
    g.reachable = null;
    if (to.room) {
      g.step = 'suggest';
      this.addLog(this.pname(me) + ' 走进了 ' + D.roomById[to.room].emoji + D.roomById[to.room].name, { kind: 'move' });
    } else {
      g.step = 'post';
    }
  }

  a_tunnel(me) {
    this.requireTurn(me, ['start']);
    const g = this.g;
    const pos = this.posOf(me.charId);
    const room = pos.room && D.roomById[pos.room];
    if (!room || !room.tunnel) fail('这里没有地道');
    g.startRoom = room.id;
    g.positions[me.charId] = { room: room.tunnel };
    g.lastMove = { seq: ++g.moveSeq, charId: me.charId, path: [posKey(pos), 'room:' + room.tunnel], kind: 'tunnel' };
    g.step = 'suggest';
    const to = D.roomById[room.tunnel];
    this.addLog(this.pname(me) + ' 钻进地道，从' + room.name + '来到了 ' + to.emoji + to.name, { kind: 'move' });
  }

  a_stay(me) {
    this.requireTurn(me, ['start']);
    const pos = this.posOf(me.charId);
    if (!pos.room || !me.movedBySuggestion) fail('只有被别人的推理带进房间时，才能留在原地推理');
    this.g.step = 'suggest';
  }

  a_suggest(me, a) {
    this.requireTurn(me, ['suggest']);
    const g = this.g;
    const pos = this.posOf(me.charId);
    if (!pos.room) fail('必须在房间里才能推理');
    if (!D.SUSPECTS.some(s => s.id === a.suspect)) fail('请选择嫌疑人');
    if (!D.WEAPONS.some(w => w.id === a.weapon)) fail('请选择凶器');
    const room = pos.room;

    // 把被点名的嫌疑人和凶器带到这个房间
    const sp = g.positions[a.suspect];
    if (!(sp.room === room)) {
      g.positions[a.suspect] = { room: room };
      g.lastMove = { seq: ++g.moveSeq, charId: a.suspect, path: [posKey(sp), 'room:' + room], kind: 'summon' };
      const summoned = this.playerByChar(a.suspect);
      if (summoned && summoned !== me) summoned.movedBySuggestion = true;
    }
    g.weapons[a.weapon] = room;

    g.suggestion = { by: me.id, suspect: a.suspect, weapon: a.weapon, room: room, waitingFor: null, passed: [], shownBy: null, shownCard: null, noOne: false };
    this.addLog(this.pname(me) + ' 推理：凶手是' + cardName(a.suspect) + '，在' + cardName(room) + '，用' + cardName(a.weapon), { kind: 'suggest' });
    this.runDisprove();
  }

  runDisprove() {
    const g = this.g;
    const s = g.suggestion;
    const cards = [s.suspect, s.weapon, s.room];
    const idx = g.order.indexOf(s.by);
    for (let i = 1; i < g.order.length; i++) {
      const p = this.player(g.order[(idx + i) % g.order.length]);
      if (!p) continue;
      const matches = p.hand.filter(c => cards.indexOf(c) >= 0);
      if (matches.length) {
        s.waitingFor = p.id;
        g.step = 'disprove';
        return;
      }
      s.passed.push(p.id);
      this.addLog(this.pname(p) + ' 无法反驳', { kind: 'pass' });
    }
    s.noOne = true;
    g.step = 'post';
    this.recordHistory();
    this.addLog('😮 没有任何人能反驳这个推理！', { kind: 'noone' });
  }

  matchesFor(p) {
    const s = this.g && this.g.suggestion;
    if (!s || !p) return [];
    return p.hand.filter(c => c === s.suspect || c === s.weapon || c === s.room);
  }

  a_show(me, a) {
    if (this.phase !== 'playing') fail('游戏没有在进行');
    const g = this.g;
    const s = g.suggestion;
    if (g.step !== 'disprove' || !s || !me || s.waitingFor !== me.id) fail('现在不需要你出示');
    this.doShow(me, a.card);
  }

  doShow(p, card) {
    const g = this.g;
    const s = g.suggestion;
    if (this.matchesFor(p).indexOf(card) < 0) fail('只能出示和推理相关的牌');
    const by = this.player(s.by);
    s.shownBy = p.id;
    s.shownCard = card;
    s.waitingFor = null;
    by.seen.push({ card: card, from: p.id, turnNo: g.turnNo });
    this.addLog(this.pname(p) + ' 向 ' + this.pname(by) + ' 出示了一张牌', { kind: 'shown' });
    this.addLog(this.pname(p) + ' 向你出示了' + cardName(card), { kind: 'private-shown', to: [by.id], card: card, from: p.id });
    this.addLog('你向 ' + this.pname(by) + ' 出示了' + cardName(card), { kind: 'private', to: [p.id], card: card });
    g.step = 'post';
    this.recordHistory();
  }

  recordHistory() {
    const g = this.g;
    const s = g.suggestion;
    g.history.push({ turnNo: g.turnNo, by: s.by, suspect: s.suspect, weapon: s.weapon, room: s.room, passed: s.passed.slice(), shownBy: s.shownBy, shownCard: s.shownCard, noOne: s.noOne });
  }

  a_skipSuggest(me) {
    this.requireTurn(me, ['suggest']);
    this.g.step = 'post';
  }

  a_accuse(me, a) {
    this.requireTurn(me, ['start', 'move', 'suggest', 'post']);
    const g = this.g;
    if (!D.SUSPECTS.some(s => s.id === a.suspect) || !D.WEAPONS.some(w => w.id === a.weapon) || !D.roomById[a.room]) fail('请把指控的三项都选好');
    const sol = g.solution;
    this.addLog('⚖️ ' + this.pname(me) + ' 发起指控：凶手是' + cardName(a.suspect) + '，在' + cardName(a.room) + '，用' + cardName(a.weapon), { kind: 'accuse' });
    if (a.suspect === sol.suspect && a.weapon === sol.weapon && a.room === sol.room) {
      g.winner = me.id;
      g.overReason = 'solved';
      g.reachable = null;
      this.phase = 'over';
      this.addLog('🎉 指控正确！' + this.pname(me) + ' 破解了案件！', { kind: 'win' });
      return { correct: true };
    }
    me.eliminated = true;
    this.addLog('❌ 指控错误！' + this.pname(me) + ' 出局（仍需要帮别人反驳）', { kind: 'wrong' });
    this.addLog('档案袋里的真相是：' + cardName(sol.suspect) + ' 在' + cardName(sol.room) + ' 用' + cardName(sol.weapon) + '。请保密！', { kind: 'private-solution', to: [me.id] });
    const active = this.activePlayers();
    if (active.length <= 1) {
      g.winner = active.length ? active[0].id : null;
      g.overReason = 'last';
      this.phase = 'over';
      if (active.length) this.addLog('🏆 其他人都出局了，' + this.pname(active[0]) + ' 获胜！', { kind: 'win' });
      return { correct: false };
    }
    this.nextTurn();
    return { correct: false };
  }

  a_endTurn(me) {
    this.requireTurn(me, ['start', 'move', 'suggest', 'post']);
    this.nextTurn();
  }

  nextTurn() {
    const g = this.g;
    const cur = this.player(g.turn);
    if (cur) cur.movedBySuggestion = false;
    const n = g.order.length;
    for (let i = 1; i <= n; i++) {
      const idx = (g.turnIdx + i) % n;
      const p = this.player(g.order[idx]);
      if (p && !p.eliminated) {
        g.turnIdx = idx;
        g.turn = p.id;
        break;
      }
    }
    g.step = 'start';
    g.dice = null;
    g.reachable = null;
    g.startRoom = null;
    g.suggestion = null;
    g.turnNo++;
    this.addLog('第 ' + g.turnNo + ' 回合：轮到 ' + this.pname(this.player(g.turn)), { kind: 'turn' });
  }

  /* ---------- 房主救场：处理掉线玩家 ---------- */
  a_hostAutoShow(me) {
    this.requireHost(me);
    const g = this.g;
    if (this.phase !== 'playing' || g.step !== 'disprove') fail('现在没有人需要出示');
    const p = this.player(g.suggestion.waitingFor);
    const m = this.matchesFor(p);
    this.doShow(p, m[randInt(m.length)]);
    this.addLog('（房主替 ' + p.name + ' 自动出示了一张牌）');
  }

  a_hostSkipTurn(me) {
    this.requireHost(me);
    if (this.phase !== 'playing') fail('游戏没有在进行');
    if (this.g.step === 'disprove') fail('请先处理出示环节');
    this.addLog('（房主跳过了 ' + this.player(this.g.turn).name + ' 的回合）');
    this.nextTurn();
  }

  /* ---------- 视图：每个玩家只看到自己该看到的 ---------- */
  viewFor(clientId, online, deviceStats) {
    const me = this.playerByClient(clientId);
    const g = this.g;
    const view = {
      v: this.version,
      phase: this.phase,
      hostId: this.hostId,
      you: me ? {
        id: me.id, name: me.name, charId: me.charId, isHost: me.id === this.hostId,
        hand: me.hand, seen: me.seen, eliminated: me.eliminated
      } : null,
      players: this.players.map(p => ({
        id: p.id, name: p.name, charId: p.charId, online: online(p.clientId),
        eliminated: p.eliminated, handCount: p.hand.length
      })),
      devices: deviceStats,
      log: this.log.filter(e => !e.to || (me && e.to.indexOf(me.id) >= 0)).slice(-150),
      game: null
    };
    if (g) {
      const s = g.suggestion;
      const isTurn = me && me.id === g.turn;
      view.game = {
        id: g.id,
        order: g.order,
        turn: g.turn,
        turnNo: g.turnNo,
        step: g.step,
        dice: g.dice,
        positions: g.positions,
        weapons: g.weapons,
        lastMove: g.lastMove,
        startRoom: g.startRoom,
        reachable: isTurn && g.step === 'move' && g.reachable ? Object.keys(g.reachable) : null,
        canStay: !!(isTurn && g.step === 'start' && me.movedBySuggestion && g.positions[me.charId].room),
        suggestion: s ? {
          by: s.by, suspect: s.suspect, weapon: s.weapon, room: s.room,
          waitingFor: s.waitingFor, passed: s.passed, shownBy: s.shownBy, noOne: s.noOne,
          shownCard: me && (me.id === s.by || me.id === s.shownBy) ? s.shownCard : null
        } : null,
        mustShow: s && me && s.waitingFor === me.id && g.step === 'disprove' ? this.matchesFor(me) : null,
        history: (g.history || []).map(h => ({
          turnNo: h.turnNo, by: h.by, suspect: h.suspect, weapon: h.weapon, room: h.room,
          passed: h.passed, shownBy: h.shownBy, noOne: h.noOne,
          shownCard: me && (me.id === h.by || me.id === h.shownBy) ? h.shownCard : null
        })),
        winner: g.winner,
        overReason: g.overReason,
        solution: this.phase === 'over' ? g.solution : null,
        hands: this.phase === 'over' ? this.players.reduce((acc, p) => { acc[p.id] = p.hand; return acc; }, {}) : null
      };
    }
    return view;
  }
}

return { Game: Game, GameError: GameError, MAX_PLAYERS: MAX_PLAYERS, MIN_PLAYERS: MIN_PLAYERS };
});
