// Harbour Lights Soccer — a complete 5-a-side soccer game, written from scratch
// for the make.fun best-soccer-game-20261207-1600 bounty.
// Vanilla canvas + Web Audio, no libraries, no network. All art is drawn in code.
// Teams: Azure Harbor (home, blue, attacks right) vs Ember Rovers (away, red, attacks left).
// Controls: WASD / arrows move, X pass, Space shoot, P pause, M mute, R restart, Q switch player.
'use strict';

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const statusEl = document.getElementById('status');
const W = 1280, H = 800;
canvas.width = W; canvas.height = H;

// ---------------------------------------------------------------- pitch geometry
const PITCH = { x: 72, y: 118, w: 1136, h: 584 };
const GOAL_H = 176;                 // goal mouth height
const GOAL_D = 30;                  // goal depth (net sticks out past the line)
const CX = PITCH.x + PITCH.w / 2;
const CY = PITCH.y + PITCH.h / 2;
const MATCH_SECONDS = 180;          // real seconds for a full 90-minute match
const BALL_R = 8, PLAYER_R = 14;

const HOME = {
  name: 'Azure Harbor', short: 'AZH', color: '#2e7fe6', dark: '#1c56a8',
  trim: '#ffffff', dir: 1,
  squad: [
    { role: 'GK', num: 1, name: 'Marsh', fx: 0.055, fy: 0.50 },
    { role: 'DF', num: 4, name: 'Okafor', fx: 0.24, fy: 0.26 },
    { role: 'DF', num: 5, name: 'Lindqvist', fx: 0.24, fy: 0.74 },
    { role: 'MF', num: 8, name: 'Reyes', fx: 0.42, fy: 0.50 },
    { role: 'FW', num: 9, name: 'Kowalski', fx: 0.60, fy: 0.50 },
  ],
};
const AWAY = {
  name: 'Ember Rovers', short: 'EMB', color: '#e0532f', dark: '#a8361b',
  trim: '#ffd23f', dir: -1,
  squad: [
    { role: 'GK', num: 1, name: 'Varga', fx: 0.055, fy: 0.50 },
    { role: 'DF', num: 2, name: 'Ndiaye', fx: 0.24, fy: 0.26 },
    { role: 'DF', num: 3, name: 'Petrov', fx: 0.24, fy: 0.74 },
    { role: 'MF', num: 7, name: 'Silva', fx: 0.42, fy: 0.50 },
    { role: 'FW', num: 10, name: 'Moreau', fx: 0.60, fy: 0.50 },
  ],
};

function formationSpot(team, fx, fy) {
  // fx is measured from the team's own goal line, so away mirrors automatically.
  const x = team.dir === 1
    ? PITCH.x + fx * PITCH.w
    : PITCH.x + PITCH.w - fx * PITCH.w;
  return { x, y: PITCH.y + fy * PITCH.h };
}

// ---------------------------------------------------------------- state
let state = 'title';                // title | play | goal | fulltime
let paused = false;
let muted = false;
let score = { home: 0, away: 0 };
let clock = 0;                      // seconds elapsed in the match
let goalTimer = 0;
let goalText = '';
let goalColor = '#ffffff';
let lastTouch = null;               // player object who last touched the ball
let lastTouchTime = 0;
let kickoffTeam = HOME;             // who kicks off next
let controlled = null;              // home player the human controls
let frame = 0;
let acc = 0;
const STEP = 1 / 60;
let shake = 0;                      // screen shake magnitude
let confetti = [];
let kickCooldown = 0;
let stealCooldown = 0;
let gkHoldTimer = 0;                // goalkeeper holding the ball before a clearance

const ball = { x: CX, y: CY, vx: 0, vy: 0 };
const players = [];
function makePlayers() {
  players.length = 0;
  for (const team of [HOME, AWAY]) {
    for (const s of team.squad) {
      const spot = formationSpot(team, s.fx, s.fy);
      players.push({
        team, role: s.role, num: s.num, name: s.name,
        x: spot.x, y: spot.y, vx: 0, vy: 0,
        fx: s.fx, fy: s.fy, faceX: team.dir, faceY: 0,
        speed: s.role === 'FW' ? 3.15 : s.role === 'GK' ? 2.9 : 3.0,
        hasBall: false, stamina: 1,
      });
    }
  }
}

function resetPositions(kickoff) {
  makePlayers();
  ball.x = CX; ball.y = CY; ball.vx = 0; ball.vy = 0;
  for (const p of players) {
    const spot = formationSpot(p.team, p.fx, p.fy);
    p.x = spot.x; p.y = spot.y; p.vx = 0; p.vy = 0; p.hasBall = false;
    p.faceX = p.team.dir; p.faceY = 0;
  }
  // The kickoff team's forward starts on the ball.
  const fw = players.find(p => p.team === kickoff && p.role === 'FW');
  fw.x = CX - kickoff.dir * 26; fw.y = CY;
  fw.hasBall = true;
  const mf = players.find(p => p.team === kickoff && p.role === 'MF');
  mf.x = CX - kickoff.dir * 70; mf.y = CY + 40;
  ball.x = fw.x + kickoff.dir * 18; ball.y = fw.y;
  lastTouch = fw;
  controlled = players.find(p => p.team === HOME && p.role === 'FW');
  gkHoldTimer = 0;
}

function startMatch() {
  score = { home: 0, away: 0 };
  clock = 0; confetti = [];
  kickoffTeam = Math.random() < 0.5 ? HOME : AWAY;
  resetPositions(kickoffTeam);
  state = 'play';
  announce('Kick off! Azure Harbor versus Ember Rovers.');
}

// ---------------------------------------------------------------- audio (synth only)
let audioCtx = null;
function ac() {
  if (!audioCtx) {
    try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { audioCtx = null; }
  }
  if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}
