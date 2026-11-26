'use strict';
/*
 * 规则测试 + 端到端测试
 *   node test/run-tests.js
 */
const assert = require('assert');
const path = require('path');
const http = require('http');
const os = require('os');
const fs = require('fs');
const { spawn } = require('child_process');
const D = require('../public/shared/data');
const { Game, GameError } = require('../public/shared/game');

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error('  ✗ ' + name + '\n    ' + (e.stack || e)); process.exitCode = 1; }
}
function throwsGame(fn, re) {
  try { fn(); } catch (e) {
    assert(e instanceof GameError, '应该是 GameError: ' + e);
    if (re) assert(re.test(e.message), '错误信息不符: ' + e.message);
    return;
  }
  assert.fail('应该抛出错误');
}
const ON = { online: () => true };
function newLobby(n) {
  const g = new Game();
  for (let i = 0; i < n; i++) g.act('client' + i + 'xxxx', { type: 'join', name: 'P' + i }, ON);
  return g;
}
function cidOf(g, pid) { return g.player(pid).clientId; }

console.log('棋盘');
test('棋盘数据自检通过', () => assert.deepStrictEqual(D.validate(), []));
test('9 个房间、8 个嫌疑人、8 件凶器，每个嫌疑人起点不同', () => {
  assert.strictEqual(D.ROOMS.length, 9); assert.strictEqual(D.SUSPECTS.length, 8); assert.strictEqual(D.WEAPONS.length, 8);
  assert.strictEqual(new Set(D.SUSPECTS.map(s => s.start.join(','))).size, 8);
  assert.strictEqual(new Set(D.SUSPECTS.map(s => s.color)).size, 8);
});
test('每条地道两端都是房间并互通', () => {
  D.TUNNELS.forEach(t => {
    assert.strictEqual(D.roomById[t[0]].tunnel, t[1]);
    assert.strictEqual(D.roomById[t[1]].tunnel, t[0]);
  });
});
test('所有走廊格子互相连通（不会有死区）', () => {
  const cells = [];
  for (let y = 0; y < D.H; y++) for (let x = 0; x < D.W; x++) if (D.isCorridor(x, y)) cells.push(x + ',' + y);
  const seen = new Set([cells[0]]);
  const q = [cells[0]];
  while (q.length) {
    const [x, y] = q.shift().split(',').map(Number);
    [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(([dx, dy]) => {
      const k = (x + dx) + ',' + (y + dy);
      if (D.isCorridor(x + dx, y + dy) && !seen.has(k)) { seen.add(k); q.push(k); }
    });
  }
  assert.strictEqual(seen.size, cells.length);
});

console.log('大厅');
test('加入、重名、第一个人是房主', () => {
  const g = newLobby(3);
  assert.strictEqual(g.players.length, 3);
  assert.strictEqual(g.hostId, g.players[0].id);
  throwsGame(() => g.act('anotherclient1', { type: 'join', name: 'P1' }, ON), /已经有人/);
  throwsGame(() => g.act('anotherclient2', { type: 'join', name: '   ' }, ON), /用户名/);
});
test('最多 8 人', () => {
  const g = newLobby(8);
  assert.strictEqual(g.players.length, 8);
  throwsGame(() => g.act('client9xxxxx', { type: 'join', name: 'X' }, ON), /已满/);
});
test('角色不能重复选择', () => {
  const g = newLobby(2);
  g.act('client0xxxx', { type: 'pickChar', charId: 'hawk' });
  throwsGame(() => g.act('client1xxxx', { type: 'pickChar', charId: 'hawk' }), /已经被/);
  g.act('client0xxxx', { type: 'pickChar', charId: 'hawk' }); // 再点一次取消
  assert.strictEqual(g.players[0].charId, null);
});
test('只有房主能开始；少于 2 人不能开始', () => {
  const g1 = newLobby(1);
  throwsGame(() => g1.act('client0xxxx', { type: 'start' }), /至少/);
  const g = newLobby(3);
  throwsGame(() => g.act('client1xxxx', { type: 'start' }), /房主/);
  g.act('client0xxxx', { type: 'start' });
  assert.strictEqual(g.phase, 'playing');
});
test('房主离开后自动移交', () => {
  const g = newLobby(3);
  g.act('client0xxxx', { type: 'leave' });
  assert.strictEqual(g.hostId, g.players[0].id);
  assert.strictEqual(g.players[0].name, 'P1');
});

console.log('发牌');
test('发牌：22 张不重复，答案不在任何人手里，人数 2~8 都正确', () => {
  for (let n = 2; n <= 8; n++) {
    for (let k = 0; k < 30; k++) {
      const g = newLobby(n);
      g.act('client0xxxx', { type: 'start' });
      const all = [].concat.apply([], g.players.map(p => p.hand));
      assert.strictEqual(all.length, 22);
      assert.strictEqual(new Set(all).size, 22);
      const sol = g.g.solution;
      [sol.suspect, sol.weapon, sol.room].forEach(c => assert(all.indexOf(c) < 0));
      const counts = g.players.map(p => p.hand.length);
      assert(Math.max.apply(null, counts) - Math.min.apply(null, counts) <= 1);
      assert(g.players.every(p => p.charId), '每人都有角色');
      assert.strictEqual(new Set(g.players.map(p => p.charId)).size, n);
      assert.strictEqual(new Set(Object.values(g.g.weapons)).size, 8, '凶器分在 8 个不同房间');
    }
  }
});

console.log('移动');
function playing(n) {
  const g = newLobby(n || 3);
  g.act('client0xxxx', { type: 'start' });
  return g;
}
function turnCid(g) { return cidOf(g, g.g.turn); }
test('掷骰子后只能走到可达位置，步数不超过点数', () => {
  for (let k = 0; k < 50; k++) {
    const g = playing(3);
    const cid = turnCid(g);
    g.act(cid, { type: 'roll' });
    const steps = g.g.dice[0] + g.g.dice[1];
    const keys = Object.keys(g.g.reachable);
    assert(keys.length > 0);
    keys.forEach(key => assert(g.g.reachable[key].d <= steps));
    throwsGame(() => g.act(cid, { type: 'move', target: '7,7' === keys[0] ? '0,0' : '0,0' }), /走不到/);
    const target = keys[Math.floor(Math.random() * keys.length)];
    g.act(cid, { type: 'move', target: target });
    const pos = g.g.positions[g.player(g.g.turn).charId];
    assert.strictEqual(pos.room ? 'room:' + pos.room : pos.x + ',' + pos.y, target);
    // 路径每一步都相邻
    const path = g.g.lastMove.path;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i];
      if (a.indexOf('room:') === 0 || b.indexOf('room:') === 0) continue;
      const [ax, ay] = a.split(',').map(Number), [bx, by] = b.split(',').map(Number);
      assert.strictEqual(Math.abs(ax - bx) + Math.abs(ay - by), 1, '路径不连续 ' + path.join(' '));
    }
    assert(path.length - 1 <= steps, '路径长度超过点数');
  }
});
test('走廊格子被占时不能经过或停留', () => {
  const g = playing(2);
  const me = g.player(g.g.turn);
  // 把自己放在 (6,1)，把别人堵在 (6,2)(7,1)
  g.g.positions[me.charId] = { x: 6, y: 0 };
  const others = D.SUSPECTS.map(s => s.id).filter(id => id !== me.charId);
  g.g.positions[others[0]] = { x: 6, y: 1 };
  g.g.positions[others[1]] = { x: 7, y: 1 };
  const r = g.computeReachable(me.charId, 12, null);
  assert.deepStrictEqual(Object.keys(r), [], '被堵死应该无路可走');
});
test('进房间消耗 1 步；不能回到本回合出发的房间', () => {
  const g = playing(2);
  const me = g.player(g.g.turn);
  g.g.positions[me.charId] = { x: 6, y: 2 }; // 天文台门口
  let r = g.computeReachable(me.charId, 1, null);
  assert(r['room:observatory'] && r['room:observatory'].d === 1);
  g.g.positions[me.charId] = { room: 'observatory' };
  r = g.computeReachable(me.charId, 12, 'observatory');
  assert(!r['room:observatory']);
  assert(r['6,2'] && r['6,2'].d === 1);
});
test('地道：直接到对面房间并可以推理', () => {
  const g = playing(2);
  const me = g.player(g.g.turn);
  g.g.positions[me.charId] = { room: 'observatory' };
  g.act(me.clientId, { type: 'tunnel' });
  assert.deepStrictEqual(g.g.positions[me.charId], { room: 'cellar' });
  assert.strictEqual(g.g.step, 'suggest');
});
test('没有地道的房间不能钻地道；不在自己回合不能操作', () => {
  const g = playing(2);
  const me = g.player(g.g.turn);
  const other = g.players.find(p => p !== me);
  g.g.positions[me.charId] = { room: 'gallery' };
  throwsGame(() => g.act(me.clientId, { type: 'tunnel' }), /没有地道/);
  throwsGame(() => g.act(other.clientId, { type: 'roll' }), /还没轮到/);
});

