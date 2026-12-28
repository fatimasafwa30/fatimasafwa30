import {
  CONFIG,
  BOOT_LINES,
  LEVELS,
  DEPLOY_STEPS,
  UNLOCKED_PROJECTS,
} from "./data.js";

const reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
let isReducedMotion = reducedMotionQuery.matches;
if (reducedMotionQuery.addEventListener) {
  reducedMotionQuery.addEventListener("change", (e) => {
    isReducedMotion = e.matches;
  });
}

// Persistent state
const state = {
  mode: "standard", // "standard" | "challenge"
  view: "boot", // "boot" | "console" | "task" | "deploy" | "unlock"
  selectedLevelIdx: 0,
  completedLevels: new Set(),
  currentTaskIdx: 0,
  taskSolved: false,
  taskHadWrongAttempt: false,
  taskHintUsed: false,
  score: 0,
  hintsUsed: 0,
  firstTryCorrect: 0,
  totalTasks: LEVELS.reduce((sum, l) => sum + l.tasks.length, 0),
  elapsedSeconds: 0,
  challengeRemaining: CONFIG.challengeSeconds,
  timerExpired: false,
  timerId: null,
};

// DOM refs
const $ = (id) => document.getElementById(id);
const views = {
  boot: $("view-boot"),
  console: $("view-console"),
  task: $("view-task"),
  deploy: $("view-deploy"),
  unlock: $("view-unlock"),
};

const bootLog = $("boot-log");
const statusText = $("status-text");
const scorePill = $("score-pill");
const timerPill = $("timer-pill");
const activeModeBadge = $("active-mode-badge");
const bestScoreNote = $("best-score-note");
const levelGrid = $("level-grid");
const termOutput = $("term-output");
const termForm = $("term-form");
const termInput = $("term-input");
const railSteps = Array.from(document.querySelectorAll(".rail-step"));
const modeButtons = Array.from(document.querySelectorAll(".mode-btn"));

function readLocalBest() {
  try {
    const raw = window.localStorage.getItem(CONFIG.storageKey);
    const val = raw ? Number(raw) : 0;
    return Number.isFinite(val) && val > 0 ? val : 0;
  } catch {
    return 0;
  }
}

function saveLocalBest(score) {
  const prev = readLocalBest();
  const next = Math.max(prev, score);
  try {
    window.localStorage.setItem(CONFIG.storageKey, String(next));
  } catch {
    // Ignore private-browsing storage errors cleanly
  }
  return next;
}

function formatTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

function showBestOnBoot() {
  const best = readLocalBest();
  if (best > 0) {
    bestScoreNote.textContent = `Local personal best on this device: ${best} pts`;
    bestScoreNote.classList.remove("hidden");
  }
}

function appendLine(container, tag, text, cls = "") {
  const p = document.createElement("p");
  p.className = "log-line";
  if (tag) {
    const span = document.createElement("span");
    span.className = "log-tag";
    span.textContent = `[${tag}] `;
    p.appendChild(span);
  }
  const msg = document.createElement("span");
  msg.className = cls || "log-ok";
  msg.textContent = text;
  p.appendChild(msg);
  container.appendChild(p);
  container.scrollTop = container.scrollHeight;
}

function runBootSequence() {
  bootLog.innerHTML = "";
  if (isReducedMotion) {
    BOOT_LINES.forEach((l) => appendLine(bootLog, l.tag, l.text));
    return;
  }
  BOOT_LINES.forEach((l, i) => {
    window.setTimeout(() => appendLine(bootLog, l.tag, l.text), 110 * (i + 1));
  });
}

function levelUnlocked(idx) {
  if (idx === 0) return true;
  return state.completedLevels.has(LEVELS[idx - 1].id);
}

