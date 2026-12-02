const $ = (id) => document.getElementById(id);
const AMBER = '#ffc53d';
const WHITE = '#ededed';
const BAD = '#ff6b57';
const cLeft = $('c-left');
const cRight = $('c-right');
const cComp = $('compass');

let D;
let scIdx = 0;
let fIdx = 0;
let frame = 0;
let playing = false;
let speed = 1;
let raf = 0;
let last = 0;
let acc = 0;

function curSc() { return D.scenarios[scIdx]; }
function curForest() { return curSc().forests[fIdx]; }
function maxFrames() {
  const f = curForest();
  return Math.max(f.left.frames.length, f.right.frames.length);
}

function sizeCanvas(c, cssH) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cssW = c.clientWidth || 320;
  c.width = Math.round(cssW * dpr);
  c.height = Math.round(cssH * dpr);
  c.style.height = cssH + 'px';
  const g = c.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { g, w: cssW, h: cssH };
}

function drawArena(canvas, run, trees, goal, sc, isRight) {
  const cssW = canvas.clientWidth || 340;
  const cssH = Math.round(Math.max(230, Math.min(310, cssW * 0.66)));
  const { g, w, h } = sizeCanvas(canvas, cssH);

  const xMin = -0.9;
  const xMax = 10.9;
  const yLim = D.meta.y_limit;
  const ySpan = (xMax - xMin) * (h / w);
  const yMin = -ySpan / 2;
  const yMax = ySpan / 2;
  const sx = (x) => ((x - xMin) / (xMax - xMin)) * w;
  const sy = (y) => ((yMax - y) / (yMax - yMin)) * h;
  const pxPerM = w / (xMax - xMin);

  g.fillStyle = '#0a0a0a';
  g.fillRect(0, 0, w, h);
  g.fillStyle = 'rgba(255,255,255,0.06)';
  for (let gx = 0; gx <= 10; gx++) {
    for (let gy = -3; gy <= 3; gy++) {
      g.fillRect(Math.round(sx(gx)), Math.round(sy(gy)), 1.5, 1.5);
    }
  }

  g.save();
  g.strokeStyle = 'rgba(255,255,255,0.12)';
  g.setLineDash([4, 5]);
  g.lineWidth = 1;
  for (const yb of [yLim, -yLim]) {
    g.beginPath();
    g.moveTo(0, sy(yb));
    g.lineTo(w, sy(yb));
    g.stroke();
  }
  g.restore();

  for (const [tx, ty, tr] of trees) {
    if (tx < xMin - 0.5 || tx > xMax + 0.5 || ty < yMin - 0.5 || ty > yMax + 0.5) continue;
    g.beginPath();
    g.arc(sx(tx), sy(ty), Math.max(2, tr * pxPerM), 0, Math.PI * 2);
    g.fillStyle = '#1b1b1b';
    g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.22)';
    g.lineWidth = 1;
    g.stroke();
  }

  g.beginPath();
  g.arc(sx(goal[0]), sy(goal[1]), 0.4 * pxPerM, 0, Math.PI * 2);
  g.fillStyle = 'rgba(255,197,61,0.10)';
  g.fill();
  g.strokeStyle = AMBER;
  g.lineWidth = 1.4;
  g.stroke();

  g.beginPath();
  g.arc(sx(0), sy(0), 3, 0, Math.PI * 2);
  g.fillStyle = 'rgba(255,255,255,0.5)';
  g.fill();

  const frames = run.frames;
  const idx = Math.min(frame, frames.length - 1);
  const fr = frames[idx];
  const done = idx === frames.length - 1;
  const faultSet = new Set(sc.fault_beams || []);
  const showFaultBeams = (sc.fault_kind === 'blocked') || (sc.fault_kind === 'dead' && isRight);

  if (!done) {
    const angles = D.meta.fan_angles;
    for (let i = 0; i < angles.length; i++) {
      const ang = fr.yaw + (angles[i] * Math.PI) / 180;
      const rm = fr.r[i];
      const ex = fr.x + rm * Math.cos(ang);
      const ey = fr.y + rm * Math.sin(ang);
      const isFault = showFaultBeams && faultSet.has(i);
      g.save();
      g.beginPath();
      g.moveTo(sx(fr.x), sy(fr.y));
      g.lineTo(sx(ex), sy(ey));
      if (isFault && sc.fault_kind === 'dead') {
        g.strokeStyle = 'rgba(255,107,87,0.42)';
        g.setLineDash([3, 3]);
        g.lineWidth = 1.1;
      } else if (isFault && sc.fault_kind === 'blocked') {
        g.strokeStyle = BAD;
        g.lineWidth = 1.6;
      } else {
        g.strokeStyle = run.ok ? 'rgba(255,197,61,0.22)' : 'rgba(255,255,255,0.14)';
        g.lineWidth = 0.9;
      }
      g.stroke();
      g.restore();
    }
  }

  g.save();
  g.beginPath();
  for (let i = 0; i <= idx; i++) {
    const px = sx(frames[i].x);
    const py = sy(frames[i].y);
    if (i === 0) g.moveTo(px, py);
    else g.lineTo(px, py);
  }
  g.strokeStyle = run.ok ? WHITE : 'rgba(255,197,61,0.75)';
  g.lineWidth = run.ok ? 2.2 : 1.9;
  if (!run.ok) g.setLineDash([5, 4]);
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.stroke();
  g.restore();

  const dx = sx(fr.x);
  const dy = sy(fr.y);
  if (done && !run.ok) {
    g.save();
    g.strokeStyle = BAD;
    g.lineWidth = 2.2;
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(dx - 5, dy - 5);
    g.lineTo(dx + 5, dy + 5);
    g.moveTo(dx + 5, dy - 5);
    g.lineTo(dx - 5, dy + 5);
    g.stroke();
    g.restore();
  } else {
    g.save();
    g.translate(dx, dy);
    g.rotate(-fr.yaw);
    g.beginPath();
    g.moveTo(6.5, 0);
    g.lineTo(-4.5, -4);
    g.lineTo(-2.5, 0);
    g.lineTo(-4.5, 4);
    g.closePath();
    g.fillStyle = run.ok ? AMBER : '#ededed';
    g.fill();
    g.restore();
  }

  const stText = done
    ? (run.ok ? `GOAL · ${run.time.toFixed(1)} s` : `${run.outcome.toUpperCase()} · ${run.time.toFixed(1)} s`)
    : fr.st.toUpperCase();
  g.font = "500 10.5px 'Geist Mono', monospace";
  const tw = g.measureText(stText).width;
  g.fillStyle = 'rgba(10,10,10,0.85)';
  g.fillRect(8, 8, tw + 14, 22);
  g.strokeStyle = done
    ? (run.ok ? 'rgba(237,237,237,0.45)' : 'rgba(255,107,87,0.65)')
    : (fr.st.includes('flipped') || fr.st.includes('dead') ? 'rgba(255,107,87,0.6)'
      : fr.st.includes('tripped') || fr.st.includes('blocked') ? 'rgba(255,197,61,0.6)'
      : fr.st.includes('isolated') ? 'rgba(237,237,237,0.5)'
      : 'rgba(255,255,255,0.16)');
  g.lineWidth = 1;
  g.strokeRect(8, 8, tw + 14, 22);
  g.fillStyle = done
    ? (run.ok ? WHITE : BAD)
    : (fr.st.includes('flipped') || fr.st.includes('dead') ? BAD
      : fr.st.includes('tripped') || fr.st.includes('blocked') ? AMBER
      : WHITE);
  g.textBaseline = 'middle';
  g.fillText(stText, 15, 19);
}

