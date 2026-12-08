// Fresh play-test probe for Harbour Lights Soccer (written this session).
// Serves game/ over loopback, drives /opt/meta-chromium/chrome headless via CDP
// (raw WebSocket, Node stdlib only), plays the game with real keyboard events and
// checks the full loop: title -> kickoff -> move -> pass -> shoot -> goal ->
// clock -> full time -> restart, plus error/request hygiene and screenshots.
'use strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const WORK = '/home/hatch/workspace/makefun/work-soccer-20261208';
const CHROME = process.env.SOCCER_CHROME || '/home/hatch/.cache/ms-playwright/chromium-1193/chrome-linux/chrome';
const PORT = 8931;
const CDP_PORT = 9331;
const SHOTS = path.join(WORK, 'screenshots');

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg' };

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail: detail || '' });
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (detail ? '  — ' + detail : ''));
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ---- static server (game/ only, loopback) ----
const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(req.url.split('?')[0]);
  let fp = path.join(WORK, 'game', urlPath === '/' ? 'index.html' : urlPath);
  if (!fp.startsWith(path.join(WORK, 'game'))) { res.writeHead(403); res.end(); return; }
  fs.readFile(fp, (err, data) => {
    if (err) { res.writeHead(404); res.end('nf'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream' });
    res.end(data);
  });
});

function httpJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let d = ''; res.on('data', c => d += c); res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}