function setView(name) {
  state.view = name;
  Object.entries(views).forEach(([k, el]) => {
    el.classList.toggle("hidden", k !== name);
  });

  const showHud = name === "console" || name === "task" || name === "deploy";
  scorePill.classList.toggle("hidden", !showHud);
  timerPill.classList.toggle("hidden", !(showHud && state.mode === "challenge"));

  if (name === "boot") statusText.textContent = "STANDBY";
  else if (name === "console") statusText.textContent = "ONLINE";
  else if (name === "task") statusText.textContent = `LEVEL ${LEVELS[state.selectedLevelIdx].id}`;
  else if (name === "deploy") statusText.textContent = "DEPLOYING";
  else if (name === "unlock") statusText.textContent = "UNLOCKED";

  updateScoreUI();
  updateRail();
}

function updateScoreUI() {
  scorePill.textContent = `${state.score} PTS`;
  if (state.mode === "challenge") {
    timerPill.textContent = formatTime(state.challengeRemaining);
    timerPill.classList.toggle("is-urgent", state.challengeRemaining <= 30);
  }
}

function updateRail() {
  railSteps.forEach((step) => {
    const stage = step.dataset.stage;
    step.classList.remove("is-active", "is-done");
    if (stage === "boot") {
      if (state.view === "boot") step.classList.add("is-active");
      else step.classList.add("is-done");
      return;
    }
    if (stage === "unlock") {
      if (state.view === "unlock") step.classList.add("is-active");
      return;
    }
    if (state.completedLevels.has(stage)) {
      step.classList.add("is-done");
    }
    if (
      (state.view === "task" || state.view === "console") &&
      LEVELS[state.selectedLevelIdx]?.id === stage
    ) {
      step.classList.add("is-active");
    }
  });
}

function startTimerIfNeeded() {
  if (state.timerId !== null) return;
  state.timerId = window.setInterval(() => {
    if (state.view === "boot" || state.view === "unlock" || state.view === "deploy") {
      return;
    }
    state.elapsedSeconds += 1;
    if (state.mode === "challenge" && state.challengeRemaining > 0) {
      state.challengeRemaining -= 1;
      if (state.challengeRemaining === 0) {
        state.timerExpired = true;
      }
      updateScoreUI();
    }
  }, 1000);
}

function stopTimer() {
  if (state.timerId !== null) {
    window.clearInterval(state.timerId);
    state.timerId = null;
  }
}

function setMode(nextMode) {
  state.mode = nextMode === "challenge" ? "challenge" : "standard";
  modeButtons.forEach((btn) => {
    const active = btn.dataset.mode === state.mode;
    btn.classList.toggle("is-selected", active);
    btn.setAttribute("aria-pressed", String(active));
  });
  activeModeBadge.textContent =
    state.mode === "challenge" ? "MODE: CHALLENGE (2:30)" : "MODE: STANDARD";
  updateScoreUI();
}

function renderLevels() {
  levelGrid.innerHTML = "";
  LEVELS.forEach((lvl, idx) => {
    const done = state.completedLevels.has(lvl.id);
    const unlocked = levelUnlocked(idx);
    const stateLabel = done ? "CLEARED" : unlocked ? "READY" : "LOCKED";

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "level-card" + (idx === state.selectedLevelIdx ? " is-selected" : "");
    btn.setAttribute("role", "listitem");
    btn.setAttribute("aria-pressed", String(idx === state.selectedLevelIdx));
    btn.innerHTML = `
      <div class="level-card-top">
        <span class="level-num">${lvl.code}</span>
        <span class="state-chip ${done ? "state-done" : unlocked ? "state-ready" : ""}">${stateLabel}</span>
      </div>
      <h3 class="level-title">${lvl.title}</h3>
      <p class="level-summary">${lvl.summary}</p>
    `;
    btn.addEventListener("click", () => selectLevel(idx, true));
    levelGrid.appendChild(btn);
  });
}