function drawCompass(fr) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const S = 88;
  cComp.width = S * dpr;
  cComp.height = S * dpr;
  cComp.style.width = S + 'px';
  cComp.style.height = S + 'px';
  const g = cComp.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const cx = S / 2;
  const cy = S / 2;
  const rad = 36;
  const maxW = 0.28;

  g.fillStyle = '#0a0a0a';
  g.fillRect(0, 0, S, S);
  g.strokeStyle = 'rgba(255,255,255,0.10)';
  g.lineWidth = 1;
  g.beginPath();
  g.arc(cx, cy, rad * 0.5, 0, Math.PI * 2);
  g.stroke();
  g.beginPath();
  g.moveTo(cx - rad, cy);
  g.lineTo(cx + rad, cy);
  g.moveTo(cx, cy - rad);
  g.lineTo(cx, cy + rad);
  g.stroke();

  const drawVec = (vec, color, width, dash = []) => {
    const x = cx + Math.max(-rad, Math.min(rad, (vec[0] / maxW) * rad));
    const y = cy - Math.max(-rad, Math.min(rad, (vec[1] / maxW) * rad));
    g.save();
    g.strokeStyle = color;
    g.lineWidth = width;
    g.setLineDash(dash);
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(cx, cy);
    g.lineTo(x, y);
    g.stroke();
    g.fillStyle = color;
    g.beginPath();
    g.arc(x, y, width + 0.6, 0, Math.PI * 2);
    g.fill();
    g.restore();
  };

  drawVec(fr.wt, 'rgba(255,255,255,0.35)', 1.5, [2, 2]);
  drawVec(fr.wp, fr.st.includes('tripped') || fr.st.includes('isolated: ref') ? BAD : '#8a8a8a', 1.4);
  drawVec(fr.wr, '#a1a1a1', 1.4);
  drawVec(fr.wu, AMBER, 2.2);
}

