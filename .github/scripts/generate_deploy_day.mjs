import fs from "node:fs";
import path from "node:path";

const USERNAME_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/;
const COLORS = {
  0: "#18181b",
  1: "#4a1513",
  2: "#7f1f1a",
  3: "#c92a22",
  4: "#ff3b2f",
};
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function escapeXml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function levelFor(count) {
  if (count <= 0) return 0;
  if (count <= 2) return 1;
  if (count <= 5) return 2;
  if (count <= 10) return 3;
  return 4;
}

const QUERY = `query($login: String!) {
  user(login: $login) {
    createdAt
    contributionsCollection {
      contributionCalendar {
        totalContributions
        weeks {
          contributionDays {
            date
            contributionCount
            weekday
            color
          }
        }
      }
    }
  }
}`;

async function fetchRealCalendar(username, token) {
  if (!USERNAME_RE.test(username)) {
    throw new Error(`Invalid GitHub username: ${username}`);
  }
  if (!token) {
    throw new Error("GITHUB_TOKEN is required to query GitHub GraphQL contributionsCollection");
  }

  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "fatimasafwa30-deploy-day-bot",
    },
    body: JSON.stringify({ query: QUERY, variables: { login: username } }),
  });

  if (!res.ok) {
    throw new Error(`GitHub GraphQL returned HTTP ${res.status}`);
  }

  const json = await res.json();
  if (json.errors?.length) {
    const msgs = json.errors.map((e) => e.message).join("; ");
    throw new Error(`GitHub GraphQL error: ${msgs}`);
  }
  return json;
}

