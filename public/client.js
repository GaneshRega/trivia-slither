// public/client.js
(() => {
  const socket = io();

  // ---------- DOM ----------
  const lobbyScreen = document.getElementById('lobby-screen');
  const gameScreen = document.getElementById('game-screen');
  const joinForm = document.getElementById('join-form');
  const nameInput = document.getElementById('name-input');
  const roomInput = document.getElementById('room-input');
  const joinError = document.getElementById('join-error');

  const canvas = document.getElementById('arena');
  const ctx = canvas.getContext('2d');
  const scanlineOverlay = document.getElementById('scanline-overlay');

  const hudRoomName = document.getElementById('hud-room-name');
  const tickerSeconds = document.getElementById('ticker-seconds');
  const serverBadge = document.getElementById('server-badge');

  const leaderboardList = document.getElementById('leaderboard-list');
  const chipName = document.getElementById('chip-name');
  const chipScore = document.getElementById('chip-score');
  const chipLength = document.getElementById('chip-length');
  const deathBanner = document.getElementById('death-banner');

  const quizOverlay = document.getElementById('quiz-overlay');
  const quizQuestion = document.getElementById('quiz-question');
  const quizChoices = document.getElementById('quiz-choices');
  const quizFeedback = document.getElementById('quiz-feedback');
  const ringProgress = document.getElementById('ring-progress');
  const ringSeconds = document.getElementById('ring-seconds');

  // ---------- State ----------
  let myId = null;
  let myColor = '#4DE8C7';
  let world = { width: 3000, height: 3000 };
  let latestPlayers = [];
  let latestFood = [];
  let camera = { x: world.width / 2, y: world.height / 2 };
  let mouseAngle = 0;
  let boosting = false;
  let answeredThisRound = false;
  let quizCountdownHandle = null;

  // ---------- Lobby ----------
  fetch('/healthz').then((r) => r.json()).then((d) => {
    serverBadge.textContent = `server: ${d.instance}`;
  }).catch(() => {});

  joinForm.addEventListener('submit', (e) => {
    e.preventDefault();
    joinError.hidden = true;
    const name = nameInput.value.trim() || 'Player';
    const roomId = roomInput.value.trim() || 'arena-1';

    socket.emit('join', { roomId, name }, (res) => {
      if (!res || !res.ok) {
        joinError.textContent = "Couldn't join the arena. Try again.";
        joinError.hidden = false;
        return;
      }
      myId = res.playerId;
      myColor = res.color;
      world = res.world;
      camera = { x: world.width / 2, y: world.height / 2 };

      hudRoomName.textContent = roomId;
      chipName.textContent = name;

      lobbyScreen.hidden = true;
      gameScreen.hidden = false;
      resizeCanvas();
      requestAnimationFrame(renderLoop);
    });
  });

  // ---------- Canvas sizing ----------
  function resizeCanvas() {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
  }
  window.addEventListener('resize', resizeCanvas);

  // ---------- Input ----------
  window.addEventListener('mousemove', (e) => {
    const cx = canvas.width / 2;
    const cy = canvas.height / 2;
    mouseAngle = Math.atan2(e.clientY - cy, e.clientX - cx);
  });
  window.addEventListener('mousedown', () => { boosting = true; });
  window.addEventListener('mouseup', () => { boosting = false; });
  window.addEventListener('touchmove', (e) => {
    const t = e.touches[0];
    if (!t) return;
    const cx = canvas.width / 2;
    const cy = canvas.height / 2;
    mouseAngle = Math.atan2(t.clientY - cy, t.clientX - cx);
  }, { passive: true });

  setInterval(() => {
    if (gameScreen.hidden) return;
    socket.emit('input', { angle: mouseAngle, boosting });
  }, 60);

  // ---------- Socket events ----------
  socket.on('state', ({ players, food }) => {
    latestPlayers = players || [];
    latestFood = food || [];

    const me = latestPlayers.find((p) => p.id === myId);
    if (me) {
      camera.x = me.x;
      camera.y = me.y;
      chipScore.textContent = Math.round(me.score);
      chipLength.textContent = Math.round(me.length);
      deathBanner.hidden = me.alive;
    }

    renderLeaderboard(latestPlayers);
  });

  socket.on('quiz:start', (question) => {
    answeredThisRound = false;
    openQuizOverlay(question);
  });

  socket.on('quiz:reveal', ({ correct, results }) => {
    revealQuizAnswer(correct, results);
  });

  // ---------- Leaderboard ----------
  function renderLeaderboard(players) {
    const top = [...players].sort((a, b) => b.score - a.score).slice(0, 8);
    leaderboardList.innerHTML = '';
    top.forEach((p, i) => {
      const li = document.createElement('li');
      li.innerHTML = `
        <span class="lb-rank">${i + 1}</span>
        <span class="lb-dot" style="background:${p.color}"></span>
        <span class="lb-name">${escapeHtml(p.name)}${p.id === myId ? ' (you)' : ''}</span>
        <span class="lb-score">${Math.round(p.score)}</span>
      `;
      leaderboardList.appendChild(li);
    });
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // ---------- Quiz overlay ----------
  function openQuizOverlay(question) {
    quizQuestion.textContent = question.q;
    quizFeedback.hidden = true;
    quizChoices.innerHTML = '';

    question.choices.forEach((choice, idx) => {
      const btn = document.createElement('button');
      btn.className = 'quiz-choice-btn';
      btn.textContent = choice;
      btn.dataset.index = idx;
      btn.addEventListener('click', () => selectAnswer(idx, btn));
      quizChoices.appendChild(btn);
    });

    quizOverlay.hidden = false;
    scanlineOverlay.classList.add('active');

    const durationMs = question.durationMs || 10000;
    const startedAt = Date.now();
    const circumference = 163.36;

    clearInterval(quizCountdownHandle);
    quizCountdownHandle = setInterval(() => {
      const elapsed = Date.now() - startedAt;
      const remaining = Math.max(0, durationMs - elapsed);
      const fraction = remaining / durationMs;
      ringProgress.style.strokeDashoffset = String(circumference * (1 - fraction));
      ringSeconds.textContent = Math.ceil(remaining / 1000);
      if (remaining <= 0) clearInterval(quizCountdownHandle);
    }, 100);
  }

  function selectAnswer(idx, btn) {
    if (answeredThisRound) return;
    answeredThisRound = true;
    [...quizChoices.children].forEach((b) => (b.disabled = true));
    btn.classList.add('selected');
    socket.emit('quiz:answer', { choiceIndex: idx }, () => {});
  }

  function revealQuizAnswer(correctIndex, results) {
    clearInterval(quizCountdownHandle);
    [...quizChoices.children].forEach((b) => {
      b.disabled = true;
      const i = Number(b.dataset.index);
      if (i === correctIndex) b.classList.add('correct');
      else if (b.classList.contains('selected')) b.classList.add('wrong');
    });

    const mine = results.find((r) => r.playerId === myId);
    if (mine) {
      quizFeedback.hidden = false;
      quizFeedback.textContent = mine.correct
        ? '✓ Correct — surge activated, score boosted.'
        : mine.answered
          ? '✕ Wrong answer — shrinking, slowed temporarily.'
          : '✕ No answer in time — shrinking, slowed temporarily.';
    }

    setTimeout(() => {
      quizOverlay.hidden = true;
      scanlineOverlay.classList.remove('active');
    }, 2600);
  }

  // ---------- Round ticker (approximate, purely cosmetic) ----------
  let nextRoundAt = Date.now() + 8000;
  socket.on('quiz:start', () => { nextRoundAt = null; });
  socket.on('quiz:reveal', () => { nextRoundAt = Date.now() + 15000; });
  setInterval(() => {
    if (!quizOverlay.hidden) { tickerSeconds.textContent = '—'; return; }
    if (!nextRoundAt) return;
    const remaining = Math.max(0, Math.round((nextRoundAt - Date.now()) / 1000));
    tickerSeconds.textContent = remaining;
  }, 500);

  // ---------- Rendering ----------
  function worldToScreen(x, y) {
    return {
      x: x - camera.x + canvas.width / 2,
      y: y - camera.y + canvas.height / 2
    };
  }

  function drawGrid() {
    const spacing = 60;
    ctx.strokeStyle = 'rgba(255,255,255,0.035)';
    ctx.lineWidth = 1;
    const offsetX = -((camera.x) % spacing);
    const offsetY = -((camera.y) % spacing);

    ctx.beginPath();
    for (let x = offsetX; x < canvas.width; x += spacing) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, canvas.height);
    }
    for (let y = offsetY; y < canvas.height; y += spacing) {
      ctx.moveTo(0, y);
      ctx.lineTo(canvas.width, y);
    }
    ctx.stroke();
  }

  function drawBoundary() {
    const topLeft = worldToScreen(0, 0);
    const w = world.width;
    const h = world.height;
    ctx.strokeStyle = 'rgba(255, 84, 112, 0.45)';
    ctx.lineWidth = 4;
    ctx.shadowColor = 'rgba(255, 84, 112, 0.6)';
    ctx.shadowBlur = 16;
    ctx.strokeRect(topLeft.x, topLeft.y, w, h);
    ctx.shadowBlur = 0;
  }

  function drawFood() {
    for (const f of latestFood) {
      const s = worldToScreen(f.x, f.y);
      if (s.x < -20 || s.x > canvas.width + 20 || s.y < -20 || s.y > canvas.height + 20) continue;
      ctx.beginPath();
      ctx.fillStyle = f.color;
      ctx.shadowColor = f.color;
      ctx.shadowBlur = 8;
      ctx.arc(s.x, s.y, 3.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.shadowBlur = 0;
  }

  function drawSnake(p) {
    if (!p.alive) return;
    ctx.shadowColor = p.color;
    ctx.shadowBlur = p.boosting ? 18 : 10;
    ctx.fillStyle = p.color;

    for (let i = p.segments.length - 1; i >= 0; i--) {
      const seg = p.segments[i];
      const s = worldToScreen(seg.x, seg.y);
      const radius = i === 0 ? 10 : 7;
      ctx.beginPath();
      ctx.arc(s.x, s.y, radius, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.shadowBlur = 0;

    const head = worldToScreen(p.x, p.y);
    ctx.font = '600 12px Inter, sans-serif';
    ctx.fillStyle = 'rgba(234,242,242,0.85)';
    ctx.textAlign = 'center';
    ctx.fillText(p.name, head.x, head.y - 18);
  }

  function renderLoop() {
    ctx.fillStyle = '#0B0E14';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    drawGrid();
    drawBoundary();
    drawFood();

    const sorted = [...latestPlayers].sort((a, b) => (a.id === myId ? 1 : 0) - (b.id === myId ? 1 : 0));
    for (const p of sorted) drawSnake(p);

    requestAnimationFrame(renderLoop);
  }
})();
