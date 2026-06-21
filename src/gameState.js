// src/gameState.js
//
// Authoritative snake-arena simulation. Fast-changing per-tick physics
// (positions, segment trails) live in memory for low latency. Anything a
// leaderboard, a rejoining client, or another server instance might need
// to read is mirrored into Valkey:
//   - room:{roomId}:players      (Hash)      playerId -> JSON summary
//   - room:{roomId}:leaderboard  (Sorted Set) playerId -> score
//   - room:{roomId}:food         (Hash)      foodId -> JSON {x,y,value,color}
//   - room:{roomId}:active       (Set)       playerIds currently connected

const { nanoid } = require('nanoid');

const WORLD_WIDTH = 3000;
const WORLD_HEIGHT = 3000;
const START_LENGTH = 6;
const SEGMENT_SPACING = 12;
const BASE_SPEED = 2.6;
const BOOST_SPEED = 4.4;
const SLOW_SPEED = 1.3;
const FOOD_COUNT_TARGET = 220;
const FOOD_VALUE = 1;
const PLAYER_RADIUS = 9;
const COLORS = ['#4DE8C7', '#FFD166', '#A78BFA', '#5FB0FF', '#FF8C5A', '#7CF29C'];

const rooms = new Map(); // roomId -> room object

function createRoom(roomId) {
  if (rooms.has(roomId)) return rooms.get(roomId);
  const room = {
    id: roomId,
    players: new Map(),
    food: new Map(),
    createdAt: Date.now(),
    width: WORLD_WIDTH,
    height: WORLD_HEIGHT
  };
  rooms.set(roomId, room);
  return room;
}

function getRoom(roomId) {
  return rooms.get(roomId);
}

function randomColor() {
  return COLORS[Math.floor(Math.random() * COLORS.length)];
}

function randomSpawnPoint() {
  const margin = 200;
  return {
    x: margin + Math.random() * (WORLD_WIDTH - margin * 2),
    y: margin + Math.random() * (WORLD_HEIGHT - margin * 2)
  };
}

function makePlayer(id, name) {
  const { x, y } = randomSpawnPoint();
  const angle = Math.random() * Math.PI * 2;
  const segments = [];
  for (let i = 0; i < START_LENGTH; i++) {
    segments.push({ x: x - Math.cos(angle) * i * SEGMENT_SPACING, y: y - Math.sin(angle) * i * SEGMENT_SPACING });
  }
  return {
    id,
    name: name.slice(0, 16) || 'Player',
    color: randomColor(),
    x,
    y,
    angle,
    targetAngle: angle,
    speed: BASE_SPEED,
    length: START_LENGTH,
    segments,
    score: 0,
    alive: true,
    boostUntil: 0,
    slowUntil: 0,
    respawnAt: 0
  };
}

function addPlayer(room, id, name) {
  const player = makePlayer(id, name);
  room.players.set(id, player);
  return player;
}

function removePlayer(room, id) {
  room.players.delete(id);
}

function spawnFoodIfNeeded(room) {
  while (room.food.size < FOOD_COUNT_TARGET) {
    const id = nanoid(8);
    room.food.set(id, {
      id,
      x: Math.random() * room.width,
      y: Math.random() * room.height,
      value: FOOD_VALUE,
      color: randomColor()
    });
  }
}

function dropFoodTrail(room, player) {
  // When a snake dies, scatter a portion of its body as food.
  const drops = Math.min(player.segments.length, 40);
  for (let i = 0; i < drops; i += 2) {
    const seg = player.segments[i];
    if (!seg) continue;
    const id = nanoid(8);
    room.food.set(id, { id, x: seg.x, y: seg.y, value: 2, color: player.color });
  }
}

function setTargetAngle(player, angle) {
  player.targetAngle = angle;
}

function setBoost(player, boosting) {
  player.boostUntil = boosting ? Date.now() + 200 : 0;
}

function applyQuizEffect(player, correct) {
  if (correct) {
    player.length += 6;
    player.score += 50;
    player.boostUntil = Date.now() + 2500;
  } else {
    player.length = Math.max(START_LENGTH, player.length - 4);
    player.score = Math.max(0, player.score - 10);
    player.slowUntil = Date.now() + 2500;
  }
}