function makeRow(label, leftVal, rightVal, leftCls = '', rightCls = '', sep = false) {
  const tr = document.createElement('tr');
  if (sep) tr.className = 'sep';
  const th = document.createElement('th');
  th.textContent = label;
  const tdL = document.createElement('td');
  tdL.textContent = leftVal;
  if (leftCls) tdL.className = leftCls;
  const tdR = document.createElement('td');
  tdR.textContent = rightVal;
  if (rightCls) tdR.className = rightCls;
  tr.append(th, tdL, tdR);
  return tr;
}

function renderSide() {
  const sc = curSc();
  const f = curForest();
  const lf = f.left.frames[Math.min(frame, f.left.frames.length - 1)];
  const rf = f.right.frames[Math.min(frame, f.right.frames.length - 1)];
  const lDone = frame >= f.left.frames.length - 1;
  const rDone = frame >= f.right.frames.length - 1;
  const dist = (fr) => Math.hypot(f.goal[0] - fr.x, f.goal[1] - fr.y).toFixed(1) + ' m';
  const minR = (fr) => Math.min(...fr.r).toFixed(2) + ' m';

  const stCls = (st, done, ok) => {
    if (done) return ok ? '' : 'bad';
    if (st.includes('flipped') || st.includes('dead')) return 'bad';
    if (st.includes('tripped') || st.includes('blocked')) return 'amber';
    return '';
  };

  const tbody = $('telem-body');
  tbody.replaceChildren(
    makeRow('status', lDone ? f.left.outcome : lf.st, rDone ? f.right.outcome : rf.st, stCls(lf.st, lDone, f.left.ok), stCls(rf.st, rDone, f.right.ok)),
    makeRow('speed', `${lf.v.toFixed(2)} m/s`, `${rf.v.toFixed(2)} m/s`),
    makeRow('tilt', `${lf.tilt.toFixed(1)}\u00b0`, `${rf.tilt.toFixed(1)}\u00b0`),
    makeRow('min beam', minR(lf), minR(rf)),
    makeRow('to goal', dist(lf), dist(rf)),
    makeRow('outcome', `${f.left.outcome} (${f.left.time.toFixed(1)}s)`, `${f.right.outcome} (${f.right.time.toFixed(1)}s)`, f.left.ok ? '' : 'bad', f.right.ok ? '' : 'bad', true),
  );

  const wp = $('wind-panel');
  if (!sc.show_wind) {
    wp.hidden = true;
    return;
  }
  wp.hidden = false;
  drawCompass(rf);
  const mag = (v) => Math.hypot(v[0], v[1]);
  const channels = [
    ['true', rf.wt, ''],
    ['IMU pri', rf.wp, rf.st.includes('tripped') || rf.st.includes('isolated: ref') ? 'bad' : ''],
    ['vel ref', rf.wr, rf.st.includes('isolated: ref') ? 'hi' : ''],
    ['tilt arb', rf.wa, ''],
    ['to MLP', rf.wu, 'amber'],
  ];
  const maxBar = 0.28;
  const wbox = $('wind-bars');
  wbox.replaceChildren(...channels.map(([name, vec, cls]) => {
    const val = vec[0];
    const pct = Math.min(50, (Math.abs(val) / maxBar) * 50);
    const left = val >= 0 ? 50 : 50 - pct;
    const row = document.createElement('div');
    row.className = 'wrow';
    const wk = document.createElement('span');
    wk.className = 'wk';
    wk.textContent = name;
    const track = document.createElement('div');
    track.className = 'wtrack';
    const mid = document.createElement('div');
    mid.className = 'wmid';
    const bar = document.createElement('div');
    bar.className = cls ? `wbar ${cls}` : 'wbar';
    bar.style.left = `${left.toFixed(1)}%`;
    bar.style.width = `${pct.toFixed(1)}%`;
    track.append(mid, bar);
    const wv = document.createElement('span');
    wv.className = 'wv';
    wv.textContent = mag(vec).toFixed(2);
    row.append(wk, track, wv);
    return row;
  }));

  if (f.right.trip_s !== null && sc.flip_time !== null) {
    $('wind-note').textContent = `Flip at ${sc.flip_time.toFixed(1)} s · trip at ${f.right.trip_s.toFixed(2)} s · isolated ref at ${f.right.iso_s.toFixed(2)} s. Amber vector is active MLP input.`;
  } else {
    $('wind-note').textContent = 'Body-frame wind force in fraction of weight (mg). Amber vector is fed to the MLP.';
  }
}