function selectLevel(idx, echoToTerminal = false) {
  if (idx < 0 || idx >= LEVELS.length) return;
  state.selectedLevelIdx = idx;
  const lvl = LEVELS[idx];
  const done = state.completedLevels.has(lvl.id);
  const unlocked = levelUnlocked(idx);

  $("brief-code").textContent = lvl.code;
  $("brief-title").textContent = lvl.title;
  $("brief-state").textContent = done ? "CLEARED" : unlocked ? "READY" : "LOCKED";
  $("brief-state").className = `state-chip ${done ? "state-done" : unlocked ? "state-ready" : ""}`;
  $("brief-desc").textContent = lvl.description;
  $("brief-tasks").textContent = `${lvl.tasks.length} ${lvl.tasks.length === 1 ? "task" : "tasks"}`;
  $("brief-score").textContent = `+${CONFIG.basePoints} / task`;

  const launchBtn = $("btn-launch-level");
  const note = $("brief-note");
  if (done) {
    launchBtn.disabled = false;
    launchBtn.querySelector("span").textContent = `Review ${lvl.code}`;
    note.textContent = "Already cleared — replay for practice.";
  } else if (unlocked) {
    launchBtn.disabled = false;
    launchBtn.querySelector("span").textContent = `Launch ${lvl.code}`;
    note.textContent = "Answer every task accurately to unlock the next gate.";
  } else {
    launchBtn.disabled = true;
    launchBtn.querySelector("span").textContent = `${lvl.code} Locked`;
    note.textContent = `Clear LEVEL ${LEVELS[idx - 1].id} first to unlock.`;
  }

  renderLevels();
  updateRail();
  if (echoToTerminal) {
    appendLine(termOutput, lvl.id, `Selected ${lvl.title} (${$("brief-state").textContent})`, "log-dim");
  }
}

function openConsole() {
  startTimerIfNeeded();
  setView("console");
  selectLevel(state.selectedLevelIdx, false);
  if (termOutput.childElementCount === 0) {
    appendLine(termOutput, "SYS", `Session initialized in ${state.mode.toUpperCase()} mode.`);
    appendLine(termOutput, "INFO", "Type 'start' to begin Level 01 or 'help' for commands.", "log-dim");
  }
}

function launchLevel(idx) {
  if (!levelUnlocked(idx)) {
    appendLine(termOutput, "LOCK", `Clear LEVEL ${LEVELS[idx - 1].id} before opening LEVEL ${LEVELS[idx].id}.`, "log-dim");
    return;
  }
  state.selectedLevelIdx = idx;
  state.currentTaskIdx = 0;
  startTimerIfNeeded();
  renderTask();
  setView("task");
}

function renderTask() {
  const lvl = LEVELS[state.selectedLevelIdx];
  const task = lvl.tasks[state.currentTaskIdx];
  state.taskSolved = false;
  state.taskHadWrongAttempt = false;
  state.taskHintUsed = false;

  $("task-level-code").textContent = `${lvl.code} · ${lvl.title.toUpperCase()}`;
  $("task-label").textContent = task.label;
  $("task-progress-chip").textContent = `TASK ${state.currentTaskIdx + 1} / ${lvl.tasks.length}`;
  $("task-prompt").textContent = task.prompt;

  const codeWrap = $("task-code-wrap");
  if (task.code) {
    codeWrap.classList.remove("hidden");
    $("task-code-lang").textContent = task.lang || "code";
    $("task-code").textContent = task.code;
  } else {
    codeWrap.classList.add("hidden");
    $("task-code").textContent = "";
  }

  const hintBtn = $("btn-hint");
  const hintBox = $("task-hint-box");
  hintBtn.disabled = false;
  hintBtn.textContent = `Show Hint (-${CONFIG.hintPenalty} pts)`;
  hintBox.classList.add("hidden");
  hintBox.textContent = "";

  const feedback = $("task-feedback");
  feedback.classList.add("hidden");
  feedback.className = "feedback-box hidden";
  feedback.innerHTML = "";

  const nextBtn = $("btn-next-task");
  nextBtn.classList.add("hidden");

  const optsEl = $("task-options");
  optsEl.innerHTML = "";
  task.options.forEach((opt) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "option-btn";
    b.dataset.optionId = opt.id;
    const key = document.createElement("span");
    key.className = "option-key";
    key.textContent = opt.id.toUpperCase();
    const txt = document.createElement("span");
    txt.textContent = opt.text;
    b.append(key, txt);
    b.addEventListener("click", () => handleAnswer(opt.id, b));
    optsEl.appendChild(b);
  });
}