function tone(freq, dur, type, vol, slideTo) {
  if (muted) return;
  const c = ac(); if (!c) return;
  const o = c.createOscillator(), g = c.createGain();
  o.type = type || 'sine'; o.frequency.setValueAtTime(freq, c.currentTime);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, c.currentTime + dur);
  g.gain.setValueAtTime(vol || 0.12, c.currentTime);
  g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + dur);
  o.connect(g); g.connect(c.destination);
  o.start(); o.stop(c.currentTime + dur);
}
function noiseBurst(dur, vol, lowpass) {
  if (muted) return;
  const c = ac(); if (!c) return;
  const len = Math.floor(c.sampleRate * dur);
  const buf = c.createBuffer(1, len, c.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = c.createBufferSource(); src.buffer = buf;
  const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = lowpass || 1200;
  const g = c.createGain(); g.gain.value = vol || 0.2;
  src.connect(f); f.connect(g); g.connect(c.destination);
  src.start();
}
const sfx = {
  kick() { noiseBurst(0.09, 0.25, 900); tone(140, 0.09, 'triangle', 0.18, 70); },
  pass() { noiseBurst(0.06, 0.14, 1400); },
  bounce() { tone(220, 0.05, 'sine', 0.07, 160); },
  whistle(long) {
    tone(2350, long ? 0.7 : 0.22, 'square', 0.05);
    setTimeout(() => tone(2350, long ? 0.7 : 0.22, 'square', 0.05), long ? 120 : 260);
    if (long) setTimeout(() => tone(2350, 0.9, 'square', 0.05), 260);
  },
  goal() {
    noiseBurst(1.4, 0.30, 2400);           // crowd roar
    tone(523, 0.35, 'triangle', 0.12); tone(659, 0.35, 'triangle', 0.12); tone(784, 0.6, 'triangle', 0.14);
  },
  click() { tone(660, 0.06, 'sine', 0.08); },
};

// ---------------------------------------------------------------- input
const keys = {};
const KEYMAP = {
  ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down',
  ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right',
};
window.addEventListener('keydown', (e) => {
  if (e.repeat) { if (KEYMAP[e.code]) e.preventDefault(); return; }
  keys[e.code] = true;
  if (KEYMAP[e.code]) e.preventDefault();
  if (e.code === 'Enter' && state === 'title') { sfx.click(); startMatch(); }
  if (e.code === 'KeyR' && (state === 'fulltime' || state === 'play' || state === 'goal')) { sfx.click(); startMatch(); }
  if (e.code === 'KeyP' && (state === 'play' || state === 'goal')) { paused = !paused; announce(paused ? 'Paused.' : 'Resumed.'); }
  if (e.code === 'KeyM') { muted = !muted; announce(muted ? 'Sound off.' : 'Sound on.'); }
  if (e.code === 'KeyQ' && state === 'play') switchControl();
  if (e.code === 'KeyX' && state === 'play' && !paused) doPass();
  if (e.code === 'Space' && state === 'play' && !paused) { doShoot(); e.preventDefault(); }
});
window.addEventListener('keyup', (e) => { keys[e.code] = false; });
canvas.addEventListener('mousedown', () => {
  ac();
  if (state === 'title') { sfx.click(); startMatch(); }
  else if (state === 'fulltime') { sfx.click(); startMatch(); }
});

function moveInput() {
  let x = 0, y = 0;
  if (keys.ArrowUp || keys.KeyW) y -= 1;
  if (keys.ArrowDown || keys.KeyS) y += 1;
  if (keys.ArrowLeft || keys.KeyA) x -= 1;
  if (keys.ArrowRight || keys.KeyD) x += 1;
  if (x && y) { x *= 0.7071; y *= 0.7071; }
  return { x, y };
}
function switchControl() {
  // Switch to the home outfield player nearest the ball.
  let best = null, bd = Infinity;
  for (const p of players) {
    if (p.team !== HOME || p.role === 'GK') continue;
    const d = Math.hypot(p.x - ball.x, p.y - ball.y);
    if (d < bd) { bd = d; best = p; }
  }
  if (best) controlled = best;
}

// ---------------------------------------------------------------- helpers
function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
function announce(msg) { statusEl.textContent = msg; }
function ballCarrier() { return players.find(p => p.hasBall) || null; }
function goalMouthY() { return { top: CY - GOAL_H / 2, bot: CY + GOAL_H / 2 }; }
function opponentGoalX(team) { return team.dir === 1 ? PITCH.x + PITCH.w : PITCH.x; }
function ownGoalX(team) { return team.dir === 1 ? PITCH.x : PITCH.x + PITCH.w; }

function spawnConfetti(x, y, color) {
  for (let i = 0; i < 160; i++) {
    confetti.push({
      x, y,
      vx: (Math.random() - 0.5) * 9, vy: -Math.random() * 8 - 2,
      g: 0.28, life: 90 + Math.random() * 60,
      color: [color, '#ffffff', '#ffd23f', '#7ee081'][Math.floor(Math.random() * 4)],
      size: 3 + Math.random() * 5, rot: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.3,
    });
  }
}

function doShoot() {
  if (!controlled || !controlled.hasBall || kickCooldown > 0) return;
  const p = controlled;
  const gx = opponentGoalX(p.team);
  const mouth = goalMouthY();
  // Aim at the far corner, nudged by the player's up/down input.
  const aimY = clamp(CY + (Math.random() - 0.5) * GOAL_H * 0.55 + (moveInput().y * 46), mouth.top + 12, mouth.bot - 12);
  const dx = gx - p.x, dy = aimY - p.y;
  const len = Math.hypot(dx, dy) || 1;
  const power = 13.5 + Math.min(4, dist(p, ball) * 0.1);
  ball.vx = (dx / len) * power; ball.vy = (dy / len) * power;
  ball.x = p.x + (dx / len) * 20; ball.y = p.y + (dy / len) * 20;
  p.hasBall = false; p.faceX = dx / len; p.faceY = dy / len;
  lastTouch = p; lastTouchTime = frame;
  kickCooldown = 22; shake = 5;
  sfx.kick();
}

function doPass() {
  if (!controlled || !controlled.hasBall || kickCooldown > 0) return;
  const p = controlled;
  // Best teammate: ahead towards the opponent goal, open, and not too close.
  let best = null, bestScore = -Infinity;
  for (const t of players) {
    if (t.team !== p.team || t === p) continue;
    const dx = t.x - p.x, dy = t.y - p.y;
    const d = Math.hypot(dx, dy);
    if (d < 40 || d > 560) continue;
    const ahead = (dx * p.team.dir) / (d || 1);           // 1 = straight upfield
    let openness = 0;
    for (const o of players) if (o.team !== p.team) openness += Math.max(0, 130 - dist(t, o));
    const sc = ahead * 2 + openness / 260 - d / 900;
    if (sc > bestScore) { bestScore = sc; best = t; }
  }
  if (!best) { doShoot(); return; }
  const leadX = best.x + best.vx * 8, leadY = best.y + best.vy * 8;
  const dx = leadX - p.x, dy = leadY - p.y;
  const d = Math.hypot(dx, dy) || 1;
  ball.vx = (dx / d) * 9.5; ball.vy = (dy / d) * 9.5;
  ball.x = p.x + (dx / d) * 20; ball.y = p.y + (dy / d) * 20;
  p.hasBall = false;
  lastTouch = p; lastTouchTime = frame;
  kickCooldown = 16;
  sfx.pass();
}

// ---------------------------------------------------------------- AI
function nearestToBall(team, excludeGK) {
  let best = null, bd = Infinity;
  for (const p of players) {
    if (p.team !== team) continue;
    if (excludeGK && p.role === 'GK') continue;
    const d = dist(p, ball);
    if (d < bd) { bd = d; best = p; }
  }
  return best;
}

function moveToward(p, tx, ty, speedMul) {
  const dx = tx - p.x, dy = ty - p.y;
  const d = Math.hypot(dx, dy);
  if (d < 2) { p.vx *= 0.8; p.vy *= 0.8; return; }
  const sp = p.speed * (speedMul || 1);
  const want = Math.min(sp, d * 0.25);
  p.vx += ((dx / d) * want - p.vx) * 0.35;
  p.vy += ((dy / d) * want - p.vy) * 0.35;
  p.faceX = dx / d; p.faceY = dy / d;
}

function aiAct(p) {
  const carrier = ballCarrier();
  const myBall = carrier && carrier.team === p.team;
  const oppGoalX = opponentGoalX(p.team);
  const ownGX = ownGoalX(p.team);
  const home = formationSpot(p.team, p.fx, p.fy);

  if (p.role === 'GK') {
    // Stay on the goal line, track the ball, rush out when it comes close.
    const guardX = ownGX + p.team.dir * 34;
    const guardY = clamp(ball.y, CY - GOAL_H / 2 - 10, CY + GOAL_H / 2 + 10);
    const ballNear = dist(p, ball) < 150 && Math.abs(ball.x - ownGX) < 260;
    if (p.hasBall) {
      // Hold briefly, then clear upfield.
      gkHoldTimer++;
      if (gkHoldTimer > 45) {
        const t = players.find(q => q.team === p.team && q.role === 'MF');
        const dx = t.x - p.x, dy = t.y - p.y, d = Math.hypot(dx, dy) || 1;
        ball.vx = (dx / d) * 10; ball.vy = (dy / d) * 10;
        ball.x = p.x + (dx / d) * 20; ball.y = p.y + (dy / d) * 20;
        p.hasBall = false; lastTouch = p; lastTouchTime = frame;
        gkHoldTimer = 0; sfx.kick();
      }
      return;
    }
    if (ballNear && Math.abs(ball.vx) > 1) moveToward(p, ball.x, ball.y, 1.25);
    else moveToward(p, guardX, guardY, 0.9);
    return;
  }

  if (myBall) {
    if (carrier === p) {
      // AI ball carrier: dribble upfield, shoot when in range, pass when pressured.
      const dGoal = Math.hypot(oppGoalX - p.x, CY - p.y);
      const pressured = players.some(o => o.team !== p.team && dist(o, p) < 55);
      if (dGoal < 300 && Math.abs(p.y - CY) < 190 && frame % 3 === 0 && Math.random() < 0.10) {
        aiShoot(p);
      } else if (pressured && Math.random() < 0.06) {
        aiPass(p);
      } else {
        const tx = p.x + p.team.dir * 120;
        const ty = clamp(p.y + (CY - p.y) * 0.25 + (Math.random() - 0.5) * 30, PITCH.y + 30, PITCH.y + PITCH.h - 30);
        moveToward(p, tx, ty, 1.0);
      }
    } else {
      // Support run: push upfield into space ahead of the carrier.
      const tx = clamp(home.x + p.team.dir * 130 + (carrier.x - home.x) * 0.35, PITCH.x + 40, PITCH.x + PITCH.w - 40);
      const ty = clamp(home.y + (carrier.y - CY) * 0.3, PITCH.y + 30, PITCH.y + PITCH.h - 30);
      moveToward(p, tx, ty, 0.85);
    }
    return;
  }

  // Defending: closest chases, second presses, rest hold shape (shifted toward ball).
  const chaser = nearestToBall(p.team, true);
  const second = (() => {
    let b = null, bd = Infinity;
    for (const q of players) {
      if (q.team !== p.team || q.role === 'GK' || q === chaser) continue;
      const d = dist(q, ball);
      if (d < bd) { bd = d; b = q; }
    }
    return b;
  })();
  if (p === chaser) {
    const leadX = ball.x + ball.vx * 6, leadY = ball.y + ball.vy * 6;
    moveToward(p, leadX, leadY, 1.08);
  } else if (p === second) {
    // Cut the passing lane between the ball and the opponent goal.
    const tx = (ball.x + oppGoalX) / 2, ty = (ball.y + CY) / 2;
    moveToward(p, tx, ty, 0.95);
  } else {
    const tx = clamp(home.x + (ball.x - CX) * 0.28, PITCH.x + 30, PITCH.x + PITCH.w - 30);
    const ty = clamp(home.y + (ball.y - CY) * 0.35, PITCH.y + 24, PITCH.y + PITCH.h - 24);
    moveToward(p, tx, ty, 0.8);
  }
}

function aiShoot(p) {
  const gx = opponentGoalX(p.team);
  const mouth = goalMouthY();
  const aimY = clamp(CY + (Math.random() - 0.5) * GOAL_H * 0.6, mouth.top + 14, mouth.bot - 14);
  const dx = gx - p.x, dy = aimY - p.y, d = Math.hypot(dx, dy) || 1;
  const power = 12.5 + Math.random() * 2;
  ball.vx = (dx / d) * power; ball.vy = (dy / d) * power;
  ball.x = p.x + (dx / d) * 20; ball.y = p.y + (dy / d) * 20;
  p.hasBall = false; p.faceX = dx / d; p.faceY = dy / d;
  lastTouch = p; lastTouchTime = frame;
  shake = 4;
  sfx.kick();
}

function aiPass(p) {
  let best = null, bestScore = -Infinity;
  for (const t of players) {
    if (t.team !== p.team || t === p) continue;
    const d = dist(p, t);
    if (d < 50 || d > 520) continue;
    const ahead = ((t.x - p.x) * p.team.dir) / (d || 1);
    let openness = 0;
    for (const o of players) if (o.team !== p.team) openness += Math.max(0, 120 - dist(t, o));
    const sc = ahead * 2 + openness / 240 - d / 900;
    if (sc > bestScore) { bestScore = sc; best = t; }
  }
  if (!best) return;
  const dx = best.x - p.x, dy = best.y - p.y, d = Math.hypot(dx, dy) || 1;
  ball.vx = (dx / d) * 9.5; ball.vy = (dy / d) * 9.5;
  ball.x = p.x + (dx / d) * 20; ball.y = p.y + (dy / d) * 20;
  p.hasBall = false; lastTouch = p; lastTouchTime = frame;
  sfx.pass();
}

// ---------------------------------------------------------------- physics + update
function stepBall() {
  ball.x += ball.vx; ball.y += ball.vy;
  ball.vx *= 0.985; ball.vy *= 0.985;
  if (Math.abs(ball.vx) < 0.05) ball.vx = 0;
  if (Math.abs(ball.vy) < 0.05) ball.vy = 0;
  const mouth = goalMouthY();

  // Top / bottom walls.
  if (ball.y - BALL_R < PITCH.y) { ball.y = PITCH.y + BALL_R; ball.vy = Math.abs(ball.vy) * 0.72; sfx.bounce(); }
  if (ball.y + BALL_R > PITCH.y + PITCH.h) { ball.y = PITCH.y + PITCH.h - BALL_R; ball.vy = -Math.abs(ball.vy) * 0.72; sfx.bounce(); }

  // Left / right: goal mouth lets the ball into the net, posts bounce it back.
  // The goal registers once the ball centre is a ball-radius short of the back
  // of the net; the bounce-back branch must never fire while the ball is still
  // travelling through the mouth, or fast shots rebound off the line.
  const inMouth = ball.y > mouth.top && ball.y < mouth.bot;
  if (ball.x - BALL_R < PITCH.x) {
    if (inMouth) {
      if (ball.x < PITCH.x - GOAL_D + BALL_R) { onGoal(AWAY); return; }
    } else {
      ball.x = PITCH.x + BALL_R; ball.vx = Math.abs(ball.vx) * 0.72; sfx.bounce();
    }
  }
  if (ball.x + BALL_R > PITCH.x + PITCH.w) {
    if (inMouth) {
      if (ball.x > PITCH.x + PITCH.w + GOAL_D - BALL_R) { onGoal(HOME); return; }
    } else {
      ball.x = PITCH.x + PITCH.w - BALL_R; ball.vx = -Math.abs(ball.vx) * 0.72; sfx.bounce();
    }
  }
}

function onGoal(team) {
  if (state !== 'play') return;   // the ball rests in the net during the celebration — score it once
  if (team === HOME) score.home++; else score.away++;
  goalText = 'GOAL!  ' + team.name.toUpperCase();
  goalColor = team.color;
  state = 'goal'; goalTimer = 0;
  const gx = team.dir === 1 ? PITCH.x + PITCH.w : PITCH.x;
  spawnConfetti(gx, CY, team.color);
  shake = 8;
  sfx.goal(); sfx.whistle(false);
  const scorer = lastTouch && lastTouch.team === team ? lastTouch : null;
  announce('Goal! ' + team.name + (scorer ? ' — ' + scorer.name + ' scores.' : '') +
    ' ' + score.home + ' - ' + score.away + '.');
  kickoffTeam = team === HOME ? AWAY : HOME;
}

function stepPlayers() {
  for (const p of players) {
    // Human-controlled home player.
    if (p === controlled && state === 'play') {
      const mv = moveInput();
      const sprint = (keys.ShiftLeft || keys.ShiftRight) ? 1.25 : 1;
      const sp = p.speed * sprint;
      p.vx += (mv.x * sp - p.vx) * 0.4;
      p.vy += (mv.y * sp - p.vy) * 0.4;
      if (mv.x || mv.y) { p.faceX = mv.x; p.faceY = mv.y; }
    } else if (state === 'play') {
      aiAct(p);
    }
    p.x += p.vx; p.y += p.vy;
    p.vx *= 0.86; p.vy *= 0.86;
    // Keep players on the pitch (goalkeepers may step slightly into the net area).
    const margin = p.role === 'GK' ? GOAL_D + 6 : 4;
    p.x = clamp(p.x, PITCH.x - margin + PLAYER_R, PITCH.x + PITCH.w + margin - PLAYER_R);
    p.y = clamp(p.y, PITCH.y + PLAYER_R, PITCH.y + PITCH.h - PLAYER_R);
  }
  // Soft separation so players do not stack.
  for (let i = 0; i < players.length; i++) {
    for (let j = i + 1; j < players.length; j++) {
      const a = players[i], b = players[j];
      const dx = b.x - a.x, dy = b.y - a.y;
      const d = Math.hypot(dx, dy), min = PLAYER_R * 2 - 2;
      if (d > 0.01 && d < min) {
        const push = (min - d) / 2, nx = dx / d, ny = dy / d;
        a.x -= nx * push; a.y -= ny * push;
        b.x += nx * push; b.y += ny * push;
      }
    }
  }
}

function stepPossession() {
  const carrier = ballCarrier();
  if (carrier) {
    // Dribble: the ball rides just ahead of the carrier.
    const bx = carrier.x + carrier.faceX * 19, by = carrier.y + carrier.faceY * 19;
    ball.x += (bx - ball.x) * 0.5; ball.y += (by - ball.y) * 0.5;
    ball.vx = carrier.vx; ball.vy = carrier.vy;
    // Tackle: a nearby opponent can poke the ball loose.
    if (stealCooldown <= 0) {
      for (const o of players) {
        if (o.team === carrier.team || o === carrier) continue;
        if (dist(o, carrier) < 26 && frame % 2 === 0 && Math.random() < 0.05) {
          const dx = ball.x - o.x, dy = ball.y - o.y, d = Math.hypot(dx, dy) || 1;
          carrier.hasBall = false;
          ball.vx = (dx / d) * 4.5 + (Math.random() - 0.5) * 3;
          ball.vy = (dy / d) * 4.5 + (Math.random() - 0.5) * 3;
          lastTouch = o; lastTouchTime = frame;
          stealCooldown = 50;
          sfx.pass();
          break;
        }
      }
    }
    return;
  }
  // Loose ball: the first player close enough, with the ball slow enough, takes it.
  const speed = Math.hypot(ball.vx, ball.vy);
  if (speed < 7.5) {
    let best = null, bd = Infinity;
    for (const p of players) {
      const d = dist(p, ball);
      if (d < bd) { bd = d; best = p; }
    }
    if (best && bd < PLAYER_R + BALL_R + 5) {
      best.hasBall = true;
      lastTouch = best; lastTouchTime = frame;
      ball.vx = 0; ball.vy = 0;
      if (best.team === HOME && best.role !== 'GK') controlled = best;
    }
  }
}

function update(dt) {
  // Fixed 60 Hz simulation steps, so the game plays identically on 60 Hz,
  // 120 Hz and 144 Hz displays (headless Chrome also runs rAF unthrottled).
  acc += Math.min(dt, 0.1);
  let n = 0;
  while (acc >= STEP && n < 5) { stepSim(); acc -= STEP; n++; }
  if (n === 5) acc = 0;
}

function stepSim() {
  const dt = STEP;
  frame++;
  if (kickCooldown > 0) kickCooldown--;
  if (stealCooldown > 0) stealCooldown--;
  if (shake > 0) shake *= 0.88;
  for (const c of confetti) {
    c.x += c.vx; c.y += c.vy; c.vy += c.g; c.rot += c.vr; c.life--;
  }
  confetti = confetti.filter(c => c.life > 0 && c.y < H + 20);

  if (state === 'play' && !paused) {
    clock += dt;
    stepPlayers();
    stepBall();
    if (state === 'play') stepPossession();   // stepBall may have scored
    // Auto-switch control to the home player nearest the ball when defending.
    if (!ballCarrier() || ballCarrier().team === AWAY) {
      const near = nearestToBall(HOME, true);
      if (near && controlled !== near && dist(near, ball) < 260) controlled = near;
    }
    if (clock >= MATCH_SECONDS) {
      state = 'fulltime';
      sfx.whistle(true);
      announce('Full time! Azure Harbor ' + score.home + ' - ' + score.away + ' Ember Rovers.');
    }
  } else if (state === 'goal') {
    goalTimer += dt;
    stepPlayers();   // players mill around; the ball stays in the net
    if (goalTimer > 2.8) {
      resetPositions(kickoffTeam);
      state = 'play';
    }
  }
}

// ---------------------------------------------------------------- rendering
// Precomputed crowd dots so the stands look the same every frame.
const crowd = [];
(function seedCrowd() {
  let s = 20261208;
  const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
  const palette = ['#f2ead8', '#e8b4b8', '#a8c8e8', '#f2d38a', '#c8a8e8', '#8ad0a8', '#e88a5a', '#dddddd'];
  for (let i = 0; i < 900; i++) {
    const band = i % 2 === 0 ? 'top' : 'bottom';
    crowd.push({
      x: 20 + rnd() * (W - 40),
      y: band === 'top' ? 8 + rnd() * 62 : H - 70 + rnd() * 62,
      c: palette[Math.floor(rnd() * palette.length)],
      r: 2 + rnd() * 2.4,
      bob: rnd() * 6.28,
    });
  }
})();

function drawStands(t) {
  ctx.fillStyle = '#12351f';
  ctx.fillRect(0, 0, W, H);
  // Floodlight glow in the corners.
  for (const [lx, ly] of [[60, 30], [W - 60, 30], [60, H - 30], [W - 60, H - 30]]) {
    const g = ctx.createRadialGradient(lx, ly, 4, lx, ly, 150);
    g.addColorStop(0, 'rgba(255,244,200,0.55)');
    g.addColorStop(1, 'rgba(255,244,200,0)');
    ctx.fillStyle = g;
    ctx.fillRect(lx - 150, ly - 150, 300, 300);
    ctx.fillStyle = '#dfe6ee';
    ctx.fillRect(lx - 14, ly - 4, 28, 8);
    ctx.fillRect(lx - 2, ly - 4, 4, 26);
  }
  // Stands with crowd.
  ctx.fillStyle = '#1d4a2c';
  ctx.fillRect(0, 0, W, 84);
  ctx.fillRect(0, H - 84, W, 84);
  for (const c of crowd) {
    const bob = Math.sin(t / 480 + c.bob) * 1.2;
    ctx.fillStyle = c.c;
    ctx.beginPath(); ctx.arc(c.x, c.y + bob, c.r, 0, 6.2832); ctx.fill();
  }
  // Advertising boards.
  const ads = [
    ['LYNNFIELD PARK', '#ffd23f'], ['HARBOUR LIGHTS', '#7ec8ff'],
    ['AZURE HARBOR FC', '#ffffff'], ['EMBER ROVERS', '#ffb08a'], ['MAKE.FUN CUP', '#9dffb0'],
  ];
  ctx.font = 'bold 15px system-ui, sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (let i = 0; i < 5; i++) {
    const bx = 90 + i * 228;
    ctx.fillStyle = i % 2 ? '#f4f6f8' : '#173a24';
    ctx.fillRect(bx, PITCH.y - 26, 210, 20);
    ctx.fillStyle = ads[i][1];
    if (i % 2 === 0) ctx.fillStyle = '#173a24';
    ctx.fillText(ads[i][0], bx + 105, PITCH.y - 15);
  }
}