function render() {
  const sc = curSc();
  const f = curForest();
  const n = maxFrames();
  $('scrub').max = n - 1;
  $('scrub').value = frame;
  const tNow = Math.min((frame * D.meta.dt_ms) / 1000, Math.max(f.left.time, f.right.time));
  $('clock').textContent = `t = ${tNow.toFixed(2)} s`;
  drawArena(cLeft, f.left, f.trees, f.goal, sc, false);
  drawArena(cRight, f.right, f.trees, f.goal, sc, true);
  renderSide();
}

function setFrame(k) {
  frame = Math.max(0, Math.min(maxFrames() - 1, k));
  render();
}

function setPlaying(on) {
  playing = on;
  $('play').setAttribute('aria-pressed', String(on));
  $('playicon').textContent = on ? '\u275a\u275a' : '\u25b6';
  $('playlabel').textContent = on ? 'Pause' : 'Play';
  cancelAnimationFrame(raf);
  if (on) {
    if (frame >= maxFrames() - 1) frame = 0;
    last = performance.now();
    acc = 0;
    const tick = (now) => {
      acc += (now - last) * speed;
      last = now;
      const steps = Math.floor(acc / D.meta.dt_ms);
      if (steps > 0) {
        acc -= steps * D.meta.dt_ms;
        if (frame + steps >= maxFrames() - 1) {
          setFrame(maxFrames() - 1);
          setPlaying(false);
          return;
        }
        setFrame(frame + steps);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  }
}

function selectScenario(i, fi = 0) {
  scIdx = i;
  fIdx = fi;
  const sc = curSc();
  const f = curForest();
  document.querySelectorAll('#sc-tabs button').forEach((b, k) => b.setAttribute('aria-pressed', String(k === scIdx)));
  const seedTabs = $('seed-tabs');
  seedTabs.replaceChildren(...sc.forests.map((fo, k) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('aria-pressed', String(k === fIdx));
    btn.textContent = `Seed ${fo.seed.toLocaleString('en-US')}`;
    btn.addEventListener('click', () => {
      setPlaying(false);
      selectScenario(scIdx, k);
    });
    return btn;
  }));
  $('sc-title').textContent = sc.title;
  $('sc-sub').textContent = sc.subtitle;
  $('sc-seed').textContent = `Sealed forest ${f.seed.toLocaleString('en-US')} · ${f.trees.length} trunks`;
  $('left-name').textContent = sc.left_label;
  $('left-stat').textContent = sc.left_stat;
  $('right-name').textContent = sc.right_label;
  $('right-stat').textContent = sc.right_stat;
  setPlaying(false);
  setFrame(0);
}

async function start() {
  D = await (await fetch('flights.json')).json();
  const scTabs = $('sc-tabs');
  scTabs.replaceChildren(...D.scenarios.map((s, k) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('aria-pressed', String(k === 0));
    btn.textContent = s.tab;
    btn.addEventListener('click', () => selectScenario(k, 0));
    return btn;
  }));
  document.querySelectorAll('[data-speed]').forEach((b) => b.addEventListener('click', () => {
    speed = +b.dataset.speed;
    document.querySelectorAll('[data-speed]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  }));
  $('play').addEventListener('click', () => setPlaying(!playing));
  $('scrub').addEventListener('input', (e) => {
    setPlaying(false);
    setFrame(+e.target.value);
  });
  $('viewer').addEventListener('keydown', (e) => {
    const big = e.shiftKey ? 10 : 1;
    if (e.key === ' ' || e.key === 'k') setPlaying(!playing);
    else if (e.key === 'ArrowRight') { setPlaying(false); setFrame(frame + big); }
    else if (e.key === 'ArrowLeft') { setPlaying(false); setFrame(frame - big); }
    else if (e.key === 'Home') { setPlaying(false); setFrame(0); }
    else if (e.key === 'End') { setPlaying(false); setFrame(maxFrames() - 1); }
    else return;
    e.preventDefault();
  });
  selectScenario(0, 0);
  new ResizeObserver(() => render()).observe(cLeft);
  document.fonts?.ready.then(render);
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) setPlaying(true);
  window.__ready = true;
}

start().catch((e) => {
  console.error(e);
  $('sc-title').textContent = 'Flight data could not be loaded.';
});
