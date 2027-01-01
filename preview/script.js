/* ============================================================
   급식실 대기열 시뮬레이션

   구성: 상수·좌표 → LunchLineSim(화면 만들기 / 학생 만들기 / 한 tick 진행 / 그리기) → 패널 관리

   공간 모델: 사용자가 그린 구상도 기준이며 모든 이동은 직각입니다(실측 평면도보다 구상도 우선).
     계단실 → 왼쪽 → 위(회색) → 학생 유도 라인 "ㄷ"자(초록) → 입장 대기선(빨강)에서 정지
     → 조금 더 내려온 뒤 두 줄로 분기(회색) → 배식대(한 컬럼, 위로만 증설)
     퇴장은 별도 통로라서 "퇴장 완료" 숫자로만 집계합니다.
   ============================================================ */

const STRATEGIES = {
  A: "A. 초기 선착순 (이동거리 불균등)",
  B: "B. 반별 순번제 (짝수반 왼쪽·홀수반 오른쪽)",
  C: "C. 현재 방식 (U자형 선착순 → 문앞에서 두 줄)",
  D: "D. 제안: 시차 분산 배정",
  E: "E. 순수 서펜타인 (단일줄, 이론 최적형)",
  F: "F. 가상대기열 (예약제)"
};
const COLORS = { queueing: "#3f8fc4", serving: "#e0a72e", autonomous: "#8a63d2", done: "#2f9e6e", penalty: "#d64545", friendwait: "#f4b942" };

// ---------- 모델 상수 ----------
const STATION_NAMES = ["밥", "반찬1", "반찬2", "반찬3", "국"];
const GROUP_SIZES = [[1, 1], [2, 3], [4, 5], [6, 8]]; // 친구 무리 비율 슬라이더 g1~g4의 인원 범위
const HORIZON = 170;              // 도착이 끝나는 시각(tick)
const RELEASE_INTERVAL_B = 22;    // B: 두 반씩 내보내는 간격
const ALL_CLASS_DONE_TICK_B = 6 * RELEASE_INTERVAL_B; // 12개 반 = 6쌍
const QUEUE_SPACING = 0.012;      // 대기열에서 한 명이 차지하는 고정 간격(본선 길이 대비)
const BASE_CATCH = 0.05, MAX_CATCH = 0.92; // 감독 시야 밖/안에서 새치기가 적발될 확률