function drawPitch() {
  // Mow stripes.
  for (let i = 0; i < 10; i++) {
    ctx.fillStyle = i % 2 ? '#2f9e4f' : '#2a8f47';
    ctx.fillRect(PITCH.x + (i * PITCH.w) / 10, PITCH.y, PITCH.w / 10, PITCH.h);
  }
  ctx.strokeStyle = 'rgba(255,255,255,0.92)';
  ctx.lineWidth = 3;
  ctx.strokeRect(PITCH.x, PITCH.y, PITCH.w, PITCH.h);
  // Halfway line + centre circle + spot.
  ctx.beginPath(); ctx.moveTo(CX, PITCH.y); ctx.lineTo(CX, PITCH.y + PITCH.h); ctx.stroke();
  ctx.beginPath(); ctx.arc(CX, CY, 78, 0, 6.2832); ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath(); ctx.arc(CX, CY, 4, 0, 6.2832); ctx.fill();
  // Penalty boxes, six-yard boxes, arcs, spots.
  for (const dir of [1, -1]) {
    const gx = dir === 1 ? PITCH.x : PITCH.x + PITCH.w;
    const bx = dir === 1 ? PITCH.x : PITCH.x + PITCH.w - 150;
    ctx.strokeRect(bx, CY - 165, 150, 330);
    const sx = dir === 1 ? PITCH.x : PITCH.x + PITCH.w - 62;
    ctx.strokeRect(sx, CY - 92, 62, 184);
    ctx.beginPath();
    ctx.arc(dir === 1 ? PITCH.x + 118 : PITCH.x + PITCH.w - 118, CY, 4, 0, 6.2832);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(dir === 1 ? PITCH.x + 150 : PITCH.x + PITCH.w - 150, CY, 62, dir === 1 ? -0.93 : Math.PI - 0.93, dir === 1 ? 0.93 : Math.PI + 0.93);
    ctx.stroke();
  }
  // Corner arcs.
  for (const [cx, cy, a0] of [
    [PITCH.x, PITCH.y, 0], [PITCH.x + PITCH.w, PITCH.y, Math.PI / 2],
    [PITCH.x + PITCH.w, PITCH.y + PITCH.h, Math.PI], [PITCH.x, PITCH.y + PITCH.h, -Math.PI / 2],
  ]) { ctx.beginPath(); ctx.arc(cx, cy, 12, a0, a0 + Math.PI / 2); ctx.stroke(); }
  drawGoal(-1); drawGoal(1);
}