function handleAnswer(optionId, btn) {
  if (state.taskSolved) return;
  const lvl = LEVELS[state.selectedLevelIdx];
  const task = lvl.tasks[state.currentTaskIdx];
  const feedback = $("task-feedback");

  if (optionId === task.correct) {
    state.taskSolved = true;
    const alreadyCleared = state.completedLevels.has(lvl.id);

    if (!alreadyCleared) {
      let earned = CONFIG.basePoints;
      if (state.taskHintUsed) earned -= CONFIG.hintPenalty;
      if (!state.taskHadWrongAttempt) state.firstTryCorrect += 1;
      state.score = Math.max(0, state.score + earned);
    }

    btn.classList.add("is-correct");
    Array.from($("task-options").querySelectorAll(".option-btn")).forEach((el) => {
      el.disabled = true;
    });
    $("btn-hint").disabled = true;

    feedback.className = "feedback-box feedback-ok";
    const strong = document.createElement("strong");
    strong.textContent = alreadyCleared
      ? "VERIFIED (PRACTICE REVIEW)"
      : state.taskHintUsed
        ? `VERIFIED · +${CONFIG.basePoints - CONFIG.hintPenalty} PTS (hint applied)`
        : `VERIFIED · +${CONFIG.basePoints} PTS`;
    const body = document.createElement("span");
    body.textContent = task.explanation;
    feedback.innerHTML = "";
    feedback.append(strong, body);
    feedback.classList.remove("hidden");

    const nextBtn = $("btn-next-task");
    const isLastTask = state.currentTaskIdx === lvl.tasks.length - 1;
    const isLastLevel = state.selectedLevelIdx === LEVELS.length - 1;
    if (!isLastTask) {
      $("btn-next-label").textContent = "Next Task";
    } else if (!isLastLevel) {
      $("btn-next-label").textContent = `Proceed to LEVEL ${LEVELS[state.selectedLevelIdx + 1].id}`;
    } else {
      $("btn-next-label").textContent = "Run Final Deployment";
    }
    nextBtn.classList.remove("hidden");
    nextBtn.focus();
    updateScoreUI();
  } else {
    state.taskHadWrongAttempt = true;
    if (!state.completedLevels.has(lvl.id)) {
      state.score = Math.max(0, state.score - CONFIG.wrongPenalty);
    }
    btn.classList.add("is-wrong");
    btn.disabled = true;

    feedback.className = "feedback-box feedback-err";
    const strong = document.createElement("strong");
    strong.textContent = state.completedLevels.has(lvl.id)
      ? "INCORRECT — TRY AGAIN"
      : `INCORRECT (-${CONFIG.wrongPenalty} PTS) — TRY AGAIN`;
    const body = document.createElement("span");
    body.textContent = "Review the code or scenario carefully and pick another option (or use the hint).";
    feedback.innerHTML = "";
    feedback.append(strong, body);
    feedback.classList.remove("hidden");
    updateScoreUI();
  }
}

function advanceAfterTask() {
  const lvl = LEVELS[state.selectedLevelIdx];
  if (state.currentTaskIdx < lvl.tasks.length - 1) {
    state.currentTaskIdx += 1;
    renderTask();
    return;
  }

  // Mark level cleared
  state.completedLevels.add(lvl.id);
  appendLine(termOutput, "PASS", `Cleared ${lvl.code}: ${lvl.title}`);

  if (state.selectedLevelIdx < LEVELS.length - 1) {
    const nextIdx = state.selectedLevelIdx + 1;
    selectLevel(nextIdx, false);
    launchLevel(nextIdx);
    return;
  }

  // Validate ALL levels truly cleared before deployment sequence
  const allCleared = LEVELS.every((l) => state.completedLevels.has(l.id));
  if (!allCleared) {
    const firstMissing = LEVELS.findIndex((l) => !state.completedLevels.has(l.id));
    selectLevel(firstMissing, true);
    openConsole();
    return;
  }

  runDeploymentSequence();
}