console.log('推理与反驳');
test('反驳按座位顺序；第一个有牌的人出示；只有推理者看到牌', () => {
  const g = playing(4);
  const order = g.g.order;
  const me = g.player(g.g.turn);
  const idx = order.indexOf(me.id);
  const p1 = g.player(order[(idx + 1) % 4]), p2 = g.player(order[(idx + 2) % 4]), p3 = g.player(order[(idx + 3) % 4]);
  // 手动配牌：下家没有，下下家有两张
  me.hand = ['linman']; p1.hand = ['hawk']; p2.hand = ['icepick', 'gallery']; p3.hand = ['bow'];
  g.g.positions[me.charId] = { room: 'gallery' };
  g.g.step = 'suggest';
  g.act(me.clientId, { type: 'suggest', suspect: 'suyao', weapon: 'icepick' });
  assert.strictEqual(g.g.step, 'disprove');
  assert.strictEqual(g.g.suggestion.waitingFor, p2.id);
  assert.deepStrictEqual(g.g.suggestion.passed, [p1.id]);
  assert.deepStrictEqual(g.g.positions.suyao, { room: 'gallery' }, '嫌疑人被带到房间');
  assert.strictEqual(g.g.weapons.icepick, 'gallery', '凶器被带到房间');
  // 视图：p2 看到要出示的选项，其他人看不到
  const v2 = g.viewFor(p2.clientId, () => true, {});
  assert.deepStrictEqual(v2.game.mustShow.sort(), ['gallery', 'icepick']);
  assert.strictEqual(g.viewFor(p3.clientId, () => true, {}).game.mustShow, null);
  throwsGame(() => g.act(p3.clientId, { type: 'show', card: 'bow' }), /不需要/);
  throwsGame(() => g.act(p2.clientId, { type: 'show', card: 'linman' }), /相关/);
  g.act(p2.clientId, { type: 'show', card: 'icepick' });
  assert.strictEqual(g.g.step, 'post');
  const vMe = g.viewFor(me.clientId, () => true, {});
  const vP3 = g.viewFor(p3.clientId, () => true, {});
  assert.strictEqual(vMe.game.suggestion.shownCard, 'icepick');
  assert.strictEqual(vP3.game.suggestion.shownCard, null, '旁人看不到出示的牌');
  assert(vP3.log.every(e => !e.to && !e.card), '旁人看不到私密日志');
  assert(vMe.log.some(e => e.kind === 'private-shown' && e.card === 'icepick'), '推理者收到私密日志');
  assert.deepStrictEqual(me.seen.map(s => s.card), ['icepick']);
  assert.strictEqual(vMe.game.history[0].shownCard, 'icepick');
  assert.strictEqual(vP3.game.history[0].shownCard, null);
});
test('没人能反驳', () => {
  const g = playing(3);
  const me = g.player(g.g.turn);
  g.players.forEach(p => { p.hand = p === me ? ['statue'] : ['bow']; });
  g.g.positions[me.charId] = { room: 'lab' };
  g.g.step = 'suggest';
  g.act(me.clientId, { type: 'suggest', suspect: 'tang', weapon: 'scarf' });
  assert.strictEqual(g.g.suggestion.noOne, true);
  assert.strictEqual(g.g.step, 'post');
  assert.strictEqual(g.g.suggestion.passed.length, 2);
});
test('被推理带进房间的玩家，下回合可以留下推理', () => {
  const g = playing(2);
  const me = g.player(g.g.turn);
  const other = g.players.find(p => p !== me);
  g.g.positions[me.charId] = { room: 'theater' };
  g.g.step = 'suggest';
  g.act(me.clientId, { type: 'suggest', suspect: other.charId, weapon: 'scarf' });
  assert.strictEqual(other.movedBySuggestion, true);
  if (g.g.step === 'disprove') g.act(other.clientId, { type: 'show', card: g.matchesFor(other)[0] });
  g.act(me.clientId, { type: 'endTurn' });
  assert.strictEqual(g.g.turn, other.id);
  assert.strictEqual(g.viewFor(other.clientId, () => true, {}).game.canStay, true);
  g.act(other.clientId, { type: 'stay' });
  assert.strictEqual(g.g.step, 'suggest');
  g.act(other.clientId, { type: 'skipSuggest' });
  g.act(other.clientId, { type: 'endTurn' });
  assert.strictEqual(other.movedBySuggestion, false);
});