function drawGoal(dir) {
  const mouth = goalMouthY();
  const gx = dir === -1 ? PITCH.x : PITCH.x + PITCH.w;
  const outer = dir === -1 ? gx - GOAL_D : gx + GOAL_D;
  // Net: translucent white grid.
  ctx.fillStyle = 'rgba(255,255,255,0.20)';
  ctx.fillRect(Math.min(gx, outer), mouth.top, GOAL_D, GOAL_H);
  ctx.strokeStyle = 'rgba(255,255,255,0.45)';
  ctx.lineWidth = 1;
  for (let x = Math.min(gx, outer); x <= Math.max(gx, outer); x += 8) {
    ctx.beginPath(); ctx.moveTo(x, mouth.top); ctx.lineTo(x, mouth.bot); ctx.stroke();
  }
  for (let y = mouth.top; y <= mouth.bot; y += 9) {
    ctx.beginPath(); ctx.moveTo(Math.min(gx, outer), y); ctx.lineTo(Math.max(gx, outer), y); ctx.stroke();
  }
  // Posts + crossbar.
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(gx, mouth.top); ctx.lineTo(outer, mouth.top);
  ctx.lineTo(outer, mouth.bot); ctx.lineTo(gx, mouth.bot);
  ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath(); ctx.arc(gx, mouth.top, 5, 0, 6.2832); ctx.fill();
  ctx.beginPath(); ctx.arc(gx, mouth.bot, 5, 0, 6.2832); ctx.fill();
}