async function main() {
  await new Promise(r => server.listen(PORT, '127.0.0.1', r));
  fs.mkdirSync(SHOTS, { recursive: true });
  const chrome = spawn(CHROME, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--window-size=1280,800', '--remote-debugging-port=' + CDP_PORT,
    '--user-data-dir=/tmp/soccer-probe-profile', 'about:blank',
  ], { stdio: 'ignore' });
  const errors = [], failedReqs = [], externalReqs = [];
  let ws, msgId = 0;
  const pending = new Map();
  const events = [];
  try {
    // wait for CDP
    let targets = null;
    for (let i = 0; i < 40; i++) {
      await sleep(500);
      try { targets = await httpJson(`http://127.0.0.1:${CDP_PORT}/json/list`); break; } catch (e) { /* retry */ }
    }
    if (!targets) throw new Error('CDP did not come up');
    const page = targets.find(t => t.type === 'page');
    ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
      else if (m.method) events.push(m);
    };
    const send = (method, params) => new Promise((resolve) => {
      const id = ++msgId;
      pending.set(id, resolve);
      ws.send(JSON.stringify({ id, method, params: params || {} }));
    });
    const evalJs = async (expr) => {
      const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
      if (r.result && r.result.exceptionDetails) throw new Error('eval failed: ' + JSON.stringify(r.result.exceptionDetails).slice(0, 400));
      return r.result && r.result.result ? r.result.result.value : undefined;
    };
    const key = async (code, keyName, type) => {
      await send('Input.dispatchKeyEvent', { type: type || 'keyDown', code, key: keyName, windowsVirtualKeyCode: 0 });
    };
    const tap = async (code, keyName) => { await key(code, keyName, 'keyDown'); await sleep(60); await key(code, keyName, 'keyUp'); };
    const shot = async (name, quality) => {
      const r = await send('Page.captureScreenshot', { format: 'jpeg', quality: quality || 82 });
      const buf = Buffer.from(r.result.data, 'base64');
      fs.writeFileSync(path.join(SHOTS, name), buf);
      return buf.length;
    };

    await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/index.html` });
    await sleep(2500);

    // harvest console errors / failed / external requests so far and later
    const harvest = () => {
      for (const e of events) {
        if (e.method === 'Runtime.exceptionThrown') errors.push(JSON.stringify(e.params.exceptionDetails).slice(0, 300));
        if (e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error') errors.push(String(e.params.args.map(a => a.value || a.description).join(' ')).slice(0, 300));
        if (e.method === 'Network.loadingFailed') failedReqs.push(e.params.errorText || 'failed');
        if (e.method === 'Network.requestWillBeSent' && e.params.request && e.params.request.url) {
          const u = e.params.request.url;
          if (!u.startsWith('http://127.0.0.1') && !u.startsWith('data:') && !u.startsWith('blob:')) externalReqs.push(u);
        }
      }
      events.length = 0;
    };

    // 1. loads, title state
    const st0 = await evalJs('window.__soccer && window.__soccer.state');
    check('page loads, title state', st0 === 'title', 'state=' + st0);
    const coverBytes = await shot('01-cover-title.jpg');
    check('cover screenshot <256KiB', coverBytes < 262144, coverBytes + ' bytes');

    // 2. kickoff via Enter, clock runs
    await tap('Enter', 'Enter');
    await sleep(1200);
    const st1 = await evalJs('window.__soccer.state');
    const clk1 = await evalJs('window.__soccer.clock');
    check('Enter starts match', st1 === 'play', 'state=' + st1);
    check('match clock runs', clk1 > 0.5, 'clock=' + Number(clk1).toFixed(2) + 's');

    // 3. movement: hold ArrowRight, controlled player x increases
    const before = await evalJs('JSON.stringify(window.__soccer.players)');
    await key('ArrowRight', 'ArrowRight', 'keyDown');
    await key('ArrowUp', 'ArrowUp', 'keyDown');
    await sleep(1400);
    await key('ArrowRight', 'ArrowRight', 'keyUp');
    await key('ArrowUp', 'ArrowUp', 'keyUp');
    const after = await evalJs('JSON.stringify(window.__soccer.players)');
    const bP = JSON.parse(before), aP = JSON.parse(after);
    const cNum = await evalJs('window.__soccer.controlledNum');
    const bp = bP.find(p => p.team === 'AZH' && p.num === cNum);
    const ap = aP.find(p => p.team === 'AZH' && p.num === cNum);
    check('controlled player moves with keys', ap && bp && (ap.x > bp.x + 20 || ap.y < bp.y - 10), `num=${cNum} (${bp ? bp.x + ',' + bp.y : '?'}) -> (${ap ? ap.x + ',' + ap.y : '?'})`);

    // 4. pass: give ball to FW, tap X, ball leaves the player
    await evalJs('window.__soccer.giveBallToHomeFW()');
    await sleep(300);
    const carrier0 = await evalJs('JSON.stringify(window.__soccer.carrier)');
    await tap('KeyX', 'x');
    await sleep(500);
    const ballAfterPass = await evalJs('JSON.stringify(window.__soccer.ball)');
    check('pass moves the ball', carrier0 && JSON.parse(carrier0) && Math.abs(JSON.parse(ballAfterPass).vx) + Math.abs(JSON.parse(ballAfterPass).vy) > 0.5,
      'carrier=' + carrier0 + ' ball=' + ballAfterPass);

    // 5. shoot + goal: wait for live play, give ball to FW near goal, shoot, score registers.
    // A defender can legally tackle the ball away in the meantime, so retry the setup a few times.
    for (let i = 0; i < 30; i++) { await sleep(200); if ((await evalJs('window.__soccer.state')) === 'play') break; }
    const homeBefore = JSON.parse(await evalJs('JSON.stringify(window.__soccer.score)')).home;
    let scored = false, goalStateSeen = false, attempts = 0;
    while (!scored && attempts < 4) {
      attempts++;
      for (let i = 0; i < 30; i++) { await sleep(150); if ((await evalJs('window.__soccer.state')) === 'play') break; }
      await evalJs('window.__soccer.giveBallToHomeFW()');
      await sleep(80);
      await tap('Space', ' ');
      for (let i = 0; i < 6; i++) {
        await sleep(200);
        const s = await evalJs('JSON.stringify(window.__soccer.score)');
        const st = await evalJs('window.__soccer.state');
        if (st === 'goal') goalStateSeen = true;
        if (JSON.parse(s).home >= homeBefore + 1) { scored = true; break; }
      }
    }
    const sc1 = await evalJs('JSON.stringify(window.__soccer.score)');
    check('shot scores a goal', scored, 'score=' + sc1 + ' goalStateSeen=' + goalStateSeen + ' attempts=' + attempts);
    if (goalStateSeen) {
      const gb = await shot('03-goal.jpg');
      check('goal screenshot <256KiB', gb < 262144, gb + ' bytes');
    } else {
      check('goal screenshot <256KiB', false, 'no goal state to capture');
    }
    // wait for kickoff reset back to play
    for (let i = 0; i < 25; i++) { await sleep(200); if ((await evalJs('window.__soccer.state')) === 'play') break; }
    check('play resumes after goal', (await evalJs('window.__soccer.state')) === 'play');

    // 6. midplay action screenshot
    await key('ArrowLeft', 'ArrowLeft', 'keyDown'); await sleep(900); await key('ArrowLeft', 'ArrowLeft', 'keyUp');
    await tap('KeyX', 'x');
    await sleep(400);
    const mb = await shot('02-midplay-action.jpg');
    check('midplay screenshot <256KiB', mb < 262144, mb + ' bytes');

    // 7. wrong input: junk keys must not crash or change state
    for (const k of [['KeyF', 'f'], ['Digit1', '1'], ['KeyZ', 'z'], ['Tab', 'Tab']]) { await tap(k[0], k[1]); await sleep(120); }
    const stJunk = await evalJs('window.__soccer.state');
    check('junk keys do not break the game', stJunk === 'play' || stJunk === 'goal', 'state=' + stJunk);

    // 8. pause / mute
    await tap('KeyP', 'p'); await sleep(200);
    const paused = await evalJs('window.__soccer.paused');
    const clkP1 = await evalJs('window.__soccer.clock');
    await sleep(900);
    const clkP2 = await evalJs('window.__soccer.clock');
    check('pause freezes the clock', paused === true && Math.abs(clkP2 - clkP1) < 0.05, `paused=${paused} ${Number(clkP1).toFixed(2)}->${Number(clkP2).toFixed(2)}`);
    await tap('KeyP', 'p'); await sleep(200);
    check('unpause resumes', (await evalJs('window.__soccer.paused')) === false);
    await tap('KeyM', 'm'); await sleep(150);
    check('mute key does not crash', (await evalJs('window.__soccer.state')) === 'play');
    await tap('KeyM', 'm');

    // 9. clock to full time, then restart with R
    await evalJs('window.__soccer.setClock(178.6)');
    let ft = false;
    for (let i = 0; i < 20; i++) { await sleep(250); if ((await evalJs('window.__soccer.state')) === 'fulltime') { ft = true; break; } }
    check('match ends at full time', ft, 'state=' + (await evalJs('window.__soccer.state')));
    const ftBytes = await shot('04-fulltime.jpg');
    check('full-time screenshot <256KiB', ftBytes < 262144, ftBytes + ' bytes');
    await tap('KeyR', 'r'); await sleep(800);
    const stR = await evalJs('window.__soccer.state');
    const scR = await evalJs('JSON.stringify(window.__soccer.score)');
    check('R restarts a fresh match', stR === 'play' && JSON.parse(scR).home === 0 && JSON.parse(scR).away === 0, 'state=' + stR + ' score=' + scR);

    harvest();
    check('zero console/page errors', errors.length === 0, errors.slice(0, 3).join(' | ') || 'none');
    check('zero failed requests', failedReqs.length === 0, failedReqs.slice(0, 3).join(' | ') || 'none');
    check('zero external requests', externalReqs.length === 0, externalReqs.slice(0, 3).join(' | ') || 'none');
  } catch (e) {
    check('probe completed without exception', false, String(e).slice(0, 300));
  } finally {
    if (ws) ws.close();
    chrome.kill('SIGKILL');
    server.close();
  }
  const passed = results.filter(r => r.ok).length;
  console.log(`\n==== ${passed}/${results.length} checks passed ====`);
  if (passed !== results.length) process.exitCode = 1;
}
main();
