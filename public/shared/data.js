/*
 * 迷雾山庄 —— 共享数据（服务器和浏览器都会加载这个文件）
 * 棋盘、人物、凶器、房间全部是原创设定。
 */
(function (root) {
  'use strict';

  // 棋盘：22 x 22
  //  '.' 走廊   '#' 墙   字母 = 房间
  var MAP = [
    'AAAAAA.#BBBBBB#.CCCCCC', // 0
    'AAAAAA..BBBBBB..CCCCCC', // 1
    'AAAAAA..BBBBBB..CCCCCC', // 2
    'AAAAAA..BBBBBB..CCCCCC', // 3
    'AAAAAA..BBBBBB..CCCCCC', // 4
    '#.......BBBBBB.......#', // 5
    '......................', // 6
    '#....................#', // 7
    'DDDDD...EEEEEE...FFFFF', // 8
    'DDDDD...EEEEEE...FFFFF', // 9
    'DDDDD...EEEEEE...FFFFF', // 10
    'DDDDD...EEEEEE...FFFFF', // 11
    'DDDDD...EEEEEE...FFFFF', // 12
    'DDDDD...EEEEEE...FFFFF', // 13
    '#....................#', // 14
    '......................', // 15
    '#.......HHHHHH.......#', // 16
    'GGGGGG..HHHHHH..IIIIII', // 17
    'GGGGGG..HHHHHH..IIIIII', // 18
    'GGGGGG..HHHHHH..IIIIII', // 19
    'GGGGGG..HHHHHH..IIIIII', // 20
    'GGGGGG.#HHHHHH#.IIIIII'  // 21
  ];

  var SUSPECTS = [
    { id: 'linman',  name: '林曼', title: '过气影星',   emoji: '💃', color: '#e8590c', start: [6, 0] },
    { id: 'hawk',    name: '霍克', title: '退役船长',   emoji: '⚓', color: '#1c7ed6', start: [21, 6] },
    { id: 'suyao',   name: '苏遥', title: '落魄画家',   emoji: '🎨', color: '#2f9e44', start: [21, 15] },
    { id: 'zhou',    name: '周正', title: '家族律师',   emoji: '⚖️', color: '#868e96', start: [15, 21] },
    { id: 'tang',    name: '唐启', title: '天文学教授', emoji: '🔭', color: '#7048e8', start: [0, 15] },
    { id: 'afu',     name: '阿芙', title: '神秘灵媒',   emoji: '🔮', color: '#d6336c', start: [0, 6] },
    { id: 'guman',   name: '顾满', title: '见习记者',   emoji: '📷', color: '#b8860b', start: [15, 0] },
    { id: 'qinchuan', name: '秦川', title: '庄园园丁',  emoji: '🌿', color: '#8b5a2b', start: [6, 21] }
  ];

  var WEAPONS = [
    { id: 'teacup',  name: '毒茶杯', emoji: '🍵' },
    { id: 'icepick', name: '冰锥',   emoji: '🧊' },
    { id: 'bow',     name: '古董弩', emoji: '🏹' },
    { id: 'statue',  name: '铜像',   emoji: '🗿' },
    { id: 'scarf',   name: '丝巾',   emoji: '🧣' },
    { id: 'watch',   name: '怀表链', emoji: '⌚' },
    { id: 'shears',  name: '园艺剪', emoji: '✂️' },
    { id: 'syringe', name: '注射器', emoji: '💉' }
  ];

  // doors: 门外那一格走廊的坐标 [x, y]
  var ROOMS = [
    { id: 'observatory', letter: 'A', name: '天文台',   emoji: '🔭', color: '#364fc7', doors: [[6, 2], [3, 5]] },
    { id: 'gallery',     letter: 'B', name: '画廊',     emoji: '🖼️', color: '#9c36b5', doors: [[7, 3], [14, 3], [10, 6]] },
    { id: 'clocktower',  letter: 'C', name: '钟楼',     emoji: '🕰️', color: '#5c940d', doors: [[15, 2], [18, 5]] },
    { id: 'music',       letter: 'D', name: '琴房',     emoji: '🎹', color: '#c2255c', doors: [[3, 7], [5, 10], [2, 14]] },
    { id: 'atrium',      letter: 'E', name: '中庭花园', emoji: '⛲', color: '#2b8a3e', doors: [[10, 7], [7, 11], [14, 10], [11, 14]] },
    { id: 'tearoom',     letter: 'F', name: '茶室',     emoji: '🫖', color: '#e67700', doors: [[18, 7], [16, 11], [19, 14]] },
    { id: 'lab',         letter: 'G', name: '实验室',   emoji: '🧪', color: '#0c8599', doors: [[2, 16], [6, 19]] },
    { id: 'theater',     letter: 'H', name: '剧场',     emoji: '🎭', color: '#a61e4d', doors: [[7, 18], [11, 15], [14, 19]] },
    { id: 'cellar',      letter: 'I', name: '酒窖',     emoji: '🍷', color: '#862e9c', doors: [[19, 16], [15, 19]] }
  ];

  // 地道：两端互通
  var TUNNELS = [
    ['observatory', 'cellar'],
    ['clocktower', 'lab'],
    ['music', 'tearoom']
  ];

  var W = MAP[0].length;
  var H = MAP.length;

  // 计算每个房间的矩形范围
  ROOMS.forEach(function (room) {
    var minX = 99, minY = 99, maxX = -1, maxY = -1;
    for (var y = 0; y < H; y++) {
      for (var x = 0; x < W; x++) {
        if (MAP[y][x] === room.letter) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
    }
    room.rect = { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
    room.tunnel = null;
    TUNNELS.forEach(function (t) {
      if (t[0] === room.id) room.tunnel = t[1];
      if (t[1] === room.id) room.tunnel = t[0];
    });
  });

  var roomById = {};
  var roomByLetter = {};
  ROOMS.forEach(function (r) { roomById[r.id] = r; roomByLetter[r.letter] = r; });

  var cardById = {};
  SUSPECTS.forEach(function (c) { cardById[c.id] = { id: c.id, type: 'suspect', name: c.name, emoji: c.emoji, color: c.color }; });
  WEAPONS.forEach(function (c) { cardById[c.id] = { id: c.id, type: 'weapon', name: c.name, emoji: c.emoji, color: '#495057' }; });
  ROOMS.forEach(function (c) { cardById[c.id] = { id: c.id, type: 'room', name: c.name, emoji: c.emoji, color: c.color }; });

  function cellAt(x, y) {
    if (x < 0 || y < 0 || x >= W || y >= H) return '#';
    return MAP[y][x];
  }
  function isCorridor(x, y) { return cellAt(x, y) === '.'; }

  // 门外格子 -> 能进入的房间列表
  var doorIndex = {};
  ROOMS.forEach(function (r) {
    r.doors.forEach(function (d) {
      var k = d[0] + ',' + d[1];
      (doorIndex[k] = doorIndex[k] || []).push(r.id);
    });
  });

  // 启动时自检：门必须是走廊，并且紧挨房间
  function validate() {
    var errors = [];
    MAP.forEach(function (row, y) { if (row.length !== W) errors.push('第 ' + y + ' 行长度不是 ' + W); });
    ROOMS.forEach(function (r) {
      r.doors.forEach(function (d) {
        var x = d[0], y = d[1];
        if (!isCorridor(x, y)) errors.push(r.name + ' 的门 ' + d + ' 不在走廊上');
        var adj = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(function (o) { return cellAt(x + o[0], y + o[1]) === r.letter; });
        if (!adj) errors.push(r.name + ' 的门 ' + d + ' 不挨着房间');
      });
    });
    SUSPECTS.forEach(function (s) {
      if (!isCorridor(s.start[0], s.start[1])) errors.push(s.name + ' 的起点不在走廊上');
    });
    return errors;
  }

  var DATA = {
    GAME_NAME: '迷雾山庄',
    MAP: MAP, W: W, H: H,
    SUSPECTS: SUSPECTS, WEAPONS: WEAPONS, ROOMS: ROOMS, TUNNELS: TUNNELS,
    roomById: roomById, roomByLetter: roomByLetter, cardById: cardById,
    doorIndex: doorIndex,
    cellAt: cellAt, isCorridor: isCorridor, validate: validate
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = DATA;
  else root.GAME_DATA = DATA;
})(this);
