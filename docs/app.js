(() => {
  "use strict";

  const STORAGE_KEY = "safwa_neon_runner_best_v1";
  const LANE_COUNT = 3; // 0: left, 1: center, 2: right
  const JUMP_DURATION = 0.56; // seconds
  const COMBO_WINDOW = 3.6; // seconds to keep combo alive
  const MAX_COMBO = 5;

  const reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  let isReducedMotion = reducedMotionQuery.matches;
  if (reducedMotionQuery.addEventListener) {
    reducedMotionQuery.addEventListener("change", (e) => {
      isReducedMotion = e.matches;
    });
  }

  // DOM refs
  const $ = (id) => document.getElementById(id);
  const screenStart = $("screen-start");
  const screenPlay = $("screen-play");
  const screenGameOver = $("screen-gameover");
  const overlayPause = $("overlay-pause");
  const statusText = $("status-text");
  const arena = $("arena");
  const canvas = $("game-canvas");
  const ctx = canvas.getContext("2d");

  const startBestEl = $("start-best");
  const hudScoreEl = $("hud-score");
  const hudBestEl = $("hud-best");
  const hudFragmentsEl = $("hud-fragments");
  const hudComboEl = $("hud-combo");

  const goScoreEl = $("go-score");
  const goBestEl = $("go-best");
  const goTimeEl = $("go-time");
  const goFragmentsEl = $("go-fragments");
  const goCoresEl = $("go-cores");
  const goNewBestEl = $("go-new-best");

  // LocalStorage best score (private browsing safe)
  function readBest() {
    try {
      const val = Number(window.localStorage.getItem(STORAGE_KEY) || "0");
      return Number.isFinite(val) && val > 0 ? Math.floor(val) : 0;
    } catch {
      return 0;
    }
  }

  function saveBest(val) {
    const clean = Math.floor(Math.max(0, val));
    const prev = readBest();
    if (clean > prev) {
      try {
        window.localStorage.setItem(STORAGE_KEY, String(clean));
      } catch {
        // ignore storage errors
      }
      return { best: clean, isNew: true };
    }
    return { best: prev, isNew: false };
  }

  function formatNum(n) {
    return Math.floor(n).toLocaleString("en-US");
  }

  function formatTime(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    return `${String(m).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  }

  // Runtime state
  let mode = "start"; // "start" | "playing" | "paused" | "gameover"
  let rafId = 0;
  let lastFrameAt = 0;
  let viewW = 800;
  let viewH = 450;

  let playerLane = 1;
  let playerX = 1; // smoothly eased lane index
  let jumpElapsed = -1; // -1 = grounded, >=0 = jumping
  let jumpHeight = 0; // 0..1 normalized

  let score = 0;
  let bestScore = readBest();
  let fragments = 0;
  let cores = 0;
  let combo = 1;
  let comboTimer = 0;
  let survivedSec = 0;
  let speed = 0.46; // track units per second
  let trackScroll = 0;
  let spawnCooldown = 0.4;
  let waveCount = 0;
  let shakeTime = 0;
  let flashAlpha = 0;

  let entities = []; // { type: "block"|"low"|"fragment"|"core", lane, z, hit }
  let particles = []; // { x, y, vx, vy, life, maxLife, color, size }
  let popups = []; // { x, y, text, color, life, maxLife }

  function resizeCanvas() {
    const rect = arena.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    viewW = rect.width;
    viewH = rect.height;
    canvas.width = Math.round(viewW * dpr);
    canvas.height = Math.round(viewH * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (mode !== "start") render();
  }

  function setScreen(next) {
    mode = next;
    screenStart.classList.toggle("hidden", next !== "start");
    screenPlay.classList.toggle("hidden", next !== "playing" && next !== "paused");
    overlayPause.classList.toggle("hidden", next !== "paused");
    screenGameOver.classList.toggle("hidden", next !== "gameover");

    if (next === "start") statusText.textContent = "STANDBY";
    else if (next === "playing") statusText.textContent = "RUNNING";
    else if (next === "paused") statusText.textContent = "PAUSED";
    else if (next === "gameover") statusText.textContent = "OVERLOAD";
  }

  function updateHud() {
    hudScoreEl.textContent = formatNum(score);
    hudBestEl.textContent = formatNum(Math.max(bestScore, score));
    hudFragmentsEl.textContent = String(fragments);
    hudComboEl.textContent = `${combo}x`;
    startBestEl.textContent = formatNum(bestScore);
  }

  // Track perspective geometry helper
  function getTrackMetrics() {
    const horizonY = viewH * 0.31;
    const bottomY = viewH * 0.99;
    const topW = viewW * 0.28;
    const botW = viewW * 0.92;
    return { horizonY, bottomY, topW, botW, centerX: viewW * 0.5 };
  }

  // Maps lane (0..2) and depth z (0 = horizon, 1 = player line) to canvas (x, y, scale, laneWidth)
  function project(laneFloat, z) {
    const { horizonY, bottomY, topW, botW, centerX } = getTrackMetrics();
    const p = Math.pow(Math.max(0, z), 1.48);
    const y = horizonY + (bottomY - horizonY) * p;
    const trackW = topW + (botW - topW) * p;
    const laneW = trackW / LANE_COUNT;
    const x = centerX + (laneFloat - 1) * laneW;
    return { x, y, scale: 0.24 + p * 0.92, laneW, trackW };
  }

  function spawnParticles(x, y, color, count = 10) {
    if (isReducedMotion) return;
    for (let i = 0; i < count; i++) {
      const ang = (Math.PI * 2 * i) / count + Math.random() * 0.4;
      const spd = 50 + Math.random() * 140;
      particles.push({
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 40,
        life: 0.42,
        maxLife: 0.42,
        color,
        size: 2.5 + Math.random() * 2.5,
      });
    }
  }

  function spawnPopup(x, y, text, color = "#fafafa") {
    if (isReducedMotion) return;
    popups.push({ x, y, text, color, life: 0.65, maxLife: 0.65 });
  }

  // Fair wave spawner: never creates an impossible 3-lane block wall
  function spawnWave() {
    waveCount += 1;
    const difficulty = Math.min(1, survivedSec / 45);
    const lanes = [0, 1, 2];

    // Pick 1 safe lane guaranteed open
    const safeLane = lanes[Math.floor(Math.random() * lanes.length)];
    const otherLanes = lanes.filter((l) => l !== safeLane);

    // Early game: mostly 1 obstacle; mid/late game: frequently 2 obstacles (still guaranteed safe path!)
    const obstacleCount =
      waveCount <= 2 ? 1 : Math.random() < 0.35 + difficulty * 0.42 ? 2 : 1;

    const chosenObs = otherLanes
      .sort(() => Math.random() - 0.5)
      .slice(0, obstacleCount);

    for (const lane of chosenObs) {
      const isLow = waveCount >= 3 && Math.random() < 0.38;
      entities.push({ type: isLow ? "low" : "block", lane, z: 0.02, hit: false });
    }

    // Place collectible in the safe lane (rare energy core ~15% after wave 2)
    if (Math.random() < 0.78) {
      const isCore = waveCount >= 3 && Math.random() < 0.16;
      entities.push({
        type: isCore ? "core" : "fragment",
        lane: safeLane,
        z: 0.02,
        hit: false,
      });
    }
  }

  function moveLane(dir) {
    if (mode !== "playing") return;
    const next = Math.max(0, Math.min(LANE_COUNT - 1, playerLane + dir));
    playerLane = next;
  }

  function triggerJump() {
    if (mode !== "playing") return;
    if (jumpElapsed < 0) {
      jumpElapsed = 0;
    }
  }

  function resetRunState() {
    playerLane = 1;
    playerX = 1;
    jumpElapsed = -1;
    jumpHeight = 0;
    score = 0;
    fragments = 0;
    cores = 0;
    combo = 1;
    comboTimer = 0;
    survivedSec = 0;
    speed = 0.46;
    trackScroll = 0;
    spawnCooldown = 0.35;
    waveCount = 0;
    shakeTime = 0;
    flashAlpha = 0;
    entities = [];
    particles = [];
    popups = [];
    bestScore = readBest();
  }

  function startRun() {
    resetRunState();
    setScreen("playing");
    resizeCanvas();
    updateHud();
    spawnWave();
    lastFrameAt = performance.now();
    window.cancelAnimationFrame(rafId);
    rafId = window.requestAnimationFrame(loop);
  }

  function togglePause() {
    if (mode === "playing") {
      setScreen("paused");
      window.cancelAnimationFrame(rafId);
    } else if (mode === "paused") {
      setScreen("playing");
      lastFrameAt = performance.now();
      rafId = window.requestAnimationFrame(loop);
    }
  }

  function exitToTitle() {
    window.cancelAnimationFrame(rafId);
    bestScore = readBest();
    setScreen("start");
    updateHud();
  }

  function triggerGameOver() {
    window.cancelAnimationFrame(rafId);
    const { best, isNew } = saveBest(score);
    bestScore = best;

    goScoreEl.textContent = formatNum(score);
    goBestEl.textContent = formatNum(bestScore);
    goTimeEl.textContent = formatTime(survivedSec);
    goFragmentsEl.textContent = String(fragments);
    goCoresEl.textContent = String(cores);
    goNewBestEl.classList.toggle("hidden", !isNew);

    setScreen("gameover");
    updateHud();
    $("btn-play-again").focus();
  }

  function update(dt) {
    survivedSec += dt;

    // Progressive speed ramp tuned for exciting 20–60s arcade runs
    speed = Math.min(1.16, 0.46 + survivedSec * 0.0155);
    trackScroll = (trackScroll + speed * dt * 1.4) % 1;

    // Survival score ticks steadily with speed
    score += dt * (10 + speed * 14);

    // Smooth lane movement
    const laneEase = 1 - Math.exp(-18 * dt);
    playerX += (playerLane - playerX) * laneEase;

    // Jump arc
    if (jumpElapsed >= 0) {
      jumpElapsed += dt;
      const t = jumpElapsed / JUMP_DURATION;
      if (t >= 1) {
        jumpElapsed = -1;
        jumpHeight = 0;
      } else {
        jumpHeight = Math.sin(t * Math.PI);
      }
    }

    // Combo decay
    if (combo > 1) {
      comboTimer -= dt;
      if (comboTimer <= 0) {
        combo = 1;
        comboTimer = 0;
      }
    }

    // Spawn waves with fair reaction cadence
    const spawnInterval = Math.max(0.56, 1.24 - Math.min(0.68, survivedSec * 0.014));
    spawnCooldown -= dt;
    if (spawnCooldown <= 0) {
      spawnWave();
      spawnCooldown = spawnInterval;
    }

    // Advance entities & check collisions at player plane (z ~ 0.87..0.95)
    const playerZ = 0.89;
    const playerProj = project(playerX, playerZ);
    const playerYVisual = playerProj.y - jumpHeight * (54 * playerProj.scale);

    for (const ent of entities) {
      ent.z += speed * dt;
      if (ent.hit) continue;

      const laneDiff = Math.abs(playerX - ent.lane);

      if (ent.type === "fragment" || ent.type === "core") {
        if (ent.z >= playerZ - 0.06 && ent.z <= playerZ + 0.08 && laneDiff < 0.56) {
          ent.hit = true;
          if (ent.type === "core") {
            cores += 1;
            combo = Math.min(MAX_COMBO, combo + 1);
            comboTimer = COMBO_WINDOW;
            const pts = 150 * combo;
            score += pts;
            flashAlpha = isReducedMotion ? 0 : 0.22;
            spawnParticles(playerProj.x, playerYVisual - 18, "#ff3b2f", 14);
            spawnPopup(playerProj.x, playerYVisual - 34, `+${pts} CORE`, "#ff3b2f");
          } else {
            fragments += 1;
            comboTimer = COMBO_WINDOW;
            if (fragments % 3 === 0) combo = Math.min(MAX_COMBO, combo + 1);
            const pts = 25 * combo;
            score += pts;
            spawnParticles(playerProj.x, playerYVisual - 18, "#fafafa", 8);
            spawnPopup(playerProj.x, playerYVisual - 30, `+${pts}`, "#fafafa");
          }
        }
      } else {
        // Obstacle collision window (tight & fair!)
        if (ent.z >= playerZ - 0.035 && ent.z <= playerZ + 0.05 && laneDiff < 0.41) {
          if (ent.type === "low" && jumpHeight > 0.36) {
            ent.hit = true;
            score += 20;
            spawnPopup(playerProj.x, playerYVisual - 38, "CLEAR +20", "#a1a1aa");
          } else {
            ent.hit = true;
            shakeTime = isReducedMotion ? 0 : 0.25;
            triggerGameOver();
            return;
          }
        }
      }
    }

    entities = entities.filter((e) => !e.hit && e.z < 1.15);

    // Particles
    for (const p of particles) {
      p.life -= dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += 260 * dt;
    }
    particles = particles.filter((p) => p.life > 0);

    // Score popups
    for (const pop of popups) {
      pop.life -= dt;
      pop.y -= 42 * dt;
    }
    popups = popups.filter((pop) => pop.life > 0);

    if (flashAlpha > 0) flashAlpha = Math.max(0, flashAlpha - dt * 0.9);
    if (shakeTime > 0) shakeTime = Math.max(0, shakeTime - dt);

    updateHud();
  }

  function render() {
    ctx.save();
    if (shakeTime > 0 && !isReducedMotion) {
      const mag = shakeTime * 20;
      ctx.translate((Math.random() - 0.5) * mag, (Math.random() - 0.5) * mag);
    }

    // 1. Background void
    ctx.fillStyle = "#09090b";
    ctx.fillRect(0, 0, viewW, viewH);

    const { horizonY, bottomY, topW, botW, centerX } = getTrackMetrics();

    // Subtle dot horizon sky
    ctx.fillStyle = "#27272a";
    const dotStep = Math.max(24, viewW / 28);
    for (let x = dotStep * 0.5; x < viewW; x += dotStep) {
      for (let y = dotStep * 0.5; y < horizonY - 8; y += dotStep) {
        ctx.fillRect(x, y, 1.5, 1.5);
      }
    }

    // Horizon line & subtle red system glow
    ctx.strokeStyle = "#3f3f46";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, horizonY);
    ctx.lineTo(viewW, horizonY);
    ctx.stroke();

    ctx.strokeStyle = "#ff3b2f";
    ctx.lineWidth = 2.2;
    ctx.globalAlpha = 0.75;
    ctx.beginPath();
    ctx.moveTo(centerX - topW * 0.65, horizonY);
    ctx.lineTo(centerX + topW * 0.65, horizonY);
    ctx.stroke();
    ctx.globalAlpha = 1;

    // Horizon SYSTEM CORE marker
    const coreW = Math.min(136, topW * 0.72);
    ctx.fillStyle = "#111113";
    ctx.strokeStyle = "#3f3f46";
    ctx.lineWidth = 1.2;
    ctx.fillRect(centerX - coreW / 2, horizonY - 24, coreW, 24);
    ctx.strokeRect(centerX - coreW / 2, horizonY - 24, coreW, 24);
    ctx.fillStyle = "#e4e4e7";
    ctx.font = "700 10.5px ui-monospace, Menlo, Consolas, monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("SYSTEM CORE", centerX, horizonY - 12);

    // 2. Perspective Track Deck
    ctx.fillStyle = "#111113";
    ctx.beginPath();
    ctx.moveTo(centerX - topW / 2, horizonY);
    ctx.lineTo(centerX + topW / 2, horizonY);
    ctx.lineTo(centerX + botW / 2, bottomY);
    ctx.lineTo(centerX - botW / 2, bottomY);
    ctx.closePath();
    ctx.fill();

    // Animated scrolling crossbars (depth cues!)
    const barCount = 8;
    for (let i = 0; i < barCount; i++) {
      const z = ((i / barCount) + (isReducedMotion ? 0 : trackScroll / barCount)) % 1;
      const p = Math.pow(z, 1.48);
      const y = horizonY + (bottomY - horizonY) * p;
      const w = topW + (botW - topW) * p;
      ctx.strokeStyle = z > 0.55 ? "#3f3f46" : "#27272a";
      ctx.lineWidth = 1 + p * 1.1;
      ctx.beginPath();
      ctx.moveTo(centerX - w / 2, y);
      ctx.lineTo(centerX + w / 2, y);
      ctx.stroke();
    }

    // Crisp outer rails (enhanced visibility!)
    ctx.strokeStyle = "#52525b";
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(centerX - topW / 2, horizonY);
    ctx.lineTo(centerX - botW / 2, bottomY);
    ctx.moveTo(centerX + topW / 2, horizonY);
    ctx.lineTo(centerX + botW / 2, bottomY);
    ctx.stroke();

    // Crisp inner lane dividers (clearly visible without clutter)
    ctx.strokeStyle = "#52525b";
    ctx.lineWidth = 1.6;
    ctx.setLineDash([12, 10]);
    ctx.lineDashOffset = isReducedMotion ? 0 : -trackScroll * 180;
    for (let i = 1; i < LANE_COUNT; i++) {
      const frac = i / LANE_COUNT - 0.5;
      ctx.beginPath();
      ctx.moveTo(centerX + topW * frac, horizonY);
      ctx.lineTo(centerX + botW * frac, bottomY);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // 3. Draw entities back-to-front
    const sorted = [...entities].sort((a, b) => a.z - b.z);
    for (const ent of sorted) {
      if (ent.z < 0.02) continue;
      const { x, y, scale, laneW } = project(ent.lane, ent.z);

      if (ent.type === "block") {
        const w = laneW * 0.72;
        const h = 44 * scale;
        ctx.fillStyle = "#1f1212";
        ctx.strokeStyle = "#ff3b2f";
        ctx.lineWidth = Math.max(1.5, 2.2 * scale);
        ctx.fillRect(x - w / 2, y - h, w, h);
        ctx.strokeRect(x - w / 2, y - h, w, h);
        // Inner warning stripe
        ctx.fillStyle = "#ff3b2f";
        ctx.fillRect(x - w * 0.36, y - h * 0.58, w * 0.72, Math.max(2, 5 * scale));
      } else if (ent.type === "low") {
        const w = laneW * 0.8;
        const h = 16 * scale;
        const lift = 6 * scale;
        ctx.fillStyle = "#ff3b2f";
        ctx.fillRect(x - w / 2, y - lift - h, w, h);
        ctx.fillStyle = "#fafafa";
        ctx.fillRect(x - w * 0.42, y - lift - h * 0.55, w * 0.84, Math.max(1.5, 2.5 * scale));
        // Side posts
        ctx.fillStyle = "#3f3f46";
        ctx.fillRect(x - w / 2, y - lift - h - 4 * scale, 4 * scale, h + lift + 4 * scale);
        ctx.fillRect(x + w / 2 - 4 * scale, y - lift - h - 4 * scale, 4 * scale, h + lift + 4 * scale);
      } else if (ent.type === "fragment") {
        const r = 15 * scale;
        const cy = y - 22 * scale;
        ctx.fillStyle = "#fafafa";
        ctx.strokeStyle = "#09090b";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(x, cy - r);
        ctx.lineTo(x + r * 0.85, cy);
        ctx.lineTo(x, cy + r);
        ctx.lineTo(x - r * 0.85, cy);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = "#ff3b2f";
        ctx.beginPath();
        ctx.moveTo(x, cy - r * 0.45);
        ctx.lineTo(x + r * 0.38, cy);
        ctx.lineTo(x, cy + r * 0.45);
        ctx.lineTo(x - r * 0.38, cy);
        ctx.closePath();
        ctx.fill();
      } else if (ent.type === "core") {
        const r = 17 * scale;
        const cy = y - 24 * scale;
        ctx.fillStyle = "rgba(255, 59, 47, 0.25)";
        ctx.beginPath();
        ctx.arc(x, cy, r * 1.45, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = "#1f1212";
        ctx.strokeStyle = "#ff3b2f";
        ctx.lineWidth = Math.max(1.8, 2.6 * scale);
        ctx.beginPath();
        ctx.arc(x, cy, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = "#fafafa";
        ctx.beginPath();
        ctx.arc(x, cy, r * 0.4, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 4. Draw Player Runner Ship (distinct white/red marker)
    const pProj = project(playerX, 0.89);
    const px = pProj.x;
    const groundY = pProj.y;
    const py = groundY - jumpHeight * (54 * pProj.scale);
    const s = pProj.scale;

    // Ground shadow shrinks during jump
    ctx.fillStyle = "rgba(255, 59, 47, 0.28)";
    ctx.beginPath();
    ctx.ellipse(px, groundY, (32 - jumpHeight * 12) * s, (7 - jumpHeight * 2.5) * s, 0, 0, Math.PI * 2);
    ctx.fill();

    // Subtle banking tilt when moving between lanes
    const tilt = (playerLane - playerX) * 0.24;
    ctx.save();
    ctx.translate(px, py - 24 * s);
    ctx.rotate(tilt);

    ctx.fillStyle = "#ff3b2f";
    ctx.strokeStyle = "#fafafa";
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(0, -28 * s);
    ctx.lineTo(24 * s, 18 * s);
    ctx.lineTo(0, 8 * s);
    ctx.lineTo(-24 * s, 18 * s);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#09090b";
    ctx.beginPath();
    ctx.arc(0, -4 * s, 4 * s, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // 5. Particles & score popups
    for (const p of particles) {
      ctx.globalAlpha = Math.max(0, p.life / p.maxLife);
      ctx.fillStyle = p.color;
      ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
    }
    ctx.globalAlpha = 1;

    ctx.font = "800 13px ui-monospace, Menlo, Consolas, monospace";
    ctx.textAlign = "center";
    for (const pop of popups) {
      ctx.globalAlpha = Math.max(0, pop.life / pop.maxLife);
      ctx.fillStyle = pop.color;
      ctx.fillText(pop.text, pop.x, pop.y);
    }
    ctx.globalAlpha = 1;

    // Brief subtle core-collect flash
    if (flashAlpha > 0 && !isReducedMotion) {
      ctx.fillStyle = `rgba(255, 59, 47, ${flashAlpha})`;
      ctx.fillRect(0, 0, viewW, viewH);
    }

    ctx.restore();
  }

  function loop(now) {
    if (mode !== "playing") return;
    const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameAt) / 1000));
    lastFrameAt = now;
    update(dt);
    if (mode === "playing") {
      render();
      rafId = window.requestAnimationFrame(loop);
    }
  }

  // Event wiring: Buttons
  $("btn-start").addEventListener("click", startRun);
  $("btn-pause").addEventListener("click", togglePause);
  $("btn-resume").addEventListener("click", togglePause);
  $("btn-restart-pause").addEventListener("click", startRun);
  $("btn-exit").addEventListener("click", exitToTitle);
  $("btn-play-again").addEventListener("click", startRun);
  $("btn-go-home").addEventListener("click", exitToTitle);

  // Mobile touch buttons
  $("touch-left").addEventListener("pointerdown", (e) => {
    e.preventDefault();
    moveLane(-1);
  });
  $("touch-right").addEventListener("pointerdown", (e) => {
    e.preventDefault();
    moveLane(1);
  });
  $("touch-jump").addEventListener("pointerdown", (e) => {
    e.preventDefault();
    triggerJump();
  });

  // Swipe gestures on arena
  let touchStartX = null;
  let touchStartY = null;
  arena.addEventListener("pointerdown", (e) => {
    if (mode !== "playing" || e.target.closest("#overlay-pause")) return;
    touchStartX = e.clientX;
    touchStartY = e.clientY;
  });
  arena.addEventListener("pointerup", (e) => {
    if (touchStartX === null || touchStartY === null || mode !== "playing") return;
    const dx = e.clientX - touchStartX;
    const dy = e.clientY - touchStartY;
    touchStartX = null;
    touchStartY = null;
    if (Math.abs(dx) < 22 && Math.abs(dy) < 22) return;
    if (Math.abs(dx) > Math.abs(dy)) {
      moveLane(dx > 0 ? 1 : -1);
    } else if (dy < -24) {
      triggerJump();
    }
  });

  // Keyboard controls
  window.addEventListener("keydown", (e) => {
    const k = e.key;
    if (mode === "start" && (k === "Enter" || k === " ")) {
      e.preventDefault();
      startRun();
      return;
    }
    if (mode === "gameover" && (k === "r" || k === "R" || k === "Enter")) {
      e.preventDefault();
      startRun();
      return;
    }
    if (k === "Escape" || k === "p" || k === "P") {
      if (mode === "playing" || mode === "paused") {
        e.preventDefault();
        togglePause();
      }
      return;
    }
    if (mode !== "playing") return;
    if (k === "ArrowLeft" || k === "a" || k === "A") {
      e.preventDefault();
      moveLane(-1);
    } else if (k === "ArrowRight" || k === "d" || k === "D") {
      e.preventDefault();
      moveLane(1);
    } else if (k === " " || k === "ArrowUp" || k === "w" || k === "W") {
      e.preventDefault();
      triggerJump();
    }
  });

  // Auto-pause when tab loses visibility
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && mode === "playing") {
      togglePause();
    }
  });

  // Responsive canvas sizing
  window.addEventListener("resize", resizeCanvas);
  if (typeof window.ResizeObserver === "function") {
    new window.ResizeObserver(resizeCanvas).observe(arena);
  }

  // Initial state
  bestScore = readBest();
  updateHud();
  setScreen("start");
})();