console.log('指控');
test('指控正确 → 获胜，公布答案和所有手牌', () => {
  const g = playing(3);
  const me = g.player(g.g.turn);
  const s = g.g.solution;
  const other = g.players.find(p => p !== me);
  assert.strictEqual(g.viewFor(other.clientId, () => true, {}).game.solution, null, '进行中不泄露答案');
  const r = g.act(me.clientId, { type: 'accuse', suspect: s.suspect, weapon: s.weapon, room: s.room });
  assert.strictEqual(r.correct, true);
  assert.strictEqual(g.phase, 'over');
  const v = g.viewFor(other.clientId, () => true, {});
  assert.deepStrictEqual(v.game.solution, s);
  assert(v.game.hands[me.id].length > 0);
});
test('指控错误 → 出局、跳过回合但仍需反驳；只剩一人时获胜', () => {
  const g = playing(3);
  const order = g.g.order.slice();
  const me = g.player(g.g.turn);
  const s = g.g.solution;
  const wrongRoom = D.ROOMS.find(r => r.id !== s.room).id;
  g.act(me.clientId, { type: 'accuse', suspect: s.suspect, weapon: s.weapon, room: wrongRoom });
  assert.strictEqual(me.eliminated, true);
  assert.notStrictEqual(g.g.turn, me.id);
  assert(g.log.some(e => e.kind === 'private-solution' && e.to[0] === me.id));
  // 出局者仍在反驳顺序里
  const nxt = g.player(g.g.turn);
  me.hand = ['linman'];
  g.players.forEach(p => { if (p !== me) p.hand = ['bow']; });
  g.g.positions[nxt.charId] = { room: 'gallery' };
  g.g.step = 'suggest';
  g.act(nxt.clientId, { type: 'suggest', suspect: 'linman', weapon: 'scarf' });
  assert.strictEqual(g.g.suggestion.waitingFor, me.id, '出局者也要出示');
  g.act(me.clientId, { type: 'show', card: 'linman' });
  g.act(nxt.clientId, { type: 'endTurn' });
  // 出局者的回合被跳过
  assert.notStrictEqual(g.g.turn, me.id);
  const cur = g.player(g.g.turn);
  g.act(cur.clientId, { type: 'accuse', suspect: s.suspect, weapon: s.weapon, room: wrongRoom });
  assert.strictEqual(g.phase, 'over');
  assert.strictEqual(g.g.overReason, 'last');
  assert(g.g.winner && g.g.winner !== me.id && g.g.winner !== cur.id);
  void order;
});