// ---------- 유틸 ----------
const randInt = (min, max) => Math.floor(min + Math.random() * (max - min + 1));
const randRange = (min, max) => min + Math.random() * (max - min);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const sum = (arr, fn) => arr.reduce((acc, x) => acc + fn(x), 0);
function gaussian(mean, std) {
  const u = 1 - Math.random(), v = Math.random();
  return mean + std * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
function setText(el, value) {
  const text = String(value);
  if (el.textContent !== text) el.textContent = text;
}

// ---------- 경로 ----------
function buildPath(points) {
  const ends = [0]; // 각 꼭짓점까지의 누적 길이
  for (let i = 1; i < points.length; i++) {
    ends.push(ends[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
  }
  return { points, ends, total: ends[ends.length - 1] };
}
function pointAt({ points, ends, total }, t) {
  const d = clamp(t, 0, 1) * total;
  let i = 1;
  while (i < points.length - 1 && ends[i] < d) i++;
  const a = points[i - 1], b = points[i], k = (d - ends[i - 1]) / (ends[i] - ends[i - 1]);
  return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
}

const VIEW_W = 620, VIEW_H = 780;
const GREEN_START = 2, RED = 5; // PATH_POINTS에서 초록선이 시작하는 점 / 빨간 입장 대기선
const MAIN_PATH = buildPath([
  { x: 560, y: 700 }, // 계단실(대기열 시작)
  { x: 60, y: 700 },  // 왼쪽으로 이동
  { x: 60, y: 380 },  // 학생 유도 라인 진입(초록선 시작)
  { x: 60, y: 60 },   // ㄷ자 첫 모서리
  { x: 310, y: 60 },  // ㄷ자 둘째 모서리
  { x: 310, y: 420 }, // 빨간 입장 대기선(초록선 끝)
  { x: 310, y: 530 }  // 여기서 두 줄로 분기
]);
const PATH_POINTS = MAIN_PATH.points;
const GREEN_START_T = MAIN_PATH.ends[GREEN_START] / MAIN_PATH.total;
const RED_T = MAIN_PATH.ends[RED] / MAIN_PATH.total;
const RED_MARK = PATH_POINTS[RED], FORK_BASE = PATH_POINTS[RED + 1];

// 분기: 윗팔 = 짝수반(L), 아랫팔 = 홀수반(R). 배식대 아이콘과 겹치지 않게 16px 앞에서 멈춤
const COUNTER_X = 440, FORK_ARM = 60, FORK_GAP = 16;
const forkPath = dy => buildPath([
  FORK_BASE,
  { x: FORK_BASE.x, y: FORK_BASE.y + dy },
  { x: COUNTER_X - FORK_GAP, y: FORK_BASE.y + dy }
]);
const FORK_PATHS = { L: forkPath(-FORK_ARM), R: forkPath(FORK_ARM) };

// 대기열 위치 t: 0(계단실) ~ 1(분기점) ~ QUEUE_T_MAX(배식대 직전).
// 분기 뒤에는 좌우로 한 명씩 번갈아 서므로, 같은 줄 안의 간격이 본선과 같아지도록 폭을 2배로 잡음
const QUEUE_T_MAX = 1 + (FORK_ARM + COUNTER_X - FORK_BASE.x) / MAIN_PATH.total * 2;
const queuePos = idx => Math.max(0, QUEUE_T_MAX - idx * QUEUE_SPACING); // 맨 앞(idx 0)이 배식대 직전
// 화면에 점으로 보이는 자리는 순번마다 정해져 있으므로 좌표를 한 번만 계산함
const QUEUE_SLOTS = Array.from({ length: Math.floor((QUEUE_T_MAX - 0.02) / QUEUE_SPACING) }, (_, i) => {
  const t = queuePos(i);
  return t <= 1 ? pointAt(MAIN_PATH, t) : pointAt(FORK_PATHS[i % 2 ? "R" : "L"], (t - 1) / (QUEUE_T_MAX - 1));
});
function zoneLabel(t) {
  if (t < GREEN_START_T) return "계단실~복도(급식실 오른·왼복도 바닥, 문 앞은 안 거침)";
  if (t < RED_T) return "학생 유도 라인(초록선, ㄷ자 대기 구간)";
  if (t < 1) return "입장 대기선 통과 후 ㄷ자 분기 전까지 이동";
  return "세면대 지나 배식대로(ㄷ자 분기 구간)";
}

// 감독 교사 순찰 경로: 학생 동선과 별개로 ㄷ자 안쪽 빈 공간을 위아래로 왕복
const PATROL_X = 185, PATROL_TOP = 70, PATROL_BOTTOM = 400;

// B 전략(반별 두 줄) 화면: 위쪽(LANE_TOP)이 줄의 맨 앞
const LANE_TOP = 20, LANE_BOTTOM = 260, LANE_H = LANE_BOTTOM - LANE_TOP, LANE_STEP = 11;
const LANE_X = { L: 130, R: 300 };
const LANE_ROWS = Math.floor(LANE_H / LANE_STEP);
const FRIEND_BOX = { x: 10, y: 305, w: 410, h: 430, colW: 52, rowH: 34 };
const FRIEND_COLS = Math.floor((FRIEND_BOX.w - 18) / FRIEND_BOX.colW);
const FRIEND_MAX = FRIEND_COLS * Math.floor((FRIEND_BOX.h - 14) / FRIEND_BOX.rowH);

// 배식대 배치: 공통 화면은 위로, B는 아래로 한 줄씩 증설. autoGap = 마지막 줄과 자율배식대 사이
const LAYOUT = {
  corridor: { x: COUNTER_X, y: 530, rowStep: -84, w: 24, h: 41, font: 7, nameDx: 0, autoY: () => 602 },
  lanes: { x: 430, y: 150, rowStep: 70, w: 30, h: 34, font: 8, nameDx: 1, autoY: n => 150 + n * 70 }
};

// ---------- 그리기 유틸 ----------
function strokeLine(ctx, points, color, width) {
  ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineCap = "square";
  ctx.beginPath();
  points.forEach(p => ctx.lineTo(p.x, p.y));
  ctx.stroke();
}
function eachDot(ctx, points, r, paint) { // 점마다 따로 칠하는 편이 한 경로로 묶는 것보다 빠름(실측)
  for (const p of points) {
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx[paint]();
  }
}
function fillDots(ctx, points, r, color) { ctx.fillStyle = color; eachDot(ctx, points, r, "fill"); }
function ringDots(ctx, points, r, color, width) {
  ctx.strokeStyle = color; ctx.lineWidth = width;
  eachDot(ctx, points, r, "stroke");
}
function text(ctx, str, x, y, color, size, align = "left") {
  ctx.fillStyle = color; ctx.font = `${size}px sans-serif`; ctx.textAlign = align;
  ctx.fillText(str, x, y);
}

// ---------- 조작부·통계 마크업 ----------
// data-out의 data-fmt에서 {} 자리에 현재 값이 들어감
const out = (key, fmt) => `<span data-out="${key}" data-fmt="${fmt}"></span>`;
const field = (id, key, label, fmt, control) =>
  `<div class="field"><label for="${id}-${key}">${label} ${out(key, fmt)}</label>${control}</div>`;
const range = (id, key, label, min, max, value, fmt = "{}") => field(id, key, label, fmt,
  `<input type="range" data-ctl="${key}" id="${id}-${key}" min="${min}" max="${max}" value="${value}">`);
const select = (id, key, options) => `<select data-ctl="${key}" id="${id}-${key}">${
  options.map(([value, label]) => `<option value="${value}">${label}</option>`).join("")}</select>`;
const check = (id, key, label, checked = "") =>
  `<div class="check-row"><input type="checkbox" data-ctl="${key}" id="${id}-${key}" ${checked}><label for="${id}-${key}">${label}</label></div>`;
const group = (legend, ...items) => `<fieldset><legend>${legend}</legend>${items.join("")}</fieldset>`;

const STATS = [
  ["L", "시스템 내 인원(L)", "대기열+배식중+자율배식중 전체 (Little's Law의 L)"],
  ["peakL", "최대대기열(peak L)", "시스템 내 인원(L)이 가장 많았을 때의 값"],
  ["W", "평균대기(W,tick)", "줄을 선 때부터 배식·자율배식을 마칠 때까지 걸린 시간의 평균"],
  ["maxW", "최대대기시간", "줄을 선 때부터 배식·자율배식을 마칠 때까지 가장 오래 걸린 시간"],
  ["served", "처리완료", ""],
  ["caught", "새치기 적발", ""],
  ["success", "새치기 성공", ""],
  ["overtaken", "새치기 추월(명)", "새치기 성공으로 앞지른 사람 수의 합"],
  ["blocked", "자율배식 정체", "자율배식 자리가 없어 배식대 끝에서 막힌 tick의 합"],
  ["avgL", "시간평균 L", "리틀의 법칙 검증용: 시간에 따른 L의 평균"],
  ["lambda", "처리율 λ(명/tick)", "처리율(도착률=서비스율, 정상상태 가정)"],
  ["verify", "λ×W(리틀법칙 검증)", "λ×W ≈ 시간평균 L 이면 리틀의 법칙 성립"]
];
const LEGEND = [["queueing", "대기중"], ["serving", "배식중"], ["autonomous", "자율배식"], ["done", "완료"], ["penalty", "적발"], ["friendwait", "친구대기(B)"]];

// ---------- 패널(=하나의 독립 시뮬레이션) ----------
class LunchLineSim {
  constructor(root, label, id) {
    this.root = root;
    this.timer = null;
    this.buildDOM(label, id);
    this.reset();
  }

  get running() { return this.timer !== null; }
  get finished() { return this.stats.served >= this.totalPop; }

  buildDOM(label, id) {
    this.root.innerHTML = `
      <div class="panel-head">
        <h2>${label}</h2>
        <span class="panel-note" data-note role="status" hidden>바뀐 설정은 초기화하면 적용됩니다</span>
        <span class="panel-tick">tick <span data-tick>0</span></span>
      </div>
      <div class="controls-bar">
        ${group("대기열 전략", `<div class="field">${select(id, "strategy", Object.entries(STRATEGIES))}</div>`)}
        ${group("규모 · 배식대",
          field(id, "population", "학년 인원", "({}명)",
            select(id, "population", [[345, "2학년 · 345명(12반)"], [368, "1학년 · 368명(12반)"]])),
          range(id, "counters", "배식대 수", 1, 4, 2, "{}개"),
          check(id, "dessert", "디저트 스테이션"))}
        ${group("친구 무리 비율(%)",
          range(id, "g1", "단독", 0, 100, 35), range(id, "g2", "2~3명", 0, 100, 35),
          range(id, "g3", "4~5명", 0, 100, 20), range(id, "g4", "6~8명", 0, 100, 10))}
        ${group("자율배식(김치 등)",
          check(id, "autoEnabled", "사용", "checked"),
          range(id, "autoRate", "참여율(%)", 0, 100, 55, "{}%"),
          range(id, "autoCap", "수용 인원", 1, 8, 3, "{}명"))}
        ${group("감독 · 새치기",
          field(id, "teachers", "감독 교사 수", "{}명",
            select(id, "teachers", [[2, "2명(문앞1+순찰1)"], [3, "3명(문앞1+순찰2)"]])),
          range(id, "cheatProb", "새치기 시도확률", 0, 100, 10, "{}%"),
          range(id, "penalty", "페널티(tick)", 5, 60, 25))}
        ${group("실행",
          range(id, "speed", "속도(tick/초)", 1, 20, 8),
          `<div class="btn-row">
            <button type="button" class="btn" data-act="start">시작</button>
            <button type="button" class="btn secondary" data-act="pause">정지</button>
            <button type="button" class="btn danger" data-act="reset">초기화</button>
          </div>`)}
      </div>
      <div class="stage">
        <canvas role="img" aria-label="급식실 줄과 배식대의 현재 모습"></canvas>
        <div class="stats">${STATS.map(([key, name, title]) =>
          `<div class="stat" title="${title}"><div class="k">${name}</div><div class="v" data-stat="${key}"></div></div>`).join("")}</div>
        <div class="bottom-row">
          <div class="legend">${LEGEND.map(([key, name]) =>
            `<span><i class="swatch" style="background:${COLORS[key]}"></i>${name}</span>`).join("")}</div>
          <div class="eventlog"><h3>새치기 이벤트 로그</h3><ul data-eventlog></ul></div>
        </div>
      </div>`;
    const collect = key => Object.fromEntries(
      [...this.root.querySelectorAll(`[data-${key}]`)].map(el => [el.dataset[key], el]));
    this.ctlEls = collect("ctl");
    this.outEls = collect("out");
    this.statEls = collect("stat");
    this.tickEl = this.root.querySelector("[data-tick]");
    this.noteEl = this.root.querySelector("[data-note]");
    this.logEl = this.root.querySelector("[data-eventlog]");
    this.ctlEls.strategy.setAttribute("aria-label", "대기열 전략");

    this.canvas = this.root.querySelector("canvas");
    this.background = document.createElement("canvas"); // 움직이지 않는 그림을 모아 둔 곳
    for (const canvas of [this.canvas, this.background]) { canvas.width = VIEW_W; canvas.height = VIEW_H; }
    this.ctx = this.canvas.getContext("2d");
    this.bgCtx = this.background.getContext("2d");

    for (const [key, el] of Object.entries(this.ctlEls)) el.addEventListener("input", () => this.onControl(key));
    for (const act of ["start", "pause", "reset"]) {
      this.root.querySelector(`[data-act="${act}"]`).addEventListener("click", () => this[act]());
    }
  }

  readConfig() {
    return Object.fromEntries(Object.entries(this.ctlEls).map(([key, el]) =>
      [key, el.type === "checkbox" ? el.checked : key === "strategy" ? el.value : Number(el.value)]));
  }

  // 설정을 바꿨을 때: 속도는 바로, 나머지는 시작 전이면 바로 적용하고 진행 중이면 안내만 표시
  onControl(key) {
    if (key === "speed") {
      if (this.running) { this.pause(); this.start(); }
    } else if (this.tick === 0) {
      this.reset(this.running);
      return;
    }
    this.syncOutputs();
  }
  syncOutputs() {
    const now = this.readConfig();
    for (const [key, el] of Object.entries(this.outEls)) setText(el, el.dataset.fmt.replace("{}", now[key]));
    this.noteEl.hidden = Object.keys(now).every(key => key === "speed" || now[key] === this.cfg[key]);
  }

  // ---------- 준비 ----------
  buildGroups(cfg) {
    const weights = [cfg.g1, cfg.g2, cfg.g3, cfg.g4];
    const total = sum(weights, w => w) || 1;
    const groups = [];
    let remaining = cfg.population;
    while (remaining > 0) {
      const r = Math.random();
      let acc = 0;
      const chosen = Math.max(0, weights.findIndex(w => r <= (acc += w / total)));
      const size = Math.min(randInt(...GROUP_SIZES[chosen]), remaining);
      groups.push({ id: groups.length, size, classNum: (groups.length % 12) + 1 });
      remaining -= size;
    }
    return groups;
  }

  // 무리의 첫 학생이 줄에 서는 시각(tick)
  arrivalTick(strategy, grp, groupCount) {
    switch (strategy) {
      case "A": { // 먼 반은 30~60tick 늦게 도착
        grp.isFar = Math.random() < 0.4;
        const base = clamp(gaussian(35, 20), 0, HORIZON);
        return Math.round(grp.isFar ? clamp(base + randRange(30, 60), 0, HORIZON) : base);
      }
      case "B": // 친구를 기다리는 무리는 모든 반이 지나간 뒤에
        return grp.waitForFriends
          ? ALL_CLASS_DONE_TICK_B + randInt(0, 15)
          : (Math.ceil(grp.classNum / 2) - 1) * RELEASE_INTERVAL_B + randInt(0, 6);
      case "D": return Math.round(randRange(0, HORIZON));
      case "F": return Math.round(grp.id / groupCount * HORIZON + randRange(-2, 2));
      default: return Math.round(clamp(gaussian(35, 18), 0, HORIZON)); // C, E
    }
  }

  reset(keepRunning = false) {
    if (keepRunning !== true) this.pause();
    const cfg = this.cfg = this.readConfig();
    this.corridorMode = cfg.strategy !== "B";
    this.layout = this.corridorMode ? LAYOUT.corridor : LAYOUT.lanes;
    this.tick = 0;

    const students = [];
    const groups = this.buildGroups(cfg);
    for (const grp of groups) {
      grp.waitForFriends = cfg.strategy === "B" && grp.size >= 2 && Math.random() < (grp.size >= 4 ? 0.7 : 0.4);
      const first = this.arrivalTick(cfg.strategy, grp, groups.length);
      for (let i = 0; i < grp.size; i++) {
        students.push({
          group: grp,
          releaseTick: Math.max(1, first + i),
          willUseAutonomous: Math.random() * 100 < cfg.autoRate,
          // 새치기 성향은 입장할 때 한 번만 정함 → 시도 횟수가 슬라이더 %와 일치
          willCheat: Math.random() * 100 < cfg.cheatProb,
          cheatDelay: randInt(3, 45)
        });
      }
    }
    this.totalPop = students.length;
    this.friendWaitPool = students.filter(s => s.group.waitForFriends);
    this.arrivals = students.sort((a, b) => a.releaseTick - b.releaseTick); // 같은 tick이면 원래 순서 유지
    this.arrived = 0;

    this.stationNames = cfg.dessert ? [...STATION_NAMES, "디저트"] : STATION_NAMES;
    this.counters = Array.from({ length: cfg.counters }, (_, i) => ({
      line: i < Math.ceil(cfg.counters / 2) ? "L" : "R",
      stations: this.stationNames.map(() => ({ occupant: null, remain: 0, blocked: false }))
    }));

    this.lines = this.corridorMode ? { Q: [] } : { L: [], R: [] }; // 단일 줄 / 반별 두 줄
    this.mergeSide = "R"; // B에서 배식대가 1개일 때 직전에 들어간 줄
    this.penaltyPool = [];
    this.autonomous = [];
    this.cheatFlashes = [];
    this.eventLog = [];
    this.stats = { served: 0, waitSum: 0, maxWait: 0, caught: 0, success: 0, overtaken: 0, blockedTicks: 0, Lintegral: 0, peakL: 0 };

    // 위치는 대기열과 같은 t 단위. 문앞 교사는 빨간 입장 대기선에 고정, 나머지는 range 안을 왕복
    const three = cfg.teachers === 3;
    this.teachers = [
      { label: "문앞", pos: RED_T, radius: 0.09, speed: 0 },
      { label: "순찰", pos: 0.05, radius: 0.16, speed: 0.010, range: [0, three ? 0.55 : 0.9] }
    ];
    if (three) this.teachers.push({ label: "순찰2", pos: 0.55, radius: 0.15, speed: 0.009, range: [0.5, 0.95] });

    this.syncOutputs();
    this.renderStats();
    this.renderLog();
    this.drawBackground();
    this.draw();
  }

  start() {
    if (this.running) return;
    if (this.finished) this.reset(); // 끝난 뒤 다시 누르면 현재 설정으로 새로 시작
    this.timer = setInterval(() => this.stepTick(), Math.round(1000 / this.readConfig().speed));
  }
  pause() { clearInterval(this.timer); this.timer = null; }

  // ---------- 한 tick ----------
  stepTick() {
    this.tick++;
    this.moveTeachers();
    this.admitArrivals();
    Object.values(this.lines).forEach(line => this.attemptCheat(line));
    this.releasePenalties();
    this.stepAutonomous();
    this.counters.forEach(counter => this.stepCounter(counter));
    this.seatNext();
    this.cheatFlashes = this.cheatFlashes.filter(f => f.until > this.tick);

    const L = this.countInSystem();
    this.stats.Lintegral += L;
    this.stats.peakL = Math.max(this.stats.peakL, L);
    this.renderStats(L);
    this.draw();
    if (this.finished) this.pause();
  }

  moveTeachers() {
    for (const t of this.teachers) {
      if (!t.speed) continue;
      t.pos += t.speed;
      const [lo, hi] = t.range;
      if (t.pos > hi || t.pos < lo) { t.speed *= -1; t.pos = clamp(t.pos, lo, hi); }
    }
  }

  admitArrivals() {
    while (this.arrived < this.totalPop && this.arrivals[this.arrived].releaseTick <= this.tick) {
      const s = this.arrivals[this.arrived++];
      s.enterTick = this.tick;
      if (s.group.waitForFriends) {
        this.friendWaitPool.splice(this.friendWaitPool.indexOf(s), 1);
        this.enqueue(s);
      } else {
        this.enqueue(s, s.group.classNum % 2 === 0 ? "L" : "R"); // 실제 안내판: 짝수반 左, 홀수반 右
      }
    }
  }
  // B에서 줄이 정해지지 않은 학생은 더 짧은 줄로
  enqueue(s, side) {
    const { Q, L, R } = this.lines;
    if (Q) { Q.push(s); return; }
    s.line = side || (L.length <= R.length ? "L" : "R");
    this.lines[s.line].push(s);
  }

  // 감독 시야: 반경 안은 최대, 반경의 2배까지 서서히 감소. 가장 잘 보는 교사를 기준으로 함
  catchChance(pos) {
    return Math.max(BASE_CATCH, ...this.teachers.map(t =>
      MAX_CATCH * clamp(2 - Math.abs(pos - t.pos) / t.radius, 0, 1)));
  }

  // 새치기 성향이 있는 학생이 줄에서 평생 한 번만 시도(한 줄에서 tick당 한 명)
  attemptCheat(line) {
    const i = line.findIndex((s, idx) => idx > 0 && s.willCheat && this.tick - s.enterTick >= s.cheatDelay);
    if (i < 0) return;
    const [s] = line.splice(i, 1);
    s.willCheat = false;
    const pos = queuePos(i);
    const zone = this.corridorMode ? zoneLabel(pos) : s.line === "L" ? "왼쪽 줄" : "오른쪽 줄";
    const caught = Math.random() < this.catchChance(pos);
    if (caught) {
      s.penaltyUntil = this.tick + this.cfg.penalty;
      this.penaltyPool.push(s);
      this.stats.caught++;
      this.pushLog(`${zone}에서 새치기 시도 → 감독 교사에게 적발, ${this.cfg.penalty}tick 페널티`, "caught");
    } else {
      const jump = Math.min(i, randInt(1, 5));
      line.splice(i - jump, 0, s);
      this.stats.success++;
      this.stats.overtaken += jump;
      this.pushLog(`${zone}에서 새치기 시도 → 미적발, ${jump}명 추월`, "success");
    }
    const spot = this.corridorMode
      ? QUEUE_SLOTS[Math.min(i, QUEUE_SLOTS.length - 1)]
      : { x: LANE_X[s.line], y: LANE_TOP + Math.min(i, LANE_ROWS) * LANE_STEP };
    this.cheatFlashes.push({ ...spot, until: this.tick + 15, caught });
  }

  releasePenalties() { // 페널티가 끝나면 맨 뒤로 재진입
    this.penaltyPool = this.penaltyPool.filter(s => {
      if (s.penaltyUntil > this.tick) return true;
      this.enqueue(s);
      return false;
    });
  }

  stepAutonomous() {
    this.autonomous = this.autonomous.filter(o => {
      if (--o.remain > 0) return true;
      this.finish(o.student);
      return false;
    });
  }

  // 뒤 칸부터 처리해서 앞사람이 비운 칸으로 한 칸씩 이동
  stepCounter({ stations }) {
    for (let i = stations.length - 1; i >= 0; i--) {
      const st = stations[i], next = stations[i + 1], s = st.occupant;
      if (!s) continue;
      if (st.remain > 0) { st.remain--; continue; }
      if (next) {
        st.blocked = !!next.occupant;
        if (!st.blocked) this.occupy(next, s);
      } else if (s.willUseAutonomous && this.cfg.autoEnabled) {
        st.blocked = this.autonomous.length >= this.cfg.autoCap;
        if (st.blocked) this.stats.blockedTicks++;
        else this.autonomous.push({ student: s, remain: randInt(4, 10) });
      } else {
        this.finish(s);
      }
      if (!st.blocked) st.occupant = null;
    }
  }
  occupy(station, s) { station.occupant = s; station.remain = randInt(2, 5); }

  // 첫 칸이 빈 배식대에 다음 학생 배정
  seatNext() {
    const free = this.counters.filter(c => !c.stations[0].occupant);
    if (!this.corridorMode) { // B: 배식대마다 정해진 줄에서만
      for (const c of free) {
        const s = this.nextFromLanes(c);
        if (s) this.occupy(c.stations[0], s);
      }
      return;
    }
    const load = side => sum(this.counters, c => c.line === side ? this.occupied(c) : 0);
    while (this.lines.Q.length && free.length) {
      // E는 빈 배식대 순서대로, A/C/D/F는 그때그때 사람이 적은 쪽으로
      const side = this.cfg.strategy === "E" ? free[0].line : load("L") <= load("R") ? "L" : "R";
      const i = Math.max(0, free.findIndex(c => c.line === side));
      const [target] = free.splice(i, 1);
      this.occupy(target.stations[0], this.lines.Q.shift());
    }
  }
  nextFromLanes(counter) {
    if (this.counters.length > 1) return this.lines[counter.line].shift();
    // 배식대가 1개면 두 줄에서 번갈아 받음(한쪽이 비면 다른 쪽에서)
    const other = this.mergeSide, side = other === "L" ? "R" : "L";
    this.mergeSide = this.lines[side].length ? side : other;
    return this.lines[this.mergeSide].shift();
  }

  occupied(counter) { return counter.stations.filter(st => st.occupant).length; }
  finish(s) {
    const wait = this.tick - s.enterTick;
    this.stats.served++;
    this.stats.waitSum += wait;
    this.stats.maxWait = Math.max(this.stats.maxWait, wait);
  }
  // 대기+격리+배식중+자율배식중. 친구를 기다리는 학생은 아직 줄에 서지 않았으므로 제외
  countInSystem() {
    return sum(Object.values(this.lines), line => line.length) + this.penaltyPool.length
      + sum(this.counters, c => this.occupied(c)) + this.autonomous.length;
  }

  // ---------- 통계·로그 ----------
  renderStats(L = 0) {
    const st = this.stats, ticks = this.tick || 1;
    const values = {
      L, peakL: st.peakL,
      W: st.served ? (st.waitSum / st.served).toFixed(1) : 0,
      maxW: st.maxWait, served: `${st.served}/${this.totalPop}`,
      caught: st.caught, success: st.success, overtaken: st.overtaken, blocked: st.blockedTicks,
      avgL: (st.Lintegral / ticks).toFixed(2),
      lambda: (st.served / ticks).toFixed(3),
      verify: (st.waitSum / ticks).toFixed(2) // λ×W = (완료/tick)×(대기합/완료)
    };
    for (const key in values) setText(this.statEls[key], values[key]);
    setText(this.tickEl, this.tick);
  }
  pushLog(message, cls) {
    this.eventLog.unshift(`<li class="${cls}">tick ${this.tick} · ${message}</li>`);
    this.eventLog.length = Math.min(this.eventLog.length, 5);
    this.renderLog();
  }
  renderLog() {
    this.logEl.innerHTML = this.eventLog.join("") || `<li class="empty">아직 발생한 새치기 없음</li>`;
  }

  // ---------- 그리기: 움직이지 않는 부분(초기화할 때 한 번) ----------
  drawBackground() {
    const ctx = this.bgCtx;
    ctx.fillStyle = "#eef2f6";
    ctx.fillRect(0, 0, VIEW_W, VIEW_H);
    if (this.corridorMode) this.drawCorridorBackground(ctx);
    else this.drawLanesBackground(ctx);

    const { x, y, rowStep, w, h, font, nameDx, autoY } = this.layout;
    ctx.strokeStyle = "#c3cad4"; ctx.lineWidth = 1;
    this.counters.forEach((c, i) => {
      const top = y + i * rowStep;
      const side = this.cfg.strategy === "E" ? "" : !this.corridorMode && this.counters.length === 1 ? "(L·R)" : `(${c.line})`;
      text(ctx, `배식대${i + 1}${side}`, x, top - 6, "#334", 10);
      this.stationNames.forEach((name, si) => {
        ctx.strokeRect(x + si * w, top, w - 4, h);
        text(ctx, name, x + si * w + nameDx, top + h + 9, "#667085", font);
      });
    });
    // 자율배식 자리: 오른쪽으로 넘치면 다음 줄로
    const perRow = Math.floor((VIEW_W - x - 4) / 28), autoTop = autoY(this.counters.length);
    this.autoSlots = Array.from({ length: this.cfg.autoCap }, (_, i) =>
      ({ x: x + (i % perRow) * 28, y: autoTop + Math.floor(i / perRow) * 28 }));
    this.autoSlots.forEach(p => ctx.strokeRect(p.x, p.y, 22, 22));
  }

  drawCorridorBackground(ctx) {
    strokeLine(ctx, PATH_POINTS.slice(0, GREEN_START + 1), "#d7dde5", 15);
    strokeLine(ctx, PATH_POINTS.slice(GREEN_START, RED + 1), "#4caf7d", 15);
    strokeLine(ctx, [{ x: RED_MARK.x - 26, y: RED_MARK.y }, { x: RED_MARK.x + 26, y: RED_MARK.y }], COLORS.penalty, 5);
    strokeLine(ctx, [RED_MARK, FORK_BASE], "#c9d2de", 15);
    strokeLine(ctx, FORK_PATHS.L.points, "#c9d2de", 11);
    strokeLine(ctx, FORK_PATHS.R.points, "#c9d2de", 11);

    text(ctx, "계단실", 554, 704, "#8a94a6", 10, "right");
    text(ctx, "학생 유도 라인(초록선)", 68, 48, "#2f8a5c", 10);
    text(ctx, "입장 대기선", RED_MARK.x - 32, RED_MARK.y + 4, "#c14a4a", 10, "right");
    text(ctx, "↑ 배식대 늘어나는 방향(2개→4개, 실제 급식실은 세로로 긴 구조)", VIEW_W - 8, 256, "#98a2b3", 9, "right");

    for (const dx of [40, 90]) { // 세면대: 아랫팔과 겹치지 않게 살짝 아래에
      const x = FORK_BASE.x + dx, y = FORK_BASE.y + FORK_ARM + 18;
      ctx.strokeStyle = "#8fb4cf"; ctx.lineWidth = 1;
      ctx.strokeRect(x - 9, y - 6, 18, 12);
      fillDots(ctx, [{ x: x - 4, y }, { x: x + 4, y }], 2.2, "#cfe6f5");
      text(ctx, "세면대", x - 12, y + 16, "#5c86a3", 8);
    }

    const note = {
      D: "※ 시차 분산 공지 반영 — 도착이 시간대에 고르게 퍼짐",
      E: "※ 고정 두 줄 없음 — 비어있는 배식대로 즉시 배정(이론 최적형)",
      F: "(예약 시간대에 맞춰 손씻는 곳 앞으로만 잠깐 이동)"
    }[this.cfg.strategy];
    if (note) text(ctx, note, 10, 760, "#334", 11);
  }

  drawLanesBackground(ctx) {
    text(ctx, "왼쪽 줄(짝수반)", LANE_X.L - 26, 12, "#334", 12);
    text(ctx, "오른쪽 줄(홀수반)", LANE_X.R - 26, 12, "#334", 12);
    // 실제 안내판 문구 재현
    text(ctx, "짝수반 (2,4,6,8,10,12번) 左↑", 90, LANE_BOTTOM + 30, "#8a94a6", 9);
    text(ctx, "홀수반 (1,3,5,7,9,11번) 右↑", 258, LANE_BOTTOM + 30, "#8a94a6", 9);
    const { x, y, w, h } = FRIEND_BOX;
    ctx.strokeStyle = COLORS.serving; ctx.lineWidth = 1; ctx.setLineDash([4, 3]);
    ctx.strokeRect(x, y, w, h);
    ctx.setLineDash([]);
    text(ctx, "친구 기다림 구역 — 반이 다 지나갈 때까지 대기", x + 4, y - 4, "#b97e00", 10);
  }

  // ---------- 그리기: 움직이는 부분(매 tick) ----------
  draw() {
    const ctx = this.ctx;
    ctx.drawImage(this.background, 0, 0);
    if (this.corridorMode) this.drawCorridor(ctx);
    else this.drawLanes(ctx);
    this.drawCounters(ctx);
    for (const f of this.cheatFlashes) { // 새치기 표시: 15tick 동안 커지면서 사라짐
      const life = f.until - this.tick;
      ringDots(ctx, [f], 25 - life, `rgba(${f.caught ? "214,69,69" : "224,167,46"},${life / 15})`, 2.5);
    }
  }

  drawCorridor(ctx) {
    const queue = this.lines.Q;
    const shown = QUEUE_SLOTS.slice(0, queue.length);
    fillDots(ctx, shown, 4, COLORS.queueing);
    if (this.cfg.strategy === "A") { // 먼 반 학생은 주황 테두리
      ringDots(ctx, shown.filter((_, i) => queue[i].group.isFar), 6, "#e0761a", 1.4);
    }
    if (queue.length > shown.length) text(ctx, `+${queue.length - shown.length}명 더 대기`, 10, 12, "#667085", 11);
    this.drawCounts(ctx, 80, 130, 20);
    if (this.cfg.strategy === "F") {
      text(ctx, `예약 현황판 — 총 ${this.totalPop}석 중 ${this.stats.served}석 이용 완료`, 10, 745, "#334", 11);
    }

    for (const t of this.teachers) {
      const p = t.speed ? { x: PATROL_X, y: PATROL_TOP + t.pos * (PATROL_BOTTOM - PATROL_TOP) } : RED_MARK;
      fillDots(ctx, [p], t.radius * 220, "rgba(214,69,69,0.10)");
      fillDots(ctx, [p], 5, "#16243f");
      text(ctx, t.label, p.x, p.y + 30, "#16243f", 10, "center");
    }
  }

  drawLanes(ctx) {
    for (const [side, line] of Object.entries(this.lines)) {
      const x = LANE_X[side];
      fillDots(ctx, line.slice(0, LANE_ROWS).map((_, i) => ({ x, y: LANE_TOP + i * LANE_STEP })), 4, COLORS.queueing);
      if (line.length > LANE_ROWS) text(ctx, `+${line.length - LANE_ROWS}명`, x - 20, LANE_BOTTOM + 14, "#667085", 11);
    }
    this.drawCounts(ctx, this.layout.x, 26, 18);
    this.drawFriendZone(ctx);

    // 교사는 두 줄을 함께 봄. 줄의 맨 앞이 위쪽이므로 t가 클수록 위에 표시
    for (const t of this.teachers) {
      const y = LANE_TOP + (1 - t.pos / QUEUE_T_MAX) * LANE_H;
      for (const x of Object.values(LANE_X)) fillDots(ctx, [{ x, y }], t.radius / QUEUE_T_MAX * LANE_H, "rgba(214,69,69,0.10)");
      fillDots(ctx, [{ x: 215, y }], 5, "#16243f");
      text(ctx, t.label, 222, y + 3, "#16243f", 10);
    }
  }

  drawFriendZone(ctx) {
    const { x, y, h, colW, rowH } = FRIEND_BOX;
    if (!this.friendWaitPool.length) {
      text(ctx, "(현재 대기 중인 무리 없음)", x + 10, y + 24, "#c9b083", 10);
      return;
    }
    const sizes = new Map(); // 무리 → 아직 기다리는 인원
    for (const { group: g } of this.friendWaitPool) sizes.set(g, (sizes.get(g) || 0) + 1);
    const people = [];
    [...sizes.values()].slice(0, FRIEND_MAX).forEach((size, i) => {
      const cx = x + 18 + (i % FRIEND_COLS) * colW, cy = y + 20 + Math.floor(i / FRIEND_COLS) * rowH;
      for (let m = 0; m < size; m++) people.push({ x: cx + (m % 4) * 7, y: cy + Math.floor(m / 4) * 7 });
      text(ctx, `${size}명`, cx - 2, cy + 20, "#7a5300", 9);
    });
    fillDots(ctx, people, 3, COLORS.friendwait);
    if (sizes.size > FRIEND_MAX) text(ctx, `+${sizes.size - FRIEND_MAX}개 그룹 더 대기 중`, x + 8, y + h - 4, "#b97e00", 9);
  }

  drawCounts(ctx, x, y, gap) {
    text(ctx, `퇴장 완료: ${this.stats.served} / ${this.totalPop}`, x, y, COLORS.done, 12);
    text(ctx, `새치기 격리 중: ${this.penaltyPool.length}명`, x, y + gap, "#334", 11);
  }

  drawCounters(ctx) {
    const { x, y, rowStep, w, h } = this.layout;
    this.counters.forEach((c, i) => c.stations.forEach((st, si) => {
      if (!st.occupant) return;
      ctx.fillStyle = st.blocked ? COLORS.penalty : COLORS.serving;
      ctx.fillRect(x + si * w + 3, y + i * rowStep + 3, w - 10, h - 6);
    }));
    text(ctx, `자율배식(김치 등) — ${this.autonomous.length}/${this.cfg.autoCap}`, x, this.autoSlots[0].y - 6, "#334", 11);
    ctx.fillStyle = COLORS.autonomous;
    this.autonomous.forEach((_, i) => ctx.fillRect(this.autoSlots[i].x + 3, this.autoSlots[i].y + 3, 16, 16));
  }
}

// ---------- 패널 관리 ----------
const panelsEl = document.getElementById("panels");
const dualToggle = document.getElementById("dualModeToggle");
var sims = [];

// 듀얼 모드를 켜고 꺼도 패널 A의 설정과 진행은 그대로 두고 패널 B만 넣고 뺌
function setDual(dual) {
  panelsEl.classList.toggle("dual", dual);
  if (!sims.length) addPanel("A");
  if (dual && sims.length < 2) addPanel("B");
  if (!dual && sims.length > 1) {
    const removed = sims.pop();
    removed.pause();
    removed.root.remove();
  }
}
function addPanel(name) {
  const root = document.createElement("div");
  root.className = "panel";
  panelsEl.appendChild(root);
  sims.push(new LunchLineSim(root, `패널 ${name}`, `panel-${name}`));
}

dualToggle.addEventListener("change", () => setDual(dualToggle.checked));
setDual(dualToggle.checked);