function runDeploymentSequence() {
  stopTimer();
  setView("deploy");
  const log = $("deploy-log");
  const bar = $("deploy-bar");
  const pct = $("deploy-pct");
  log.innerHTML = "";
  bar.style.width = "0%";
  pct.textContent = "0%";

  if (isReducedMotion) {
    DEPLOY_STEPS.forEach((step) => appendLine(log, "PASS", step));
    bar.style.width = "100%";
    pct.textContent = "100%";
    showUnlockScreen();
    return;
  }

  DEPLOY_STEPS.forEach((step, idx) => {
    window.setTimeout(() => {
      appendLine(log, "PASS", step);
      const p = Math.round(((idx + 1) / DEPLOY_STEPS.length) * 100);
      bar.style.width = `${p}%`;
      pct.textContent = `${p}%`;
      if (idx === DEPLOY_STEPS.length - 1) {
        window.setTimeout(showUnlockScreen, 550);
      }
    }, 420 * (idx + 1));
  });
}

function showUnlockScreen() {
  if (state.mode === "challenge" && !state.timerExpired && state.challengeRemaining > 0) {
    state.score += state.challengeRemaining * CONFIG.timeBonusPerSec;
  }

  const best = saveLocalBest(state.score);
  const accuracy = Math.round((state.firstTryCorrect / state.totalTasks) * 100);

  $("res-score").textContent = String(state.score);
  $("res-accuracy").textContent = `${accuracy}%`;
  $("res-time").textContent = formatTime(state.elapsedSeconds);
  $("res-hints").textContent = String(state.hintsUsed);
  $("res-best").textContent = String(best);

  $("unlock-sub").textContent =
    state.mode === "challenge"
      ? state.timerExpired
        ? "All four engineering gates validated (timer expired, no time bonus). Verified project directory unlocked below."
        : `All four engineering gates validated with ${formatTime(state.challengeRemaining)} remaining (+${state.challengeRemaining * CONFIG.timeBonusPerSec} time bonus).`
      : "All four engineering gates validated. Verified project directory unlocked below.";

  const grid = $("unlock-projects");
  grid.innerHTML = "";
  UNLOCKED_PROJECTS.forEach((proj) => {
    const card = document.createElement("article");
    card.className = "project-card";

    const stackHtml = proj.stack.map((t) => `<span class="stack-tag">${t}</span>`).join("");
    const noteHtml = proj.note ? `<p class="proj-note">${proj.note}</p>` : "";
    card.innerHTML = `
      <div class="proj-head">
        <h4 class="proj-name">${proj.name}</h4>
        <span class="state-chip ${proj.badge === "TEAM OF 3" ? "state-ready" : ""}">${proj.badge}</span>
      </div>
      <p class="proj-desc">${proj.description}</p>
      <p class="proj-role"><strong>Contribution:</strong> ${proj.contribution}</p>
      ${noteHtml}
      <div class="stack-tags">${stackHtml}</div>
      <div class="proj-links">
        <a href="${proj.demo}" target="_blank" rel="noopener noreferrer">Live Demo ↗</a>
        <a href="${proj.repo}" target="_blank" rel="noopener noreferrer">Repository ↗</a>
      </div>
    `;
    grid.appendChild(card);
  });

  setView("unlock");
  $("btn-replay").focus();
}

function resetGame() {
  stopTimer();
  state.completedLevels.clear();
  state.selectedLevelIdx = 0;
  state.currentTaskIdx = 0;
  state.taskSolved = false;
  state.taskHadWrongAttempt = false;
  state.taskHintUsed = false;
  state.score = 0;
  state.hintsUsed = 0;
  state.firstTryCorrect = 0;
  state.elapsedSeconds = 0;
  state.challengeRemaining = CONFIG.challengeSeconds;
  state.timerExpired = false;
  termOutput.innerHTML = "";
  showBestOnBoot();
  setView("boot");
  runBootSequence();
}