console.log('其他');
test('游戏中同名可以重新认领掉线的座位，在线的不行', () => {
  const g = playing(3);
  const p1 = g.players[1];
  throwsGame(() => g.act('newphoneclient', { type: 'join', name: p1.name }, { online: () => true }), /正在进行/);
  g.act('newphoneclient', { type: 'join', name: p1.name }, { online: () => false });
  assert.strictEqual(p1.clientId, 'newphoneclient');
  throwsGame(() => g.act('strangerphone1', { type: 'join', name: '路人' }, { online: () => false }), /正在进行/);
});
test('房主替掉线玩家出示 / 跳过回合', () => {
  const g = playing(3);
  const host = g.player(g.hostId);
  const order = g.g.order;
  const me = g.player(g.g.turn);
  const idx = order.indexOf(me.id);
  const nxt = g.player(order[(idx + 1) % 3]);
  nxt.hand = ['hawk']; me.hand = []; g.player(order[(idx + 2) % 3]).hand = [];
  g.g.positions[me.charId] = { room: 'gallery' };
  g.g.step = 'suggest';
  g.act(me.clientId, { type: 'suggest', suspect: 'hawk', weapon: 'scarf' });
  g.act(host.clientId, { type: 'hostAutoShow' });
  assert.strictEqual(g.g.suggestion.shownCard, 'hawk');
  const t = g.g.turn;
  g.act(host.clientId, { type: 'hostSkipTurn' });
  assert.notStrictEqual(g.g.turn, t);
});
test('存档往返', () => {
  const g = playing(4);
  const g2 = Game.fromJSON(JSON.parse(JSON.stringify(g)));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(g2)), JSON.parse(JSON.stringify(g)));
  g2.act(cidOf(g2, g2.g.turn), { type: 'roll' });
});
test('回到大厅后可以再开一局', () => {
  const g = playing(3);
  g.act(g.player(g.hostId).clientId, { type: 'backToLobby' });
  assert.strictEqual(g.phase, 'lobby');
  assert(g.players.every(p => p.hand.length === 0));
  g.act(g.player(g.hostId).clientId, { type: 'start' });
  assert.strictEqual(g.phase, 'playing');
});