function drawPlayer(p, t) {
  // Shadow.
  ctx.fillStyle = 'rgba(0,0,0,0.30)';
  ctx.beginPath(); ctx.ellipse(p.x, p.y + 11, 13, 5, 0, 0, 6.2832); ctx.fill();
  // Controlled-player ring.
  if (p === controlled && state === 'play') {
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.arc(p.x, p.y, PLAYER_R + 6, 0, 6.2832); ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(p.x, p.y - PLAYER_R - 16);
    ctx.lineTo(p.x - 6, p.y - PLAYER_R - 26);
    ctx.lineTo(p.x + 6, p.y - PLAYER_R - 26);
    ctx.closePath(); ctx.fill();
  }
  // Shirt.
  const grad = ctx.createRadialGradient(p.x - 4, p.y - 5, 2, p.x, p.y, PLAYER_R + 2);
  grad.addColorStop(0, p.team.color);
  grad.addColorStop(1, p.team.dark);
  ctx.fillStyle = grad;
  ctx.beginPath(); ctx.arc(p.x, p.y, PLAYER_R, 0, 6.2832); ctx.fill();
  ctx.strokeStyle = 'rgba(0,0,0,0.35)';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  // Facing tick.
  ctx.strokeStyle = p.team.trim;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(p.x + p.faceX * 6, p.y + p.faceY * 6);
  ctx.lineTo(p.x + p.faceX * 13, p.y + p.faceY * 13);
  ctx.stroke();
  // Number.
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 13px system-ui, sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(String(p.num), p.x, p.y + 0.5);
  // Ball carrier glow.
  if (p.hasBall) {
    ctx.strokeStyle = 'rgba(255,210,63,0.9)';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(p.x, p.y, PLAYER_R + 3, t / 300, t / 300 + 4.5); ctx.stroke();
  }
}