function runCommand(raw) {
  const input = raw.trim();
  if (!input) return;
  appendLine(termOutput, "", `safwa@sys:~$ ${input}`, "log-cmd");
  const cmd = input.toLowerCase();

  if (cmd === "help") {
    appendLine(termOutput, "CMD", "help, levels, status, start, open 01..04, mode standard|challenge, clear, boot", "log-dim");
  } else if (cmd === "levels") {
    LEVELS.forEach((l, i) => {
      const st = state.completedLevels.has(l.id) ? "CLEARED" : levelUnlocked(i) ? "READY" : "LOCKED";
      appendLine(termOutput, l.id, `${l.title} — ${st}`, "log-dim");
    });
  } else if (cmd === "status") {
    appendLine(termOutput, "SYS", `mode=${state.mode} | cleared=${state.completedLevels.size}/4 | score=${state.score} | hints=${state.hintsUsed}`);
  } else if (cmd === "clear") {
    termOutput.innerHTML = "";
  } else if (cmd === "boot") {
    setView("boot");
  } else if (cmd === "mode standard" || cmd === "mode challenge") {
    setMode(cmd.split(" ")[1]);
    appendLine(termOutput, "OK", `Mode switched to ${state.mode.toUpperCase()}.`);
  } else if (cmd === "start") {
    const nextIdx = LEVELS.findIndex((l) => !state.completedLevels.has(l.id));
    launchLevel(nextIdx === -1 ? 0 : nextIdx);
  } else if (/^open\s+0?[1-4]$/.test(cmd)) {
    const idx = Number(cmd.replace(/\D/g, "")) - 1;
    selectLevel(idx, true);
  } else {
    appendLine(termOutput, "ERR", `Unknown command: '${input}'. Try 'help'.`, "log-dim");
  }
}

// Event listeners
modeButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    setMode(btn.dataset.mode);
    if (state.view === "console") {
      appendLine(termOutput, "OK", `Mode switched to ${state.mode.toUpperCase()}.`);
    }
  });
});

$("btn-init").addEventListener("click", openConsole);
$("btn-open-terminal").addEventListener("click", openConsole);
$("btn-back-boot").addEventListener("click", () => setView("boot"));
$("btn-exit-console").addEventListener("click", openConsole);
$("btn-launch-level").addEventListener("click", () => launchLevel(state.selectedLevelIdx));
$("btn-next-task").addEventListener("click", advanceAfterTask);
$("btn-replay").addEventListener("click", resetGame);
$("btn-clear-term").addEventListener("click", () => {
  termOutput.innerHTML = "";
});

$("btn-hint").addEventListener("click", () => {
  if (state.taskHintUsed || state.taskSolved) return;
  const task = LEVELS[state.selectedLevelIdx].tasks[state.currentTaskIdx];
  state.taskHintUsed = true;
  if (!state.completedLevels.has(LEVELS[state.selectedLevelIdx].id)) {
    state.hintsUsed += 1;
  }
  const box = $("task-hint-box");
  box.textContent = `Hint: ${task.hint}`;
  box.classList.remove("hidden");
  $("btn-hint").disabled = true;
});

termForm.addEventListener("submit", (e) => {
  e.preventDefault();
  runCommand(termInput.value);
  termInput.value = "";
});

document.querySelectorAll(".cmd-chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    runCommand(chip.dataset.cmd);
    if (state.view === "console") termInput.focus();
  });
});

// Keyboard shortcuts during active task (A-D select, Enter advances after solving)
window.addEventListener("keydown", (e) => {
  if (state.view !== "task") return;
  const k = e.key.toLowerCase();
  if (!state.taskSolved && ["a", "b", "c", "d"].includes(k)) {
    const btn = $("task-options").querySelector(`[data-option-id="${k}"]`);
    if (btn && !btn.disabled) {
      e.preventDefault();
      btn.click();
    }
  } else if (state.taskSolved && e.key === "Enter" && document.activeElement !== $("btn-next-task")) {
    e.preventDefault();
    advanceAfterTask();
  }
});

// Initialize
setMode("standard");
showBestOnBoot();
setView("boot");
runBootSequence();