console.log('浏览器环境');
test('规则引擎在浏览器里（没有 Node crypto）也能发牌、对局（房间码模式的房主就是这样跑的）', () => {
  const vm = require('vm');
  const ctx = { crypto: require('crypto').webcrypto, console };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/shared/data.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/shared/game.js'), 'utf8'), ctx);
  const E = ctx.GameEngine;
  assert(E && E.Game && E.GameError, '浏览器全局 GameEngine 存在');
  for (let k = 0; k < 20; k++) {
    const g = new E.Game();
    ['a', 'b', 'c', 'd'].forEach(n => g.act('client-' + n + '-xxxx', { type: 'join', name: n }, ON));
    g.act('client-a-xxxx', { type: 'start' });
    const all = [].concat.apply([], g.players.map(p => p.hand));
    assert.strictEqual(new Set(all).size, 22);
    assert(/^[0-9a-f]{12}$/.test(g.g.id), '浏览器里生成的 id 格式正确');
    const cur = g.player(g.g.turn);
    g.act(cur.clientId, { type: 'roll' });
    assert(g.g.dice.every(d => d >= 1 && d <= 6));
    let caught = null;
    try { g.act(cur.clientId, { type: 'roll' }); } catch (e) { caught = e; }
    assert(caught instanceof E.GameError, '浏览器里也能区分规则错误');
  }
  // 骰子分布大致均匀（拒绝采样没有偏差）
  const counts = [0, 0, 0, 0, 0, 0];
  const g = new E.Game();
  g.act('client-a-xxxx', { type: 'join', name: 'a' }, ON);
  g.act('client-b-xxxx', { type: 'join', name: 'b' }, ON);
  g.act('client-a-xxxx', { type: 'start' });
  for (let i = 0; i < 6000; i++) {
    const p = g.player(g.g.turn);
    g.act(p.clientId, { type: 'roll' });
    counts[g.g.dice[0] - 1]++;
    g.act(p.clientId, { type: 'endTurn' });
  }
  counts.forEach(c => assert(c > 800 && c < 1200, '骰子分布异常 ' + counts));
});