function drawBall() {
  ctx.fillStyle = 'rgba(0,0,0,0.30)';
  ctx.beginPath(); ctx.ellipse(ball.x + 2, ball.y + 7, 8, 3.5, 0, 0, 6.2832); ctx.fill();
  ctx.fillStyle = '#f8f8f8';
  ctx.beginPath(); ctx.arc(ball.x, ball.y, BALL_R, 0, 6.2832); ctx.fill();
  ctx.strokeStyle = '#222222';
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.fillStyle = '#222222';
  ctx.beginPath(); ctx.arc(ball.x, ball.y, 3, 0, 6.2832); ctx.fill();
  ctx.fillStyle = 'rgba(34,34,34,0.75)';
  ctx.beginPath(); ctx.arc(ball.x - 5, ball.y - 4, 1.6, 0, 6.2832); ctx.fill();
  ctx.beginPath(); ctx.arc(ball.x + 5, ball.y - 3, 1.6, 0, 6.2832); ctx.fill();
  ctx.beginPath(); ctx.arc(ball.x + 1, ball.y + 5, 1.6, 0, 6.2832); ctx.fill();
}

function clockText() {
  const mins = Math.min(90, Math.floor(clock / 2) + 1);
  const secs = Math.floor((clock % 2) * 30);
  return String(mins).padStart(2, '0') + ':' + String(secs).padStart(2, '0');
}