export function buildSvg(raw, username) {
  const user = raw?.data?.user;
  const cal = user?.contributionsCollection?.contributionCalendar;
  const weeks = cal?.weeks;
  if (!user || !cal || !Array.isArray(weeks) || weeks.length === 0) {
    throw new Error("Missing or empty contributionCalendar in GraphQL response");
  }

  const total = Number(cal.totalContributions);
  if (!Number.isInteger(total) || total < 0) {
    throw new Error(`Invalid totalContributions: ${cal.totalContributions}`);
  }

  const joinedDate = typeof user.createdAt === "string" ? user.createdAt.slice(0, 10) : "";
  const days = weeks.flatMap((w, wi) => w.contributionDays.map((d) => ({ ...d, weekIndex: wi })));
  if (days.length === 0) {
    throw new Error("No contribution days found");
  }

  const activeDays = days.filter((d) => d.contributionCount > 0);
  const peakDay = activeDays.reduce(
    (best, d) => (d.contributionCount > best.contributionCount ? d : best),
    { date: "", contributionCount: 0 }
  );
  const startDate = days[0].date;
  const endDate = days[days.length - 1].date;

  const CELL = 9;
  const GAP = 2.1;
  const STEP = CELL + GAP;
  const GRID_X = 50;
  const GRID_Y = 136;
  const GRID_W = (weeks.length - 1) * STEP + CELL;
  const GRID_END_X = GRID_X + GRID_W;
  const scanEndDx = +(GRID_END_X - GRID_X).toFixed(1);

  const monthLabels = [];
  let prevMonth = -1;
  for (let wi = 0; wi < weeks.length; wi++) {
    const firstDay = weeks[wi].contributionDays[0];
    if (!firstDay) continue;
    const m = Number(firstDay.date.slice(5, 7)) - 1;
    if (m !== prevMonth) {
      if (wi === 0 && Number(firstDay.date.slice(8, 10)) > 20) {
        prevMonth = m;
        continue;
      }
      const x = +(GRID_X + wi * STEP).toFixed(1);
      if (monthLabels.length === 0 || x - monthLabels[monthLabels.length - 1].x >= 32) {
        monthLabels.push({ x, label: MONTHS[m] });
      }
      prevMonth = m;
    }
  }

  let joinedWeek = -1;
  if (joinedDate) {
    for (const d of days) {
      if (d.date >= joinedDate) {
        joinedWeek = d.weekIndex;
        break;
      }
    }
  }
  const joinedX = joinedWeek > 0 ? +(GRID_X + joinedWeek * STEP - 1).toFixed(1) : -1;

  const activeWeeks = [...new Set(activeDays.map((d) => d.weekIndex))].sort((a, b) => a - b);
  const weekCssRules = activeWeeks
    .map((wi) => {
      const t = +(4 + (wi / Math.max(1, weeks.length - 1)) * 52).toFixed(2);
      const tStart = Math.max(0, +(t - 0.6).toFixed(2));
      const tPeak = +(t + 1.2).toFixed(2);
      return `      .w-${wi} { animation: wk-${wi} 15s ease-out infinite; }
      @keyframes wk-${wi} {
        0%, ${tStart}% { opacity: 0; transform: scale(0.8); }
        ${t}%         { opacity: 1; transform: scale(1.22); }
        ${tPeak}%, 91% { opacity: 1; transform: scale(1); }
        96%, 100%    { opacity: 0; transform: scale(0.9); }
      }`;
    })
    .join("\n");

  const baseCellsMarkup = days
    .map((d) => {
      const x = +(GRID_X + d.weekIndex * STEP).toFixed(1);
      const y = +(GRID_Y + d.weekday * STEP).toFixed(1);
      return `      <rect x="${x}" y="${y}" width="${CELL}" height="${CELL}" rx="2" fill="${COLORS[0]}" stroke="#232327" stroke-width="0.6"/>`;
    })
    .join("\n");

  const activeCellsMarkup = activeDays
    .map((d) => {
      const x = +(GRID_X + d.weekIndex * STEP).toFixed(1);
      const y = +(GRID_Y + d.weekday * STEP).toFixed(1);
      const fill = COLORS[levelFor(d.contributionCount)];
      const word = d.contributionCount === 1 ? "contribution" : "contributions";
      return `      <rect x="${x}" y="${y}" width="${CELL}" height="${CELL}" rx="2" fill="${fill}" class="active-tile w-${d.weekIndex}"><title>${escapeXml(d.date)}: ${d.contributionCount} ${word}</title></rect>`;
    })
    .join("\n");

  const monthMarkup = monthLabels
    .map(
      (m) =>
        `    <text x="${m.x}" y="127" class="font-mono txt-dim" font-size="11" font-weight="600">${m.label}</text>`
    )
    .join("\n");

  const joinedMarkup =
    joinedX >= 0
      ? `    <line x1="${joinedX}" y1="133" x2="${joinedX}" y2="214" stroke="#52525b" stroke-width="1" stroke-dasharray="3 3"/>
    <text x="${+(joinedX + 4).toFixed(1)}" y="224" class="font-mono txt-dim" font-size="10">joined ${escapeXml(joinedDate)}</text>`
      : "";

  const peakLabel = peakDay.date ? `peak ${peakDay.contributionCount} (${peakDay.date})` : "no peak yet";
  const contribWord = total === 1 ? "contribution" : "contributions";
  const safeUser = escapeXml(username);

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 680 286" width="100%" role="img" aria-labelledby="dd-title dd-desc">
  <title id="dd-title">Deploy day — ${total} real GitHub ${contribWord}</title>
  <desc id="dd-desc">Real GitHub contribution calendar for @${safeUser} from ${escapeXml(startDate)} to ${escapeXml(endDate)}. Total: ${total} ${contribWord} across ${activeDays.length} active days (${escapeXml(peakLabel)}). A red Deploy cursor sweeps across all ${weeks.length} weeks, lighting up active days, then displays the total and loops. Reduced motion displays the completed static graph.</desc>

  <defs>
    <style>
      .font-sans {
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif;
      }
      .font-mono {
        font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace;
      }
      .bg-canvas { fill: #09090b; }
      .card-shell { fill: #111113; stroke: #27272a; stroke-width: 1.5; }
      .txt-primary { fill: #fafafa; }
      .txt-secondary { fill: #e4e4e7; }
      .txt-muted { fill: #a1a1aa; }
      .txt-dim { fill: #71717a; }
      .txt-red { fill: #ff3b2f; }
      .txt-soft-red { fill: #f87171; }
      .grid-dot { fill: #27272a; }

      /* Safe static defaults (shown if reduced-motion is on or animations are unsupported) */
      .active-tile {
        transform-box: fill-box;
        transform-origin: center;
        opacity: 1;
        transform: scale(1);
      }
      .scanline { opacity: 0; }
      .status-sweeping { opacity: 0; }
      .status-synced { opacity: 1; }
      .total-sweeping { opacity: 0; }
      .total-final { opacity: 1; }
      .deploy-cursor { opacity: 1; transform: translate(598px, 50px); }

      /* 15-second loop: 4%-56% sweep, 56%-91% hold (5.25s), 91%-98% smooth reset */
      .scanline { animation: sweep-line 15s linear infinite; }
      @keyframes sweep-line {
        0%, 3.5%   { opacity: 0; transform: translate(0px, 0px); }
        4%         { opacity: 0.9; transform: translate(0px, 0px); }
        56%        { opacity: 0.9; transform: translate(${scanEndDx}px, 0px); }
        59%, 100%  { opacity: 0; transform: translate(${scanEndDx}px, 0px); }
      }

      .deploy-cursor { animation: sweep-cursor 15s linear infinite; }
      @keyframes sweep-cursor {
        0%, 2%     { opacity: 0; transform: translate(40px, 210px); }
        4%         { opacity: 1; transform: translate(${GRID_X}px, 208px); }
        56%        { opacity: 1; transform: translate(${+GRID_END_X.toFixed(1)}px, 208px); }
        60%, 91%   { opacity: 1; transform: translate(598px, 50px); }
        95%, 100%  { opacity: 0; transform: translate(598px, 50px); }
      }

      .status-sweeping { animation: st-sw 15s ease-in-out infinite; }
      .status-synced   { animation: st-sy 15s ease-in-out infinite; }
      @keyframes st-sw { 0%, 55% { opacity: 1; } 57%, 92% { opacity: 0; } 95%, 100% { opacity: 1; } }
      @keyframes st-sy { 0%, 55% { opacity: 0; } 57%, 92% { opacity: 1; } 95%, 100% { opacity: 0; } }

      .total-sweeping { animation: tot-sw 15s ease-in-out infinite; }
      .total-final    { animation: tot-fn 15s ease-in-out infinite; }
      @keyframes tot-sw { 0%, 55% { opacity: 1; } 57%, 92% { opacity: 0; } 95%, 100% { opacity: 1; } }
      @keyframes tot-fn { 0%, 55% { opacity: 0; transform: translate(0px, 4px); } 58%, 92% { opacity: 1; transform: translate(0px, 0px); } 96%, 100% { opacity: 0; transform: translate(0px, 4px); } }

      .dot-pulse { animation: dot-blink 1.1s ease-in-out infinite; }
      @keyframes dot-blink { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }

${weekCssRules}

      @media (prefers-reduced-motion: reduce) {
        .active-tile,
        .scanline,
        .deploy-cursor,
        .status-sweeping,
        .status-synced,
        .total-sweeping,
        .total-final,
        .dot-pulse {
          animation: none !important;
        }
        .active-tile { opacity: 1 !important; transform: scale(1) !important; }
        .scanline, .status-sweeping, .total-sweeping { opacity: 0 !important; }
        .status-synced, .total-final { opacity: 1 !important; transform: translate(0px, 0px) !important; }
        .deploy-cursor { opacity: 1 !important; transform: translate(598px, 50px) !important; }
      }
    </style>

    <pattern id="dd-dots" width="24" height="24" patternUnits="userSpaceOnUse">
      <circle cx="2" cy="2" r="1" class="grid-dot" opacity="0.6"/>
    </pattern>

    <filter id="dd-shadow" x="-30%" y="-30%" width="180%" height="180%">
      <feDropShadow dx="0" dy="3" stdDeviation="3" flood-color="#000000" flood-opacity="0.7"/>
    </filter>

    <clipPath id="dd-clip">
      <rect x="1.5" y="1.5" width="677" height="283" rx="15"/>
    </clipPath>
  </defs>

  <!-- Outer Obsidian Stage -->
  <rect x="0.75" y="0.75" width="678.5" height="284.5" rx="16" class="bg-canvas" stroke="#27272a" stroke-width="1.5"/>
  <g clip-path="url(#dd-clip)">
    <rect x="1.5" y="1.5" width="677" height="283" rx="15" fill="url(#dd-dots)" opacity="0.6"/>
    <rect x="28" y="0.75" width="128" height="2.5" rx="1.25" fill="#ff3b2f"/>

    <!-- Top Chrome Bar -->
    <circle cx="34" cy="26" r="4.5" fill="#27272a"/>
    <circle cx="50" cy="26" r="4.5" fill="#27272a"/>
    <circle cx="66" cy="26" r="4.5" fill="#ff3b2f"/>
    <text x="82" y="30" class="font-mono txt-muted" font-size="12.5" font-weight="500">deploy-day · ${escapeXml(startDate)} → ${escapeXml(endDate)}</text>

    <!-- Status Pills -->
    <g class="status-sweeping">
      <rect x="528" y="14" width="128" height="24" rx="12" fill="#18181b" stroke="#3f3f46" stroke-width="1.2"/>
      <circle cx="545" cy="26" r="4" fill="#ff3b2f" class="dot-pulse"/>
      <text x="598" y="30.5" text-anchor="middle" class="font-mono txt-muted" font-size="11.5" font-weight="700">SWEEPING</text>
    </g>
    <g class="status-synced">
      <rect x="528" y="14" width="128" height="24" rx="12" fill="#1f1212" stroke="#ff3b2f" stroke-width="1.2"/>
      <circle cx="545" cy="26" r="4" fill="#ff3b2f"/>
      <text x="598" y="30.5" text-anchor="middle" class="font-mono txt-secondary" font-size="11.5" font-weight="700">SYNCED</text>
    </g>
    <line x1="24" y1="47" x2="656" y2="47" stroke="#27272a" stroke-width="1"/>

    <!-- Title & Total Counter -->
    <text x="26" y="76" class="font-sans txt-primary" font-size="24" font-weight="800" letter-spacing="-0.4">Deploy day</text>
    <text x="26" y="96" class="font-mono txt-muted" font-size="12.5">Real GitHub contributions · @${safeUser} · ${weeks.length} weeks</text>

    <g class="total-sweeping">
      <text x="536" y="84" text-anchor="end" class="font-mono txt-dim" font-size="13" font-weight="600">scanning calendar…</text>
    </g>
    <g class="total-final">
      <text x="536" y="82" text-anchor="end" class="font-sans" font-size="28" font-weight="800">
        <tspan class="txt-red">${total}</tspan>
        <tspan class="txt-secondary" font-size="13.5" font-weight="600"> ${contribWord}</tspan>
      </text>
    </g>

    <!-- Contribution Grid Card -->
    <rect x="24" y="108" width="632" height="124" rx="12" class="card-shell"/>

    <!-- Month labels -->
${monthMarkup}

    <!-- Weekday labels -->
    <text x="39" y="154" text-anchor="end" class="font-mono txt-dim" font-size="10">M</text>
    <text x="39" y="176" text-anchor="end" class="font-mono txt-dim" font-size="10">W</text>
    <text x="39" y="198" text-anchor="end" class="font-mono txt-dim" font-size="10">F</text>

    <!-- Exact joined date marker -->
${joinedMarkup}

    <!-- Base zinc grid -->
    <g id="grid-base">
${baseCellsMarkup}
    </g>

    <!-- Real active day overlays (light up as Deploy cursor sweeps over them) -->
    <g id="grid-active">
${activeCellsMarkup}
    </g>

    <!-- Vertical red scanline -->
    <g class="scanline">
      <line x1="${GRID_X}" y1="133" x2="${GRID_X}" y2="215" stroke="#ff3b2f" stroke-width="5" opacity="0.22"/>
      <line x1="${GRID_X}" y1="133" x2="${GRID_X}" y2="215" stroke="#ff3b2f" stroke-width="1.75"/>
    </g>

    <!-- Footer stats & legend -->
    <text x="26" y="264" class="font-mono txt-muted" font-size="12">${activeDays.length} active days · ${escapeXml(peakLabel)}</text>

    <g id="legend">
      <text x="518" y="264" text-anchor="end" class="font-mono txt-dim" font-size="11.5">Less</text>
      <rect x="526" y="254" width="11" height="11" rx="2" fill="${COLORS[0]}" stroke="#27272a" stroke-width="0.8"/>
      <rect x="541" y="254" width="11" height="11" rx="2" fill="${COLORS[1]}"/>
      <rect x="556" y="254" width="11" height="11" rx="2" fill="${COLORS[2]}"/>
      <rect x="571" y="254" width="11" height="11" rx="2" fill="${COLORS[3]}"/>
      <rect x="586" y="254" width="11" height="11" rx="2" fill="${COLORS[4]}"/>
      <text x="605" y="264" class="font-mono txt-dim" font-size="11.5">More</text>
    </g>

    <!-- Red Deploy Cursor (pill centered on tip so never clipped at week 0 or week 52) -->
    <g id="deploy-cursor" class="deploy-cursor" filter="url(#dd-shadow)">
      <path d="M0 0 L-5 15 L0 12 L5 15 Z" fill="#ff3b2f" stroke="#09090b" stroke-width="1.3" stroke-linejoin="round"/>
      <rect x="-35" y="18" width="70" height="23" rx="11.5" fill="#ff3b2f" stroke="#09090b" stroke-width="1.4"/>
      <text x="0" y="33.5" text-anchor="middle" class="font-sans" fill="#09090b" font-size="12.5" font-weight="800">Deploy</text>
    </g>
  </g>
</svg>
`;
}

async function main() {
  const repoOwner = process.env.GITHUB_REPOSITORY_OWNER || process.env.GITHUB_REPOSITORY?.split("/")[0] || "fatimasafwa30";
  const outPath = path.join(process.cwd(), "assets", "deploy-day.svg");
  const inputFile = process.env.DEPLOY_DAY_INPUT;

  const raw = inputFile
    ? JSON.parse(fs.readFileSync(inputFile, "utf8").replace(/^\uFEFF/, ""))
    : await fetchRealCalendar(repoOwner, process.env.GITHUB_TOKEN);

  const svg = buildSvg(raw, repoOwner);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, svg, "utf8");
  console.log(`Updated ${outPath} (${Buffer.byteLength(svg, "utf8")} bytes)`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