console.log('8 人局');
test('8 人局：每人 2~3 张牌，8 个角色都分配到，新起点都能走出去', () => {
  const g = newLobby(8);
  g.act('client0xxxx', { type: 'start' });
  const counts = g.players.map(p => p.hand.length).sort();
  assert.deepStrictEqual(counts, [2, 2, 3, 3, 3, 3, 3, 3]);
  assert.strictEqual(new Set(g.players.map(p => p.charId)).size, 8);
  D.SUSPECTS.forEach(s => {
    const r = g.computeReachable(s.id, 2, null);
    assert(Object.keys(r).length > 0, s.name + ' 的起点被堵死了');
  });
});

console.log('随机对局（机器人乱玩 300 局，检查不会卡死或报错）');
test('300 局随机对局都能正常结束', () => {
  let turnsTotal = 0, solved = 0, last = 0;
  for (let k = 0; k < 300; k++) {
    const n = 2 + (k % 7);
    const g = playing(n);
    let guard = 0;
    while (g.phase === 'playing') {
      if (++guard > 5000) throw new Error('对局卡住了');
      const gg = g.g;
      if (gg.step === 'disprove') {
        const p = g.player(gg.suggestion.waitingFor);
        const m = g.matchesFor(p);
        assert(m.length > 0);
        g.act(p.clientId, { type: 'show', card: m[Math.floor(Math.random() * m.length)] });
        continue;
      }
      const me = g.player(gg.turn);
      assert(!me.eliminated, '出局者不应该有回合');
      const cid = me.clientId;
      const pos = gg.positions[me.charId];
      if (gg.step === 'start') {
        const r = Math.random();
        if (gg.turnNo > 60 && r < 0.15) {
          const s = gg.solution;
          const right = Math.random() < 0.5;
          g.act(cid, { type: 'accuse', suspect: s.suspect, weapon: s.weapon, room: right ? s.room : D.ROOMS.find(x => x.id !== s.room).id });
        } else if (pos.room && D.roomById[pos.room].tunnel && r < 0.3) g.act(cid, { type: 'tunnel' });
        else if (me.movedBySuggestion && pos.room && r < 0.5) g.act(cid, { type: 'stay' });
        else g.act(cid, { type: 'roll' });
      } else if (gg.step === 'move') {
        const keys = Object.keys(gg.reachable);
        if (!keys.length) { g.act(cid, { type: 'endTurn' }); continue; }
        const rooms = keys.filter(x => x.indexOf('room:') === 0);
        const pick = rooms.length && Math.random() < 0.8 ? rooms[Math.floor(Math.random() * rooms.length)] : keys[Math.floor(Math.random() * keys.length)];
        g.act(cid, { type: 'move', target: pick });
      } else if (gg.step === 'suggest') {
        g.act(cid, { type: 'suggest', suspect: D.SUSPECTS[Math.floor(Math.random() * D.SUSPECTS.length)].id, weapon: D.WEAPONS[Math.floor(Math.random() * D.WEAPONS.length)].id });
      } else if (gg.step === 'post') {
        g.act(cid, { type: 'endTurn' });
      }
      // 不变式：走廊格子不重叠
      const occ = {};
      Object.values(gg.positions).forEach(p => {
        if (p.room) return;
        const key = p.x + ',' + p.y;
        assert(!occ[key], '两个棋子站在同一格 ' + key);
        assert(D.isCorridor(p.x, p.y), '棋子在墙里 ' + key);
        occ[key] = 1;
      });
    }
    turnsTotal += g.g.turnNo;
    if (g.g.overReason === 'solved') solved++; else last++;
    // 结束视图正常
    g.players.forEach(p => g.viewFor(p.clientId, () => true, {}));
  }
  console.log('    平均 ' + (turnsTotal / 300).toFixed(1) + ' 回合；破案结束 ' + solved + ' 局，淘汰到只剩一人 ' + last + ' 局');
});