function drawHUD(t) {
  // Scoreboard strip.
  ctx.fillStyle = 'rgba(10,24,16,0.92)';
  ctx.fillRect(0, 0, W, 84);
  ctx.fillStyle = HOME.color;
  ctx.fillRect(330, 14, 190, 56);
  ctx.fillStyle = AWAY.color;
  ctx.fillRect(760, 14, 190, 56);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 24px system-ui, sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(HOME.short, 425, 42);
  ctx.fillText(AWAY.short, 855, 42);
  // Score boxes.
  ctx.fillStyle = '#0c0f14';
  ctx.fillRect(520, 14, 70, 56);
  ctx.fillRect(690, 14, 70, 56);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 34px system-ui, sans-serif';
  ctx.fillText(String(score.home), 555, 43);
  ctx.fillText(String(score.away), 725, 43);
  ctx.fillStyle = '#ffd23f';
  ctx.font = 'bold 26px system-ui, sans-serif';
  ctx.fillText(state === 'title' ? '00:00' : clockText(), 640, 30);
  ctx.fillStyle = state === 'play' && !paused ? '#ff5a5a' : '#9aa5b1';
  ctx.beginPath(); ctx.arc(600, 58, 5, 0, 6.2832); ctx.fill();
  ctx.fillStyle = '#c8d2dc';
  ctx.font = '15px system-ui, sans-serif';
  ctx.fillText(state === 'title' ? 'KICK OFF' : state === 'fulltime' ? 'FULL TIME' : paused ? 'PAUSED' : 'LIVE', 640, 58);
  // Team names under the strip.
  ctx.fillStyle = '#e8eef4';
  ctx.font = '15px system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('Azure Harbor', 330, 82 - 6 + 6);
  ctx.textAlign = 'right';
  ctx.fillText('Ember Rovers', 950, 82 - 6 + 6);
  ctx.textAlign = 'center';
  // Bottom hint bar.
  ctx.fillStyle = 'rgba(10,24,16,0.85)';
  ctx.fillRect(0, H - 34, W, 34);
  ctx.fillStyle = '#c8d2dc';
  ctx.font = '14px system-ui, sans-serif';
  ctx.fillText('WASD / arrows move   ·   X pass   ·   Space shoot   ·   Q switch player   ·   Shift sprint   ·   P pause   ·   M sound ' + (muted ? 'off' : 'on') + '   ·   R restart', 640, H - 17);
}

