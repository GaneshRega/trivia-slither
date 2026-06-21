// src/socketHandlers.js
//
// Bridges Socket.io connections to the Valkey-backed game. Game/quiz
// events are produced by gameLoop.js and quizEngine.js onto Valkey
// pub/sub channels; this module's pattern-subscriber is what turns those
// channel messages back into Socket.io emits for connected clients. That
// indirection is intentional: it means a player could be connected to
// *any* server process and still receive updates for a room whose physics
// loop happens to be running on a different process, as long as both
// talk to the same Valkey instance.

const gameState = require('./gameState');
const gameLoop = require('./gameLoop');
const quizEngine = require('./quizEngine');

function attachSocketHandlers(io, valkey) {
  // One pattern subscription covers every room's state + quiz channels.
  valkey.subscriber.psubscribe('ch:room:*:state', 'ch:room:*:quiz');

  valkey.subscriber.on('pmessage', (_pattern, _channel, message) => {
    let data;
    try {
      data = JSON.parse(message);
    } catch {
      return;
    }
    if (!data || !data.roomId) return;

    if (data.type === 'state') {
      io.to(data.roomId).emit('state', { players: data.players, food: data.food });
    } else if (data.type === 'quiz:start') {
      io.to(data.roomId).emit('quiz:start', data.question);
    } else if (data.type === 'quiz:reveal') {
      io.to(data.roomId).emit('quiz:reveal', { correct: data.correct, results: data.results });
    }
  });

  io.on('connection', (socket) => {
    let currentRoomId = null;
    let currentPlayerId = null;

    socket.on('join', async ({ roomId, name }, ack) => {
      try {
        roomId = (roomId || 'lobby').trim().slice(0, 24) || 'lobby';
        const room = gameState.createRoom(roomId);
        const player = gameState.addPlayer(room, socket.id, name || 'Player');

        currentRoomId = roomId;
        currentPlayerId = player.id;
        socket.join(roomId);

        await valkey.main.sadd(`room:${roomId}:active`, player.id);
        gameLoop.startRoomLoop(roomId, valkey);

        const leaderboardRaw = await valkey.main.zrevrange(`room:${roomId}:leaderboard`, 0, 9, 'WITHSCORES');
        const leaderboard = [];
        for (let i = 0; i < leaderboardRaw.length; i += 2) {
          leaderboard.push({ playerId: leaderboardRaw[i], score: Number(leaderboardRaw[i + 1]) });
        }

        ack?.({
          ok: true,
          playerId: player.id,
          color: player.color,
          world: { width: gameState.WORLD_WIDTH, height: gameState.WORLD_HEIGHT },
          leaderboard
        });
      } catch (err) {
        console.error('[socket:join] failed', err.message);
        ack?.({ ok: false, error: 'join_failed' });
      }
    });

    socket.on('input', ({ angle, boosting }) => {
      if (!currentRoomId) return;
      const room = gameState.getRoom(currentRoomId);
      const player = room?.players.get(currentPlayerId);
      if (!player) return;
      if (typeof angle === 'number' && !Number.isNaN(angle)) gameState.setTargetAngle(player, angle);
      if (typeof boosting === 'boolean') gameState.setBoost(player, boosting);
    });

    socket.on('quiz:answer', async ({ choiceIndex }, ack) => {
      if (!currentRoomId) return ack?.({ accepted: false, reason: 'no_room' });
      const result = await quizEngine.submitAnswer(currentRoomId, currentPlayerId, choiceIndex, valkey);
      ack?.(result);
    });

    socket.on('disconnect', async () => {
      if (!currentRoomId) return;
      const room = gameState.getRoom(currentRoomId);
      if (room) {
        gameState.removePlayer(room, currentPlayerId);
        if (room.players.size === 0) gameLoop.stopRoomLoop(currentRoomId);
      }
      try {
        await valkey.main.srem(`room:${currentRoomId}:active`, currentPlayerId);
        await valkey.main.hdel(`room:${currentRoomId}:players`, currentPlayerId);
      } catch (err) {
        console.error('[socket:disconnect] cleanup failed', err.message);
      }
    });
  });
}

module.exports = { attachSocketHandlers };