/* ---------- 端到端：真的起一个服务器，用 HTTP + SSE 模拟三台手机 ---------- */
async function e2e() {
  console.log('端到端（启动服务器，三台“手机”通过 HTTP/SSE 对局）');
  const port = 39000 + Math.floor(Math.random() * 500);
  const save = path.join(os.tmpdir(), 'mist-test-' + process.pid + '.json');
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), '--reset'], {
    env: Object.assign({}, process.env, { PORT: String(port), SAVE_FILE: save }), stdio: ['ignore', 'pipe', 'pipe']
  });
  let out = '';
  srv.stdout.on('data', d => { out += d; });
  srv.stderr.on('data', d => { out += d; });
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('服务器没启动: ' + out)), 5000);
    const iv = setInterval(() => { if (out.indexOf('已启动') >= 0) { clearInterval(iv); clearTimeout(t); res(); } }, 50);
  });

  const phones = ['phoneAAAAAAA1', 'phoneBBBBBBB2', 'phoneCCCCCCC3'].map(cid => ({ cid, state: null, req: null }));
  function listen(ph) {
    return new Promise(resolve => {
      ph.req = http.get({ host: '127.0.0.1', port, path: '/events?cid=' + ph.cid }, res => {
        assert.strictEqual(res.headers['content-type'].indexOf('text/event-stream'), 0);
        let buf = '';
        res.setEncoding('utf8');
        res.on('data', chunk => {
          buf += chunk;
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const block = buf.slice(0, i); buf = buf.slice(i + 2);
            const ev = (block.match(/^event: (.*)$/m) || [])[1];
            const data = (block.match(/^data: (.*)$/m) || [])[1];
            if (ev === 'state') { ph.state = JSON.parse(data); resolve(); }
          }
        });
      });
    });
  }
  function post(cid, action) {
    return new Promise((resolve, reject) => {
      const body = JSON.stringify({ cid, action });
      const req = http.request({ host: '127.0.0.1', port, path: '/api/action', method: 'POST', headers: { 'Content-Type': 'application/json' } }, res => {
        let b = ''; res.on('data', c => { b += c; }); res.on('end', () => resolve(JSON.parse(b)));
      });
      req.on('error', reject);
      req.end(body);
    });
  }
  const settle = () => new Promise(r => setTimeout(r, 120));
  function get(p) {
    return new Promise(resolve => http.get({ host: '127.0.0.1', port, path: p }, res => {
      let b = ''; res.on('data', c => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, body: b, type: res.headers['content-type'] }));
    }));
  }

  try {
    let r = await get('/');
    assert.strictEqual(r.status, 200); assert(r.body.indexOf('迷雾山庄') >= 0);
    r = await get('/shared/data.js'); assert.strictEqual(r.status, 200);
    r = await get('/../server.js'); assert.notStrictEqual(r.status, 200, '不能读到 public 以外的文件');
    r = await get('/%2e%2e/server.js'); assert.notStrictEqual(r.status, 200, '不能读到 public 以外的文件');
    console.log('  ✓ 静态文件 & 路径穿越防护'); passed++;

    await Promise.all(phones.map(listen));
    await settle();
    assert.strictEqual(phones[0].state.devices.connected, 3);
    assert.strictEqual(phones[0].state.devices.unjoined, 3);
    console.log('  ✓ 三台设备连上，大厅能看到“已连接未取名”'); passed++;

    assert((await post(phones[0].cid, { type: 'join', name: '小王' })).ok);
    assert((await post(phones[1].cid, { type: 'join', name: '小李' })).ok);
    assert((await post(phones[2].cid, { type: 'join', name: '小张' })).ok);
    assert.strictEqual((await post(phones[2].cid, { type: 'join', name: '小王' })).ok, false, '不能改成别人的名字');
    await settle();
    assert.strictEqual(phones[1].state.players.length, 3);
    assert(phones[1].state.players.every(p => p.online));
    assert.strictEqual(phones[0].state.you.isHost, true);
    assert.strictEqual(phones[0].state.devices.unjoined, 0);
    console.log('  ✓ 三人取名加入，所有人实时看到名单和在线状态'); passed++;

    const bad = await post(phones[1].cid, { type: 'start' });
    assert.strictEqual(bad.ok, false);
    assert((await post(phones[0].cid, { type: 'pickChar', charId: 'hawk' })).ok);
    assert((await post(phones[0].cid, { type: 'start' })).ok);
    await settle();
    phones.forEach(ph => {
      assert.strictEqual(ph.state.phase, 'playing');
      assert(ph.state.you.hand.length === 7 || ph.state.you.hand.length === 8, '3 人分 22 张：7 或 8 张');
      assert.strictEqual(ph.state.game.solution, null);
    });
    const hands = phones.map(ph => ph.state.you.hand);
    assert.strictEqual(new Set([].concat.apply([], hands)).size, 22);
    console.log('  ✓ 开局：每人收到自己的 7~8 张牌，看不到答案'); passed++;

    const turnId = phones[0].state.game.turn;
    const cur = phones.find(ph => ph.state.you.id === turnId);
    const others = phones.filter(ph => ph !== cur);
    assert.strictEqual((await post(others[0].cid, { type: 'roll' })).ok, false);
    assert((await post(cur.cid, { type: 'roll' })).ok);
    await settle();
    assert(Array.isArray(cur.state.game.reachable) && cur.state.game.reachable.length > 0);
    assert.strictEqual(others[0].state.game.reachable, null, '别人看不到你的可达位置');
    const target = cur.state.game.reachable[0];
    assert((await post(cur.cid, { type: 'move', target })).ok);
    await settle();
    assert.strictEqual(others[1].state.game.lastMove.path.slice(-1)[0], target, '其他人看到移动路径');
    console.log('  ✓ 掷骰子、选择位置、其他人实时看到移动'); passed++;

    // 断线重连：关掉一台的连接，大家看到离线；重新连上恢复
    const handBefore = others[1].state.you.hand.slice();
    others[1].req.destroy();
    await settle();
    assert.strictEqual(cur.state.players.find(p => p.id === others[1].state.you.id).online, false);
    await listen(others[1]);
    await settle();
    assert.strictEqual(cur.state.players.find(p => p.id === others[1].state.you.id).online, true);
    assert.deepStrictEqual(others[1].state.you.hand, handBefore, '重连后手牌还在');
    console.log('  ✓ 断线显示离线，重连后恢复身份和手牌'); passed++;
  } finally {
    phones.forEach(ph => ph.req && ph.req.destroy());
    srv.kill('SIGTERM');
    await new Promise(r => srv.on('exit', r));
    assert(fs.existsSync(save), '退出时写了存档');
    fs.unlinkSync(save);
  }
}

e2e().then(() => {
  console.log('\n' + (process.exitCode ? '有测试失败' : '全部通过') + '（' + passed + ' 项）');
}).catch(e => { console.error('  ✗ 端到端失败\n', e); process.exitCode = 1; });