function drawGoalBanner(t) {
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.fillRect(0, 300, W, 130);
  ctx.fillStyle = goalColor;
  ctx.font = 'bold 84px system-ui, sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('GOAL!', 640, 350);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 26px system-ui, sans-serif';
  const scorer = lastTouch && lastTouch.team && ((lastTouch.team === HOME && score.home > 0) || (lastTouch.team === AWAY && score.away > 0)) ? lastTouch : null;
  ctx.fillText(goalText + (scorer ? ' — ' + scorer.name + ' #' + scorer.num : '') + '     ' + score.home + ' - ' + score.away, 640, 405);
}

function drawTitle(t) {
  ctx.fillStyle = 'rgba(6,18,11,0.72)';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#ffd23f';
  ctx.font = 'bold 30px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('★  THE MAKE.FUN CUP  ★', 640, 190);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 96px system-ui, sans-serif';
  ctx.fillText('HARBOUR LIGHTS', 640, 300);
  ctx.font = 'bold 96px system-ui, sans-serif';
  ctx.fillStyle = '#7ec8ff';
  ctx.fillText('SOCCER', 640, 400);
  ctx.fillStyle = '#e8eef4';
  ctx.font = '26px system-ui, sans-serif';
  ctx.fillText('Azure Harbor  vs  Ember Rovers  ·  Lynnfield Park under the lights', 640, 470);
  const pulse = 0.6 + 0.4 * Math.sin(t / 350);
  ctx.fillStyle = 'rgba(255,210,63,' + pulse.toFixed(2) + ')';
  ctx.font = 'bold 30px system-ui, sans-serif';
  ctx.fillText('Press ENTER or click to kick off', 640, 550);
  ctx.fillStyle = '#c8d2dc';
  ctx.font = '19px system-ui, sans-serif';
  ctx.fillText('You play Azure Harbor (blue).  WASD move · X pass · Space shoot · Q switch · P pause · M mute · R restart', 640, 610);
  ctx.fillText('First to the final whistle wins — 90 minutes in 3 real minutes. Score more than the Rovers!', 640, 644);
}

function drawFulltime(t) {
  ctx.fillStyle = 'rgba(6,18,11,0.78)';
  ctx.fillRect(0, 0, W, H);
  const result = score.home > score.away ? 'AZURE HARBOR WIN!' : score.home < score.away ? 'EMBER ROVERS WIN' : "IT'S A DRAW";
  ctx.fillStyle = score.home >= score.away ? '#ffd23f' : '#ffb08a';
  ctx.font = 'bold 72px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('FULL TIME', 640, 260);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 54px system-ui, sans-serif';
  ctx.fillText(result, 640, 350);
  ctx.font = 'bold 44px system-ui, sans-serif';
  ctx.fillText('Azure Harbor ' + score.home + '  —  ' + score.away + ' Ember Rovers', 640, 440);
  const pulse = 0.6 + 0.4 * Math.sin(t / 350);
  ctx.fillStyle = 'rgba(255,210,63,' + pulse.toFixed(2) + ')';
  ctx.font = 'bold 28px system-ui, sans-serif';
  ctx.fillText('Press R or click to play again', 640, 540);
}

function drawConfetti() {
  for (const c of confetti) {
    ctx.save();
    ctx.translate(c.x, c.y); ctx.rotate(c.rot);
    ctx.fillStyle = c.color;
    ctx.fillRect(-c.size / 2, -c.size / 4, c.size, c.size / 2);
    ctx.restore();
  }
}

function render(t) {
  ctx.save();
  if (shake > 0.4) ctx.translate((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake);
  drawStands(t);
  drawPitch();
  // Draw players sorted by y so nearer players overlap correctly.
  const sorted = [...players].sort((a, b) => a.y - b.y);
  for (const p of sorted) drawPlayer(p, t);
  drawBall();
  drawConfetti();
  ctx.restore();
  drawHUD(t);
  if (state === 'goal') drawGoalBanner(t);
  if (state === 'title') drawTitle(t);
  if (state === 'fulltime') drawFulltime(t);
}

// ---------------------------------------------------------------- main loop
let lastTs = 0;
function loop(ts) {
  const dt = Math.min(0.05, (ts - lastTs) / 1000 || 0.016);
  lastTs = ts;
  update(dt);
  render(ts);
  requestAnimationFrame(loop);
}
makePlayers();
resetPositions(HOME);
state = 'title';
requestAnimationFrame(loop);

// ---------------------------------------------------------------- probe hooks (used by the local play-test only)
window.__soccer = {
  get state() { return state; },
  get paused() { return paused; },
  get score() { return { home: score.home, away: score.away }; },
  get clock() { return clock; },
  get ball() { return { x: ball.x, y: ball.y, vx: ball.vx, vy: ball.vy }; },
  get carrier() { const c = ballCarrier(); return c ? { team: c.team.short, num: c.num, name: c.name } : null; },
  get controlledNum() { return controlled ? controlled.num : null; },
  get players() {
    return players.map(p => ({ team: p.team.short, num: p.num, role: p.role, x: Math.round(p.x), y: Math.round(p.y), hasBall: p.hasBall }));
  },
  start() { startMatch(); },
  setClock(s) { clock = s; },
  placeBall(x, y) { ball.x = x; ball.y = y; ball.vx = 0; ball.vy = 0; for (const p of players) p.hasBall = false; },
  giveBallToHomeFW() {
    const fw = players.find(p => p.team === HOME && p.role === 'FW');
    fw.x = PITCH.x + PITCH.w - 320; fw.y = CY - 30;
    fw.hasBall = true; controlled = fw;
    ball.x = fw.x + 19; ball.y = fw.y; ball.vx = 0; ball.vy = 0;
    lastTouch = fw;
  },
};
