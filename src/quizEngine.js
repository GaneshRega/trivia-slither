// src/quizEngine.js
//
// Drives the periodic "broadcast interrupt" trivia rounds. The currently
// live question is stored in Valkey with a TTL matching the answer
// window, so any server instance can validate an incoming answer against
// the same source of truth instead of trusting in-memory state that only
// the process which started the round would know about. Round lifecycle
// events (start / reveal) are published on a Valkey pub/sub channel so
// every connected client, regardless of which server instance they're on,
// sees the question at the same time.

const questions = require('../questions.json');
const gameState = require('./gameState');

const QUIZ_INTERVAL_MS = 25000;
const QUESTION_DURATION_MS = 10000;

function quizChannel(roomId) {
  return `ch:room:${roomId}:quiz`;
}

function currentQuestionKey(roomId) {
  return `room:${roomId}:quiz:current`;
}

function answersKey(roomId, questionId) {
  return `room:${roomId}:quiz:answers:${questionId}`;
}

function pickQuestion() {
  const q = questions[Math.floor(Math.random() * questions.length)];
  return { id: `${Date.now()}-${Math.floor(Math.random() * 1e6)}`, ...q };
}

async function startQuizRound(roomId, valkey) {
  const question = pickQuestion();
  const payload = {
    id: question.id,
    q: question.q,
    choices: question.choices,
    correct: question.correct,
    startedAt: Date.now(),
    durationMs: QUESTION_DURATION_MS
  };

  await valkey.main.set(currentQuestionKey(roomId), JSON.stringify(payload), 'PX', QUESTION_DURATION_MS + 1000);

  const publicPayload = { ...payload };
  delete publicPayload.correct; // never leak the answer to clients on start

  await valkey.publisher.publish(quizChannel(roomId), JSON.stringify({ type: 'quiz:start', roomId, question: publicPayload }));

  return payload;
}

async function submitAnswer(roomId, playerId, choiceIndex, valkey) {
  const raw = await valkey.main.get(currentQuestionKey(roomId));
  if (!raw) return { accepted: false, reason: 'no_active_question' };
  const question = JSON.parse(raw);
  const elapsed = Date.now() - question.startedAt;
  if (elapsed > question.durationMs) return { accepted: false, reason: 'too_late' };

  const key = answersKey(roomId, question.id);
  const alreadyAnswered = await valkey.main.hexists(key, playerId);
  if (alreadyAnswered) return { accepted: false, reason: 'already_answered' };

  await valkey.main.hset(key, playerId, choiceIndex);
  await valkey.main.pexpire(key, question.durationMs + 2000);
  return { accepted: true, questionId: question.id };
}

async function resolveQuizRound(roomId, room, valkey, questionPayload) {
  const key = answersKey(roomId, questionPayload.id);
  const answers = await valkey.main.hgetall(key); // playerId -> choiceIndex string

  const results = [];
  for (const player of room.players.values()) {
    const given = answers[player.id];
    const correct = given !== undefined && Number(given) === questionPayload.correct;
    gameState.applyQuizEffect(player, correct);
    await valkey.main.zadd(`room:${roomId}:leaderboard`, player.score, player.id);
    results.push({ playerId: player.id, name: player.name, correct, answered: given !== undefined, score: player.score });
  }

  await valkey.publisher.publish(
    quizChannel(roomId),
    JSON.stringify({ type: 'quiz:reveal', roomId, correct: questionPayload.correct, results })
  );

  await valkey.main.del(currentQuestionKey(roomId));
  await valkey.main.del(key);
}

module.exports = {
  QUIZ_INTERVAL_MS,
  QUESTION_DURATION_MS,
  startQuizRound,
  submitAnswer,
  resolveQuizRound,
  quizChannel
};
