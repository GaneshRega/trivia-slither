// src/valkeyClient.js
//
// Valkey is Redis-protocol compatible, so the standard `ioredis` client
// talks to it natively. We keep three separate connections:
//   - `main`      issues normal commands (hashes, sorted sets, etc.)
//   - `publisher` publishes pub/sub events
//   - `subscriber` is dedicated to subscriptions (a Redis/Valkey connection
//                  that calls SUBSCRIBE can no longer run other commands,
//                  so it must be its own connection)
//
// This separation is also what lets the architecture scale horizontally:
// every server process connects to the same Valkey instance, so any
// process can publish a position/quiz/leaderboard update and every other
// process (and therefore every other connected player, regardless of
// which server they're attached to) receives it.

const Redis = require('ioredis');

function buildConnectionOptions() {
  return {
    host: process.env.VALKEY_HOST || '127.0.0.1',
    port: Number(process.env.VALKEY_PORT || 6379),
    password: process.env.VALKEY_PASSWORD || undefined,
    maxRetriesPerRequest: 3,
    retryStrategy(times) {
      return Math.min(times * 200, 2000);
    }
  };
}

function createClients() {
  const opts = buildConnectionOptions();

  const main = new Redis(opts);
  const publisher = new Redis(opts);
  const subscriber = new Redis(opts);

  main.on('error', (err) => console.error('[valkey:main]', err.message));
  publisher.on('error', (err) => console.error('[valkey:publisher]', err.message));
  subscriber.on('error', (err) => console.error('[valkey:subscriber]', err.message));

  main.on('connect', () => console.log('[valkey] main client connected'));
  publisher.on('connect', () => console.log('[valkey] publisher connected'));
  subscriber.on('connect', () => console.log('[valkey] subscriber connected'));

  return { main, publisher, subscriber };
}

module.exports = { createClients };
