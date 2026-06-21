// src/gameLoop.js
//
// Each active room gets a physics loop (~20Hz) and an independent quiz
// scheduler. Every few ticks the room's player summaries and leaderboard
// are written into Valkey via a pipeline (Hash + Sorted Set), and a
// compact state snapshot is published on `ch:room:{roomId}:state`.
// server.js subscribes to that channel and re-emits to connected sockets,
// which is the indirection that lets multiple server processes share one
// live game through Valkey instead of direct in-process state.

const gameState = require('./gameState');
const quizEngine = require('./quizEngine');

const TICK_MS = 50; // 20 ticks/sec
const PERSIST_EVERY_N_TICKS = 4; // ~5Hz writes to Valkey

const loops = new Map(); // roomId -> { tickHandle, quizHandle, tickCount }

function stateChannel(roomId) {
  return `ch:room:${roomId}:state`;
}

async function persistRoom(roomId, room, valkey) {
  const pipeline = valkey.main.pipeline();
  for (const player of room.players.values()) {
    pipeline.hset(
      `room:${roomId}:players`,
      player.id,
      JSON.stringify({ name: player.name, color: player.color, x: player.x, y: player.y, length: player.length, score: player.score, alive: player.alive })
    );
    pipeline.zadd(`room:${roomId}:leaderboard`, player.score, player.id);
  }
  await pipeline.exec();
}

async function runQuizCycle(roomId, valkey) {
  const entry = loops.get(roomId);
  if (!entry) return;
  const room = gameState.getRoom(roomId);
  if (!room || room.players.size === 0) {
    entry.quizHandle = setTimeout(() => runQuizCycle(roomId, valkey), quizEngine.QUIZ_INTERVAL_MS);
    return;
  }

  const question = await quizEngine.startQuizRound(roomId, valkey);

  entry.quizHandle = setTimeout(async () => {
    const liveRoom = gameState.getRoom(roomId);
    if (liveRoom) await quizEngine.resolveQuizRound(roomId, liveRoom, valkey, question);
    entry.quizHandle = setTimeout(() => runQuizCycle(roomId, valkey), quizEngine.QUIZ_INTERVAL_MS - quizEngine.QUESTION_DURATION_MS);
  }, quizEngine.QUESTION_DURATION_MS);
}

function startRoomLoop(roomId, valkey) {
  if (loops.has(roomId)) return;

  const entry = { tickHandle: null, quizHandle: null, tickCount: 0 };
  loops.set(roomId, entry);

  entry.tickHandle = setInterval(async () => {
    const room = gameState.getRoom(roomId);
    if (!room) return;

    gameState.tick(room);
    entry.tickCount += 1;

    if (entry.tickCount % PERSIST_EVERY_N_TICKS === 0) {
      const snapshot = gameState.serializeRoom(room);
      try {
        await valkey.publisher.publish(stateChannel(roomId), JSON.stringify({ type: 'state', roomId, ...snapshot }));
        await persistRoom(roomId, room, valkey);
      } catch (err) {
        console.error('[gameLoop] persist/publish failed', err.message);
      }
    }
  }, TICK_MS);

  // Stagger the first quiz round slightly so players have time to get oriented.
  entry.quizHandle = setTimeout(() => runQuizCycle(roomId, valkey), 8000);
}

function stopRoomLoop(roomId) {
  const entry = loops.get(roomId);
  if (!entry) return;
  clearInterval(entry.tickHandle);
  clearTimeout(entry.quizHandle);
  loops.delete(roomId);
}

module.exports = { startRoomLoop, stopRoomLoop, stateChannel, TICK_MS };