function killPlayer(room, player) {
  player.alive = false;
  player.respawnAt = Date.now() + 2500;
  player.score = Math.max(0, Math.floor(player.score * 0.6));
  dropFoodTrail(room, player);
}

function respawnPlayer(player) {
  const { x, y } = randomSpawnPoint();
  const angle = Math.random() * Math.PI * 2;
  player.x = x;
  player.y = y;
  player.angle = angle;
  player.targetAngle = angle;
  player.length = START_LENGTH;
  player.segments = [];
  for (let i = 0; i < START_LENGTH; i++) {
    player.segments.push({ x: x - Math.cos(angle) * i * SEGMENT_SPACING, y: y - Math.sin(angle) * i * SEGMENT_SPACING });
  }
  player.alive = true;
  player.respawnAt = 0;
}

function shortestAngleDelta(from, to) {
  let delta = to - from;
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta < -Math.PI) delta += Math.PI * 2;
  return delta;
}

function tick(room) {
  const now = Date.now();
  spawnFoodIfNeeded(room);

  for (const player of room.players.values()) {
    if (!player.alive) {
      if (player.respawnAt && now >= player.respawnAt) respawnPlayer(player);
      continue;
    }

    // Steer gradually toward target angle for smooth turning.
    const delta = shortestAngleDelta(player.angle, player.targetAngle);
    player.angle += Math.max(-0.18, Math.min(0.18, delta));

    let speed = BASE_SPEED;
    if (player.boostUntil > now) speed = BOOST_SPEED;
    else if (player.slowUntil > now) speed = SLOW_SPEED;
    player.speed = speed;

    player.x += Math.cos(player.angle) * speed;
    player.y += Math.sin(player.angle) * speed;

    // Arena walls: dying at the edge keeps the "arena" stakes; the large
    // world plus camera-follow on the client is what gives the infinite-
    // canvas feel even though the world itself is bounded.
    if (player.x < 0 || player.x > room.width || player.y < 0 || player.y > room.height) {
      killPlayer(room, player);
      continue;
    }

    player.segments.unshift({ x: player.x, y: player.y });
    const desiredSegments = Math.max(START_LENGTH, Math.round(player.length));
    while (player.segments.length > desiredSegments * (SEGMENT_SPACING / 4)) {
      player.segments.pop();
    }

    // Food collisions
    for (const [foodId, food] of room.food) {
      const dx = food.x - player.x;
      const dy = food.y - player.y;
      if (dx * dx + dy * dy < (PLAYER_RADIUS + 6) * (PLAYER_RADIUS + 6)) {
        room.food.delete(foodId);
        player.length += food.value;
        player.score += food.value * 2;
      }
    }
  }

  // Snake-vs-snake collisions (head vs any other snake's body)
  const alivePlayers = [...room.players.values()].filter((p) => p.alive);
  for (const player of alivePlayers) {
    for (const other of alivePlayers) {
      if (other.id === player.id) continue;
      const segs = other.segments;
      for (let i = 4; i < segs.length; i += 3) {
        const seg = segs[i];
        const dx = seg.x - player.x;
        const dy = seg.y - player.y;
        if (dx * dx + dy * dy < (PLAYER_RADIUS + 6) * (PLAYER_RADIUS + 6)) {
          killPlayer(room, player);
          break;
        }
      }
      if (!player.alive) break;
    }
  }
}

function serializeRoom(room) {
  return {
    players: [...room.players.values()].map((p) => ({
      id: p.id,
      name: p.name,
      color: p.color,
      x: p.x,
      y: p.y,
      angle: p.angle,
      length: p.length,
      score: p.score,
      alive: p.alive,
      boosting: p.boostUntil > Date.now(),
      slowed: p.slowUntil > Date.now(),
      segments: p.segments.filter((_, i) => i % 2 === 0).slice(0, 60)
    })),
    food: [...room.food.values()]
  };
}

module.exports = {
  WORLD_WIDTH,
  WORLD_HEIGHT,
  createRoom,
  getRoom,
  addPlayer,
  removePlayer,
  setTargetAngle,
  setBoost,
  applyQuizEffect,
  tick,
  serializeRoom
};
