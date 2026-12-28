import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const START_MARKER = "<!-- GUESTBOOK:START -->";
const END_MARKER = "<!-- GUESTBOOK:END -->";
const MAX_DISPLAY = 30;
// Official GitHub username constraints: 1-39 chars, alphanumeric or single hyphens, no leading/trailing hyphen
const USERNAME_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/;

export function isValidUsername(login) {
  if (typeof login !== "string") return false;
  if (login.length === 0 || login.length > 39) return false;
  if (login.includes("--")) return false;
  return USERNAME_RE.test(login);
}

export function isBotUser(user) {
  if (!user || typeof user !== "object") return true;
  if (user.type === "Bot") return true;
  if (typeof user.login === "string" && user.login.toLowerCase().endsWith("[bot]")) {
    return true;
  }
  return false;
}

export function isShipIssue(issue) {
  if (!issue || typeof issue !== "object") return false;
  if (issue.pull_request) return false;
  if (typeof issue.title !== "string") return false;
  return issue.title.trim().toLowerCase().startsWith("ship:");
}

export function renderWall(entries) {
  const shown = entries.slice(0, MAX_DISPLAY);
  if (shown.length === 0) {
    return "> **Contributors wall** — *No names shipped yet. Be the first visitor on the wall!*";
  }

  const items = shown.map((entry) => {
    const u = entry.username;
    if (!isValidUsername(u)) {
      throw new Error(`Refusing to render invalid username: ${u}`);
    }
    const url = `https://github.com/${u}`;
    const avatar = `https://github.com/${u}.png?size=48`;
    return `<a href="${url}"><img src="${avatar}" width="22" height="22" alt="" align="absmiddle" /> <strong>@${u}</strong></a>`;
  });

  const caption =
    entries.length > MAX_DISPLAY
      ? `<sub>Showing latest ${shown.length} of ${entries.length} visitors · newest first · no duplicates</sub>`
      : `<sub>${shown.length} ${shown.length === 1 ? "visitor" : "visitors"} · newest first · no duplicates</sub>`;

  return [
    `<p align="center">\n  ${items.join("\n  &nbsp;&nbsp;·&nbsp;&nbsp;\n  ")}\n</p>`,
    `<p align="center">${caption}</p>`,
  ].join("\n");
}

export function updateReadmeContent(readme, wallMarkdown) {
  const startIdx = readme.indexOf(START_MARKER);
  const endIdx = readme.indexOf(END_MARKER);
  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
    throw new Error("Could not locate GUESTBOOK markers in README.md");
  }
  const before = readme.slice(0, startIdx + START_MARKER.length);
  const after = readme.slice(endIdx);
  return `${before}\n${wallMarkdown}\n${after}`;
}

export async function processGuestbookEvent({
  event,
  readmePath,
  dataPath,
  nowIso = new Date().toISOString(),
  apiCall = null,
}) {
  const issue = event?.issue;
  if (!isShipIssue(issue)) {
    return { action: "ignored", reason: "not-ship-issue", changed: false };
  }

  if (isBotUser(issue.user)) {
    return { action: "ignored", reason: "bot-user", changed: false };
  }

  const username = issue.user?.login;
  if (!isValidUsername(username)) {
    return { action: "ignored", reason: "invalid-username", changed: false };
  }

  const issueNumber = Number(issue.number);
  if (!Number.isInteger(issueNumber) || issueNumber <= 0) {
    return { action: "ignored", reason: "invalid-issue-number", changed: false };
  }

  // Load existing unique entries (newest first)
  let entries = [];
  if (fs.existsSync(dataPath)) {
    const raw = fs.readFileSync(dataPath, "utf8").trim();
    if (raw.length > 0) {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) {
        throw new Error("guestbook.json must contain a JSON array");
      }
      entries = parsed.filter(
        (item) => item && typeof item.username === "string" && isValidUsername(item.username)
      );
    }
  }

  // Deduplicate case-insensitively
  const lower = username.toLowerCase();
  const alreadyPresent = entries.some((item) => item.username.toLowerCase() === lower);

  let changed = false;
  if (!alreadyPresent) {
    entries.unshift({ username, shipped_at: nowIso });
    // Keep strictly unique defensively
    const seen = new Set();
    entries = entries.filter((item) => {
      const key = item.username.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

    fs.mkdirSync(path.dirname(dataPath), { recursive: true });
    fs.writeFileSync(dataPath, JSON.stringify(entries, null, 2) + "\n", "utf8");

    const currentReadme = fs.readFileSync(readmePath, "utf8");
    const nextReadme = updateReadmeContent(currentReadme, renderWall(entries));
    if (nextReadme !== currentReadme) {
      fs.writeFileSync(readmePath, nextReadme, "utf8");
      changed = true;
    }
  }

  const commentBody = alreadyPresent
    ? `Hey @${username} — you're already on the contributors wall! Thanks for stopping by again.`
    : `Thanks for shipping your name, @${username}! You've been added to the contributors wall in the README.`;

  if (apiCall) {
    await apiCall({ issueNumber, commentBody });
  }

  return {
    action: alreadyPresent ? "duplicate" : "added",
    username,
    issueNumber,
    totalEntries: entries.length,
    displayedEntries: Math.min(entries.length, MAX_DISPLAY),
    changed,
    commentBody,
  };
}

function createGitHubApiCaller({ repository, token, apiBase = "https://api.github.com" }) {
  if (!repository || !/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(repository)) {
    throw new Error("Invalid GITHUB_REPOSITORY");
  }
  if (!token) {
    throw new Error("Missing GITHUB_TOKEN");
  }

  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "Content-Type": "application/json",
    "User-Agent": "fatimasafwa30-guestbook-bot",
    "X-GitHub-Api-Version": "2022-11-28",
  };

  return async ({ issueNumber, commentBody }) => {
    // 1. Thank the visitor (never includes issue title or body)
    const commentRes = await fetch(
      `${apiBase}/repos/${repository}/issues/${issueNumber}/comments`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ body: commentBody }),
      }
    );
    if (!commentRes.ok) {
      throw new Error(`Failed to comment on issue #${issueNumber}: ${commentRes.status}`);
    }

    // 2. Close the issue as completed
    const closeRes = await fetch(`${apiBase}/repos/${repository}/issues/${issueNumber}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ state: "closed", state_reason: "completed" }),
    });
    if (!closeRes.ok) {
      throw new Error(`Failed to close issue #${issueNumber}: ${closeRes.status}`);
    }
  };
}

function writeOutput(key, value) {
  const outputPath = process.env.GITHUB_OUTPUT;
  if (outputPath) {
    fs.appendFileSync(outputPath, `${key}=${value}\n`, "utf8");
  }
}

async function main() {
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (!eventPath) {
    throw new Error("GITHUB_EVENT_PATH is required");
  }

  const event = JSON.parse(fs.readFileSync(eventPath, "utf8"));
  const repoRoot = process.cwd();
  const readmePath = path.join(repoRoot, "README.md");
  const dataPath = path.join(repoRoot, ".github", "guestbook.json");

  const apiCall = createGitHubApiCaller({
    repository: process.env.GITHUB_REPOSITORY,
    token: process.env.GITHUB_TOKEN,
  });

  const result = await processGuestbookEvent({
    event,
    readmePath,
    dataPath,
    apiCall,
  });

  writeOutput("changed", result.changed ? "true" : "false");
  console.log(
    JSON.stringify({
      action: result.action,
      reason: result.reason ?? null,
      username: result.username ?? null,
      changed: result.changed,
      displayedEntries: result.displayedEntries ?? null,
    })
  );
}

// Run only when executed directly as a script
const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isDirectRun) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
