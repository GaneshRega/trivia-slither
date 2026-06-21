# TriviaSlither — Quiz Arena

A real-time multiplayer arena that merges both hackathon ideas into one product:

- **Infinite-canvas multiplayer snake** (Slither.io-style): mouse-steered movement, food, growth, and player-vs-player collisions, all server-authoritative.
- **Kahoot-style live trivia**: every ~25 seconds the action is interrupted by a broadcast question with a 10-second countdown. Answer correctly and your snake surges (longer, faster, more score); answer wrong or too slow and you shrink and slow down. The quiz and the arena share one scoring system and one leaderboard.

Valkey (Redis-protocol compatible) is the backbone for both halves: player/leaderboard state, the live quiz question with a TTL, and pub/sub channels that broadcast position updates and quiz events to every connected client.

## Quick start

You'll need Node 18+ and a running Valkey (or Redis) instance.

```bash
# 1. Start Valkey (Docker is the fastest path)
docker run -p 6379:6379 valkey/valkey

# 2. Install dependencies
npm install

# 3. Configure env
cp .env.example .env
# edit .env if your Valkey isn't on localhost:6379

# 4. Run
npm start
```

Open `http://localhost:3000`, pick a callsign and an arena code, and you're in. Open a second browser tab/window (or another machine on the same network) with the same arena code to test multiplayer.

> Note: this code was written and syntax-checked in a sandboxed environment without outbound network access, so `npm install` / live execution hasn't been run end-to-end here. The logic was written carefully against the documented `express`, `socket.io`, and `ioredis` APIs — if something doesn't boot cleanly on first try, the most likely culprits are a version mismatch in `package.json` or a Valkey connection issue; paste the error and it's straightforward to fix.

## How the two ideas combine

| Original idea | Where it lives here |
|---|---|
| Kahoot-style quiz: game state, scores, leaderboards, pub/sub question broadcast | `src/quizEngine.js` — question stored in Valkey with a TTL matching the answer window; `quiz:start` / `quiz:reveal` published on a Valkey channel |
| Slither.io-style arena: positions, collision detection, leaderboards, pub/sub state sync | `src/gameState.js` (physics + collisions) and `src/gameLoop.js` (tick loop, persistence, `state` channel) |
| Shared leaderboard | One Valkey sorted set per room (`room:{id}:leaderboard`), updated by both the arena tick loop (food/collisions) and the quiz resolver (correct/incorrect) |

## Architecture

```
Browser  <—Socket.io—>  Node server  <——>  Valkey
                              |
                  ┌───────────┼────────────┐
              gameState   gameLoop     quizEngine
              (physics)   (tick/      (question
                          persist)     lifecycle)
```

Key Valkey usage:

- **Sorted Set** `room:{roomId}:leaderboard` — live rankings, updated by both arena scoring and quiz scoring, read with `ZREVRANGE`.
- **Hash** `room:{roomId}:players` — periodic snapshot of each player's summary state (for recovery/inspection across processes).
- **String w/ TTL** `room:{roomId}:quiz:current` — the live question (including the correct index), expiring exactly when the answer window closes, so the server never has to track a separate timer to know "is this still answerable."
- **Hash** `room:{roomId}:quiz:answers:{questionId}` — tallies submitted answers for scoring at reveal time.
- **Pub/Sub** `ch:room:{roomId}:state` and `ch:room:{roomId}:quiz` — every tick/round event is published here; `src/socketHandlers.js` subscribes once (via `PSUBSCRIBE`) and fans messages back out to Socket.io rooms.

That pub/sub indirection is deliberate: the physics loop for a given room runs on whichever server process created it, but **any** server process subscribed to Valkey can relay updates to **its own** connected sockets. That's what makes the design horizontally scalable — drop a second Node process behind a load balancer, point it at the same Valkey, and players connected to either instance stay in sync. (For the demo, running one instance is enough; the multi-instance story is a good thing to mention to judges even if you only run one process live.)

## Demo script for judges (~2 minutes)

1. Open two browser windows side by side, same arena code, different callsigns.
2. Move with the mouse, eat the glowing food, grow — point out it's server-authoritative (open dev tools, note the client only sends an angle, never a position).
3. Let a quiz broadcast interrupt fire — narrate that the question text is pulled fresh from Valkey by whichever instance is handling the request, and that the correct answer is never sent to the client until reveal.
4. Answer correctly in one window, wrong (or not at all) in the other — show the immediate length/speed divergence and the leaderboard reordering.
5. Open `redis-cli` (or `valkey-cli`) against the same instance and run `ZREVRANGE room:arena-1:leaderboard 0 -1 WITHSCORES` live to show the leaderboard is genuinely backed by Valkey, not just client state.
6. Mention the pub/sub architecture as the scaling story.

## Known simplifications (good "future work" talking points)

- The arena is a large bounded world (3000×3000) with camera-follow, which gives the infinite-canvas feel without unbounded coordinate growth. A true chunked/procedural world is a natural extension.
- Manual speed boost (holding the mouse button) doesn't currently cost length, unlike classic Slither.io — easy to add in `gameState.tick`.
- Each room's physics loop is pinned to whichever process created it; true multi-instance load-balancing of the *authoritative* loop (not just fan-out) would need a leader-election step per room.
- No persistent accounts — leaderboard and player state live for the lifetime of the room.

## File map

```
server.js                 entry point: Express + Socket.io + Valkey wiring
src/valkeyClient.js        Valkey connections (main / publisher / subscriber)
src/gameState.js           snake physics, food, collisions
src/quizEngine.js          quiz round lifecycle, Valkey-backed question state
src/gameLoop.js            per-room tick loop, persistence, scheduling
src/socketHandlers.js      Socket.io <-> Valkey pub/sub bridge
questions.json              sample trivia bank (swap in your own)
public/index.html           lobby + arena + quiz overlay markup
public/style.css            dark bioluminescent arena theme
public/client.js            canvas rendering, input, quiz UI
```
