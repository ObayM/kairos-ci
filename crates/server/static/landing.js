const root = document.documentElement;
const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const span = (x, a, b) => clamp((x - a) / (b - a));
const ease = (x) => x * x * (3 - 2 * x);
const mix = (a, b, t) => a + (b - a) * t;
const live = () => root.classList.contains('live');
const WHITE = [1, 1, 1];
const Track = {
  log: [], at: {}, until: 0, bucket: {}, n: 0, paused: false,
  hold: { testing: 2500, making: 3000 },
  touch(kind) { this.at[kind] = performance.now(); },
  read(ms) { this.until = performance.now() + ms; },
  now() {
    if (this.paused || document.hidden) return null;
    const t = performance.now();
    let best = null, when = 0;
    for (const k in this.hold) if (this.at[k] && t - this.at[k] < this.hold[k] && this.at[k] > when) { best = k; when = this.at[k]; }
    return best || (t < this.until ? 'reading' : null);
  },
  tick() {
    const k = this.now();
    if (k) this.bucket[k] = (this.bucket[k] || 0) + 1;
    if (++this.n % 10) return;
    const best = Object.entries(this.bucket).sort((a, b) => b[1] - a[1])[0];
    this.bucket = {};
    if (best) this.log.push(best[0]);
    else if (this.log.length && this.log.at(-1)) this.log.push(null);
    else return;
    this.show();
  },
  get work() { const w = {}; for (const k of Object.keys(KINDS)) { const n = this.log.filter((x) => x === k).length; if (n) w[k] = n; } return w; },
  get total() { return this.log.filter(Boolean).length; },
  show() { $('#tray-t').textContent = secs(this.total); if (!$('#panel').hidden) Panel.draw(); },
};

const Panel = {
  el: $('#panel'), btn: $('#tray'), choosing: false,
  open() { this.el.hidden = false; this.btn.setAttribute('aria-expanded', true); this.choosing = false; this.draw(); $('.panel-f button', this.el).focus({ preventScroll: true }); },
  close(back) { if (this.el.hidden) return; this.el.hidden = true; this.btn.setAttribute('aria-expanded', false); if (back) this.btn.focus({ preventScroll: true }); },
  pause(ms) { Track.paused = true; clearTimeout(this.t); this.t = setTimeout(() => { Track.paused = false; this.draw(); }, Math.min(ms, 2e9)); this.choosing = false; this.draw(); $('.panel-f button', this.el).focus({ preventScroll: true }); },
  draw() {
    const w = Track.work, total = Track.total, now = Track.now(), key = [total, now, Track.paused, this.choosing].join();
    if (key === this.key && this.el.innerHTML) return;
    this.key = key;
    const had = this.el.contains(document.activeElement) ? $$('button', this.el).indexOf(document.activeElement) : -1;
    const d = new Date(), m = d.getHours() * 60 + d.getMinutes();
    const page = { ...w }, art = w.making || 0;
    delete page.making;
    const most = Math.max(sum(page), art, 1);
    const row = (n, o) => `<div><p>${n}<b>${secs(sum(o))}</b></p><div style="width:${Math.max(3, sum(o) / most * 100)}%">${stack(o)}</div></div>`;
    const on = Track.paused ? 'Paused' : now ? (now === 'making' ? 'duck.png' : 'this page') : 'Taking a break';
    this.el.innerHTML = `<div class="panel-t"><div class="panel-c"><canvas aria-hidden="true"></canvas><p><b>${secs(total)}</b>on this page</p></div>
      <div class="panel-n">${now ? '<p><i></i>Now</p>' : ''}<b>${on}</b>${now ? KINDS[now].name : ''}</div></div>
      <div class="panel-b">${sum(page) ? row('this page', page) : ''}${art ? row('duck.png', { making: art }) : ''}${total ? '' : '<p>Look around for a bit and your time shows up here.</p>'}</div>
      <div class="panel-f">${this.choosing ? '<button type="button" data-p="30">30 minutes</button><button type="button" data-p="60">1 hour</button><button type="button" data-p="0">Until tomorrow</button>' : `<button type="button" data-p="${Track.paused ? 'go' : 'ask'}">${Track.paused ? 'Resume' : 'Pause'}</button><button type="button" data-p="open">Open Kairos</button>`}</div>`;
    const best = Object.entries(w).sort((a, b) => b[1] - a[1])[0];
    dial($('canvas', this.el), best ? [{ a: m - 12, b: m + 8, kind: best[0] }] : [], m);
    if (had >= 0) $$('button', this.el)[Math.min(had, $$('button', this.el).length - 1)].focus({ preventScroll: true });
  },
  init() {
    this.btn.onclick = () => (this.el.hidden ? this.open() : this.close());
    this.el.onclick = (e) => {
      e.stopPropagation();
      const p = e.target.closest('button')?.dataset.p;
      if (p === 'ask') { this.choosing = true; this.draw(); $('.panel-f button', this.el).focus({ preventScroll: true }); } else if (p === 'go') { Track.paused = false; clearTimeout(this.t); this.draw(); } else if (p === 'open') { this.close(); goTo('#app'); } else if (p) this.pause(+p ? p * 6e4 : new Date().setHours(24, 0, 0, 0) - Date.now());
    };
    document.addEventListener('click', (e) => { if (!this.btn.contains(e.target)) this.close(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') this.close(this.el.contains(document.activeElement)); });
  },
};

const stage = $('#stage'), fstage = $('#fstage');
let heroField, footField, heroGeo, footGeo;

const rand = (seed) => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

/* You follow the hand inside the clock, then step back and see the whole day. */
const Clock = {
  init() {
    const day = DAYS.agent, first = day.sessions[0].at;
    // How much scrolling each stretch of the day gets: [from, to, share]. Breaks go by quickly.
    this.legs = [[first - 14, first, 6]];
    day.sessions.forEach((s, i) => { if (i) this.legs.push([day.sessions[i - 1].end, s.at, 16]); this.legs.push([s.at, s.end, s.end - s.at]); });
    this.legs.push([day.now, day.now + 6, 12]);
    this.long = sum(this.legs.map((l) => l[2]));
    this.tiles = RING.map((c) => ({ ...c, k: mostly(day.spans, c.t - 10.2, c.t + 10.2), at: this.place(c.t) })).filter((c) => c.k).sort((a, b) => a.t - b.t);
    $('#labs').innerHTML = day.sessions.map((s) => `<div class="lab"><b>${mins(sum(s.work))}</b>${s.project}<i></i></div>`).join('');
  },
  place(m) { let x = 0; for (const [a, b, n] of this.legs) { if (m <= b) return x + Math.max(0, m - a) / (b - a) * n; x += n; } return x; },
  minute(p, back) {
    let x = p * this.long, m = this.legs.at(-1)[1];
    for (const [a, b, n] of this.legs) { if (x <= n) { m = a + (b - a) * x / n; break; } x -= n; }
    return mix(m, 1440, ease(span(back, .06, .46)));
  },
  layout(W, H, bar, small, tall) {
    const title = $('#cap-d'), cap = $('#cap-c'), end = title.offsetTop + title.offsetHeight, room = H - end - 224;
    const d = tall ? Math.min(W - 32, room) : Math.min(H - end - 64, W * .46), R = d / 2;
    const x = W / 2, y = tall ? end + 24 + R + (room - d) / 3 : (H + end) / 2;
    Object.assign(this, { W, H, small, tall, x, y, d, cell: d / 25 });
    const el = $('#clock');
    Object.assign(el.style, { left: x - R + 'px', top: y - R + 'px', width: d + 'px', height: d + 'px' });
    el.style.setProperty('--d', d + 'px');
    $$('.lab').forEach((l, i) => {
      const s = DAYS.agent.sessions[i], a = (s.at + s.end) / 1440 * Math.PI, sx = Math.sin(a), line = $('i', l);
      l.style.cssText = line.style.cssText = '';
      if (tall) { l.style.left = x - R + (i % 2) * d * .54 + 'px'; l.style.top = y + R + 26 + (i >> 1) * 62 + 'px'; return; }
      l.classList.toggle('left', sx <= 0);
      l.style[sx > 0 ? 'left' : 'right'] = W / 2 + R + W * .05 + 'px';
      l.style.top = y - Math.cos(a) * R * .95 - 24 + 'px';
      line.style.width = R + W * .05 - Math.abs(sx) * R * .95 - 20 + 'px';
    });
    // Squares wait anywhere that holds no text and isn't where the hand will be.
    const r = rand(11), put = [], top = cap.offsetTop - (tall ? 0 : cap.offsetHeight / 2);
    const taken = (a, b) => (a > cap.offsetLeft - 26 && a < cap.offsetLeft + cap.offsetWidth + 26 && b > top - 26 && b < top + cap.offsetHeight + 26)
      || Math.hypot(a - W * (tall ? .5 : .69), b - H * (tall ? .68 : .54)) < Math.min(W, H) * .26;
    let gap = small ? 20 : 44;
    for (const c of this.tiles) {
      let a, b, n = 0;
      do { a = 16 + r() * (W - 32); b = bar + 20 + r() * (H - bar - 40); if (++n % 60 === 0) gap *= .85; } while (n < 900 && (taken(a, b) || put.some((p) => Math.hypot(p[0] - a, p[1] - b) < gap)));
      put.push([a, b]);
      Object.assign(c, { wx: a, wy: b, w1: r() * 6, w2: r() * 6 });
    }
  },
  disc(x, y, u) {
    const a = [], b = [];
    for (let j = 0; j < 25; j++) {
      let h = .5;
      while (Math.hypot(h + .5, j - 12) <= 12.45) h++;
      const t = y + (j - 12.5) * u;
      a.push([x + h * u, t], [x + h * u, t + u]); b.push([x - h * u, t], [x - h * u, t + u]);
    }
    return `polygon(${[...a, ...b.reverse()].map((p) => `${p[0].toFixed(1)}px ${p[1].toFixed(1)}px`).join()})`;
  },
  show(q, back, m) {
    const { W, H, tall, cell } = this, day = DAYS.agent;
    const e = this.els ??= { k: $('#clock'), mid: $('.clock-mid'), dark: [$('#inside'), $('#rim')], c: $('#cap-c'), d: $('#cap-d'), labs: $$('.lab'), t: $('.hud b'), what: $('.hud span'), who: $('.hud em') };
    const inn = ease(span(q, .1, .165)), gone = ease(span(q, .47, .56)), on = inn * (1 - gone), out = ease(span(back, .03, .52));
    const near = (this.small ? 44 : Math.max(56, W * .044)) / cell, a = Math.min(m, day.now) / 720 * Math.PI, r = 9.7 * cell * near;
    const fx = W * (tall ? .5 : .68), fy = H * (tall ? .68 : .55);
    const z = Math.exp(mix(Math.log(near), 0, out));
    const x = mix(W * .68, mix(fx - Math.sin(a) * r, this.x, out), inn), y = mix(H * .55, mix(fy + Math.cos(a) * r, this.y, out), inn);
    this.now = { x, y, u: cell * z * (1 - gone) };
    e.k.style.opacity = on > .01 ? 1 : 0;
    e.k.style.transform = `translate(${x - this.x}px,${y - this.y}px) scale(${on * z})`;
    e.mid.style.opacity = span(out, .55, .9);
    const clip = this.disc(x, y, cell * z * on * mix(3.3, 1, ease(span(out, 0, .85))));
    for (const d of e.dark) { d.style.visibility = on > 0 ? 'visible' : 'hidden'; d.style.clipPath = clip; }
    const text = ease(span(q, .15, .2)), leave = ease(span(q, .44, .49)), late = ease(span(back, .44, .56));
    e.c.style.opacity = text * (1 - leave) * (1 - span(back, .03, .14));
    e.c.style.transform = `translateY(${(1 - text) * 50}px)`;
    e.d.style.opacity = text * (1 - leave) * late;
    e.d.style.transform = `translateY(${(1 - late) * 24 - leave * 50}px)`;
    e.labs.forEach((l, i) => { const o = ease(span(back, .52 + i * .07, .6 + i * .07)) * (1 - leave); l.style.opacity = o; l.style.transform = `translateY(${(1 - o) * 10}px)`; });
    const s = day.spans.find((v) => m >= v.a && m < v.b), say = s ? KINDS[s.kind].say : 'on a break';
    e.t.textContent = clockOf(Math.min(m, day.now));
    e.what.textContent = say[0].toUpperCase() + say.slice(1);
    e.what.style.background = s ? color(s.kind) : '';
    e.who.textContent = s ? s.project : '';
  },
  move(p, t) {
    const { x, y, u } = this.now, X = p * this.long, A = heroField.tiles, idle = Math.min(this.small ? 13 : 22, this.cell * 1.05);
    this.tiles.forEach((c) => {
      const a = ease(clamp((X - c.at + 6) / 11)), wx = c.wx + Math.sin(t * .5 + c.w1) * 9, wy = c.wy + Math.cos(t * .42 + c.w2) * 9;
      const vx = x + (c.x - 12) * u - wx, vy = y + (c.y - 12) * u - wy, arc = Math.sin(Math.PI * a) * .16;
      const px = wx + vx * a - vy * arc, py = wy + vy * a + vx * arc, size = mix(idle, u * .93, a);
      for (let j = c.from; j < c.to; j++) { A[j * 4] = px; A[j * 4 + 1] = py; A[j * 4 + 2] = size; }
    });
    heroField.moved = true;
  },
};

/* Where every square goes at each stop of the scene. */
function build() {
  const W = innerWidth, H = $('#pin').clientHeight || innerHeight, small = W <= 760, tall = W <= 1000 || H > W, gl = live() && Cells.gl;
  const h1 = $('#h1'), dpr = Math.min(devicePixelRatio || 1, 2);
  if (small) h1.style.removeProperty('--h1'); else h1.style.setProperty('--h1', Math.min(stage.clientWidth / 5.75, (innerHeight - 76) * .165) + 'px');
  const cell = Math.max(2, Math.round(parseFloat(getComputedStyle(h1).fontSize) / 30 * dpr)) / dpr;
  const shape = Cells.read(stage, $$('.w', h1), cell), n = shape.cells.length, r = rand(7);
  shape.cells.forEach((c) => { c.goes = c.word === shape.words.length - 1; });
  heroGeo = { ...shape, n, cell, span: stage.clientWidth, rnd: Float32Array.from({ length: n }, r) };

  const fs = Cells.read(fstage, $$('.w', fstage), Math.max(3, Math.round(parseFloat(getComputedStyle($('#word')).fontSize) / 34 * dpr)) / dpr);
  footGeo = { ...fs, n: fs.cells.length, cell: fs.words[0].cell };

  /* The scene: cloud, clock, columns, the clock in the app. */
  const day = DAYS.agent, bar = 48;
  if (live()) Clock.layout(W, H, bar, small, tall);
  Scene.px = null;
  if (!gl) { bars(day, W, H, small, 1); return; }

  const A = Object.fromEntries(['aH', 'aS', 'aB', 'aD', 'aO'].map((k) => [k, new Float32Array(n * 2)]));
  A.aR = new Float32Array(n * 4); A.aP = new Float32Array(n); A.aK = new Float32Array(n); A.aQ = new Float32Array(n); A.aT = new Float32Array(n * 4);
  const lit = Clock.tiles, side = Scene.side = Math.max(1, Math.floor(Math.sqrt(n / lit.length)));
  lit.forEach((c, i) => { c.from = Math.ceil(i * n / lit.length); c.to = Math.ceil((i + 1) * n / lit.length); });
  const cols = bars(day, W, H, small, n), fill = {};
  // The clock in the app's window, wherever the window will come to rest.
  const wrap = $('#app'), dc = $('.wdial canvas'), keepT = wrap.style.transform;
  let dr = { left: W * .2, top: H * .3, width: 280 };
  if (dc) { wrap.style.transform = 'none'; const p = $('#pin').getBoundingClientRect(), b = dc.getBoundingClientRect(); dr = { left: b.left - p.left, top: b.top - p.top, width: b.width }; wrap.style.transform = keepT; }
  const dcell = dr.width / 25;
  const hid = shape.cells.map((_, i) => i);
  for (let i = n - 1; i > 0; i--) { const j = r() * (i + 1) | 0; [hid[i], hid[j]] = [hid[j], hid[i]]; }
  let si = 0, before = 0;
  const cap = small ? { w: W * .5, h: H * .24 } : { w: 470, h: 190 };
  for (let j = 0; j < n; j++) {
    const i = hid[j], c = shape.cells[i], m = (j + .5) / n * day.total;
    while (m > before + day.spans[si].b - day.spans[si].a) { before += day.spans[si].b - day.spans[si].a; si++; }
    const s = day.spans[si], t = s.a + m - before, kind = s.kind;
    A.aH.set([c.x, c.y], j * 2);
    let sx, sy, tries = 0;
    do { sx = r() * (W + 80) - 40; sy = bar + r() * (H - bar + 40); } while (((sx - W / 2) / cap.w) ** 2 + ((sy - H / 2) / cap.h) ** 2 < 1 + r() * .35 && ++tries < 30);
    A.aS.set([sx, sy], j * 2);
    const L = lit[j * lit.length / n | 0], a = (j - L.from) % (side * side);
    A.aO.set([((a % side) + .5) / side - .5, ((a / side | 0) + .5) / side - .5], j * 2);
    A.aQ[j] = KINDS[L.k].i;
    const b = cols[kind], f = fill[kind] = (fill[kind] ?? -1) + 1;
    A.aB.set([b.x + (f % b.per + .5) * b.s, b.y - ((f / b.per | 0) + .5) * b.s], j * 2);
    A.aD.set([dr.left + (L.x + .1 + r() * .8) * dcell, dr.top + (L.y + .1 + r() * .8) * dcell], j * 2);
    A.aR.set([heroGeo.rnd[i], r(), t / 1440, KINDS[kind].i], j * 4);
    A.aK[j] = KINDS[L.k].i;
    A.aP[j] = c.goes ? 8 : -1;
  }
  if (heroField) heroField.free();
  heroField = Cells.field(A);
  const gap = (cell * dpr < 4 ? 0 : Math.max(1, Math.round(cell * dpr * .14))) / dpr;
  Scene.sizes = [cell - gap, small ? 7 : 9, cols.s - Math.max(.5, cols.s * .16), Math.max(1.4, dcell * .24)];

  const fn = footGeo.n, F = { aH: new Float32Array(fn * 2), aS: new Float32Array(fn * 2), aR: new Float32Array(fn * 4), aP: new Float32Array(fn).fill(-1) };
  fs.cells.forEach((c, i) => {
    F.aH.set([c.x, c.y], i * 2);
    F.aS.set([r() * W, H * (.62 + r() * .4)], i * 2);
    F.aR.set([r(), r(), 0, [0, 1, 2, 3][r() * 4 | 0]], i * 4);
  });
  if (footField) footField.free();
  footField = Cells.field(F);
}

function bars(day, W, H, small, n) {
  const ks = byKind(day.work), side = small ? 14 : Math.max(24, W * .04), room = W - side * 2, gapX = small ? 8 : 30;
  const bw = (room - gapX * (ks.length - 1)) / ks.length, tall = H * (small ? .44 : .5), top = Math.max(...ks.map((k) => k[1]));
  const s = Math.sqrt(bw * tall / (n * top / day.total)), per = Math.max(1, Math.round(bw / s)), cell = bw / per, base = H - (small ? 78 : 104);
  const res = { s: cell };
  $('#bars').innerHTML = ks.map(([k, v]) => `<li style="--c:${color(k)};--w:${v / top * 100}%"><b>${mins(v)}</b><span>${small ? KINDS[k].name : { typing: 'Writing prompts', reading: 'Reading replies', editing: 'Editing code', testing: 'Testing it', making: 'Drawing the sprites' }[k]}</span><i></i></li>`).join('');
  ks.forEach(([k], i) => {
    const x = side + i * (bw + gapX);
    res[k] = { x, y: base, per, s: cell };
    if (live()) { const li = $$('#bars li')[i]; li.style.left = x + 'px'; li.style.top = base + 14 + 'px'; li.style.width = bw + 'px'; }
  });
  $('#b-line').textContent = `${mins(day.total)} of focus time on a ${WEEKDAY}, split by what you were doing. Agents ran for ${mins(day.agents)} alongside it.`;
  return res;
}

const Scene = {
  intro: 0, px: null,
  measure() { this.top = $('#day').offsetTop; this.H = $('#pin').clientHeight; this.hold = this.H * 1.55; this.len = $('#day').offsetHeight - this.H - this.hold; this.loose = this.top > this.H * 1.05 ? this.top - this.H * .5 : this.H * .1; this.ftop = fstage.getBoundingClientRect().top + scrollY; this.tun = $('#tunnel').offsetTop + $('#frames').offsetTop; this.tunLen = $('#tunnel').offsetHeight - this.H; },
  frame(t) {
    const y = scrollY, H = this.H, into = y - this.top, wait = .45 * this.len;
    // The rest of the scene waits at .45 while the clock steps back.
    const back = span(into, wait, wait + this.hold), q = clamp((into - back * this.hold) / this.len, -.3, 1.05);
    const p = [span(y, this.loose, this.top - H * .02), span(q, .13, .42), span(q, .49, .66), span(q, .73, .87)];
    const on = q !== this.q || back !== this.back || this.ready === undefined;
    this.q = q; this.back = back;
    if (on) {
      const s = this.cap ??= { s: $('#cap-s'), b: $('#cap-b'), a: $('#app'), sky: $('#sky'), li: null };
      const fade = (el, a, b, c, d) => { const i = ease(span(q, a, b)), o = ease(span(q, c, d)); el.style.opacity = i * (1 - o); el.style.transform = `translateY(${(1 - i) * 50 - o * 50}px)`; el.style.visibility = i * (1 - o) > .01 ? 'visible' : 'hidden'; };
      fade(s.s, -.11, -.02, .09, .13);
      fade(s.b, .58, .65, .73, .77);
      $$('#bars li').forEach((li, i) => { const o = ease(span(q, .6 + i * .01, .66 + i * .01)) * (1 - span(q, .73, .76)); li.style.opacity = o; li.style.transform = `translateY(${(1 - o) * 16}px)`; });
      s.sky.style.transform = `translateY(${(1 - ease(span(q, .72, .83))) * 101}%)`;
      const up = ease(span(q, .74, .86));
      s.a.style.transform = `translateY(${(1 - up) * 112}%)`;
      const dc = $('.wdial canvas');
      if (dc) { const ready = p[3] >= .985; if (this.ready !== ready || this.dc !== dc) { this.ready = ready; this.dc = dc; if (App.who === 'agent') dial(dc, DAYS.agent.spans, DAYS.agent.now, null, !ready); } }
      const m = Clock.minute(p[1], back);
      this.hand(m);
      Clock.show(q, back, m);
    }
    if (!Cells.gl || !live()) return;
    const gone = into > this.len + this.hold || p[3] >= .999, fh = fstage.offsetHeight, inFoot = y + H > this.ftop + fh * .3;
    if (gone && !inFoot) { if (!this.blank) { Cells.clear(); this.blank = true; } return; }
    this.blank = false;
    Cells.clear();
    if (inFoot) {
      const at = span(y + H, this.ftop + fh * .3, this.ftop + fh * .97);
      const x = fstage.getBoundingClientRect();
      Cells.draw(footField, { x: x.left, y: x.top, base: WHITE, p: [1 - at, 0, 0, 0], t, cell: footGeo.cell, span: x.width, sizes: [footGeo.cell - 1 / Cells.dpr, 13 * Math.min(1, at * 5), 1, 1] });
      return;
    }
    const b = stage.getBoundingClientRect();
    p[0] = Math.max(p[0], 1 - this.intro);
    const gather = span(q, .045, .125);
    if (gather > 0 && p[2] < 1) Clock.move(p[1], t);
    Cells.draw(heroField, { x: b.left, y: b.top, base: WHITE, p, t, cell: heroGeo.cell, span: heroGeo.span, sizes: this.sizes, gather, side: this.side });
  },
  hand(m) {
    const c = $('#face'), day = DAYS.agent, k = Math.round(m / 4.8);
    if (k === this.px) return;
    this.px = k;
    const s = 12, g = c.getContext('2d');
    if (c.width !== 900) { c.width = c.height = 900; }
    g.clearRect(0, 0, 900, 900);
    g.fillStyle = '#1d1633';
    for (let y = 0; y < 25; y++) for (let x = 0; x < 25; x++) if (Math.hypot(x - 12, y - 12) <= 12.45) g.fillRect(x * 36, y * 36, 36, 36);
    for (const d of RING) { g.fillStyle = d.t > m ? '#3d3570' : '#6a62a8'; g.fillRect(d.x * 36 + 14, d.y * 36 + 14, 8, 8); }
    g.fillStyle = PAL[7];
    for (let y = 0; y < 75; y++) for (let x = 0; x < 75; x++) {
      const dx = x - 37, dy = y - 37, r = Math.hypot(dx, dy);
      if (r < 22.2 || r > 23.6) continue;
      const t = ((Math.atan2(dx, -dy) / Math.PI / 2 + 1) % 1) * 1440;
      if (t <= m && day.ran.some((a) => t >= a.a - 1 && t <= a.b + 1)) g.fillRect(x * s, y * s, s - 2, s - 2);
    }
    const a = m / 720 * Math.PI;
    g.fillStyle = '#fff';
    for (let r = 21; r < 37; r += .5) g.fillRect(Math.round(37 + Math.sin(a) * r) * s, Math.round(37 - Math.cos(a) * r) * s, s, s);
    const at = day.spans.find((x) => m >= x.a && m < x.b), done = m >= 1439;
    const inDay = m > day.sessions[0].at && m < day.now;
    $('#c-time').textContent = done ? mins(day.total) : clockOf(m);
    $('#c-what').textContent = done ? 'of focus time' : at ? KINDS[at.kind].say : inDay ? 'a break' : '';
    $('#c-proj').textContent = done ? `a sample ${WEEKDAY}` : at ? at.project : '';
  },
};

const Tunnel = {
  cards: [], n: 22,
  init() {
    for (let i = 0; i < this.n; i++) { const c = document.createElement('canvas'); $('#tun-space').append(c); this.cards.push(c); }
    this.paint();
    Film.sub(() => { clearTimeout(this.t); this.t = setTimeout(() => this.paint(), 400); });
  },
  paint() { const l = Film.list; this.cards.forEach((c, i) => picture(c, l.length ? l[Math.round(i / (this.n - 1) * (l.length - 1))].px : '.'.repeat(144), 480)); },
  frame() {
    const p = (scrollY - Scene.tun) / Scene.tunLen;
    if (p < -.5 || p > 1.3 || p === this.p) return;
    this.p = p;
    this.box ??= [$('.tun-cap h2').offsetWidth / 2 + 20, $('.tun-cap').offsetHeight / 2 + 14];
    const gap = 430, cam = clamp(p, -.4, 1.2) * (this.n * gap + 200) - 900, mx = Pointer.sx, my = Pointer.sy;
    this.cards.forEach((c, i) => {
      const z = cam - i * gap, a = i * 2.39996, s = 900 / Math.max(80, 900 - z), dx = Math.cos(a), dy = Math.sin(a);
      const half = c.offsetWidth / 2, d = Math.min((this.box[0] + half * s * 1.12) / Math.max(.01, Math.abs(dx)), (this.box[1] + half * .625 * s * 1.12) / Math.max(.01, Math.abs(dy)));
      const show = z < 820 && z > -5200;
      c.style.visibility = show ? 'visible' : 'hidden';
      if (!show) return;
      c.style.opacity = clamp((z + 5200) / 1800) * clamp((820 - z) / 260);
      c.style.transform = `translate3d(${dx * d / s - mx * (z + 5200) * .012}px,${dy * d / s - my * (z + 5200) * .008}px,${z}px) rotateY(${-Math.cos(a) * 24}deg) rotateX(${Math.sin(a) * 14}deg)`;
    });
    const k = clamp(Math.round(clamp(p) * 17), 0, 17);
    $('#tun-t').textContent = `16:${String(2 + (k >> 1)).padStart(2, '0')}:${k & 1 ? '30' : '00'}`;
  },
};

function initPrivate() {
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      e.target.classList.add('go');
      io.unobserve(e.target);
    }
  }, { rootMargin: '0px 0px -18% 0px' });
  $$('#edge > div:not(.eh)').forEach((r) => io.observe(r));
}

const OS = {
  win: { cmd: $('#powershell').textContent, open: '<kbd style="--d:0">Win</kbd><span class="ty"><span style="--n:10;--d:.6">powershell</span></span><kbd style="--d:2">Enter</kbd>', what: 'Open PowerShell', how: 'Press the Windows key, type powershell and press Enter. A text window opens (that\'s the terminal).', paste: '<kbd style="--d:3">Ctrl</kbd><kbd style="--d:3.1">V</kbd><kbd style="--d:3.8">Enter</kbd>', where: 'tray, next to the clock' },
  mac: { cmd: $('#shell').textContent, open: '<kbd style="--d:0">⌘</kbd><kbd style="--d:.1">Space</kbd><span class="ty"><span style="--n:8;--d:.7">terminal</span></span><kbd style="--d:2">Enter</kbd>', what: 'Open Terminal', how: 'Press Command + Space, type terminal and press Enter.', paste: '<kbd style="--d:3">⌘</kbd><kbd style="--d:3.1">V</kbd><kbd style="--d:3.8">Enter</kbd>', where: 'menu bar' },
  linux: { cmd: $('#shell').textContent, open: '<kbd style="--d:0">Ctrl</kbd><kbd style="--d:.1">Alt</kbd><kbd style="--d:.2">T</kbd>', what: 'Open your terminal', how: 'This shortcut works on most setups. Otherwise open Terminal from your apps.', paste: '<kbd style="--d:3">Ctrl</kbd><kbd style="--d:3.1">Shift</kbd><kbd style="--d:3.2">V</kbd><kbd style="--d:3.9">Enter</kbd>', where: 'tray' },
};
function pickOS(k) {
  const o = OS[k];
  $$('.os button').forEach((b) => { const on = b.dataset.os === k; b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1; });
  $('#os-p').setAttribute('aria-labelledby', 'os-' + k);
  $('#cmd').textContent = o.cmd;
  $('#copy').textContent = 'Copy';
  $('#steps').innerHTML = `<li><div class="kb" aria-hidden="true">${o.open}</div><b>${o.what}</b><p>${o.how}</p></li><li><div class="kb" aria-hidden="true">${o.paste}</div><b>Paste the line</b><p>Copy the line above, paste it in and press Enter.</p></li><li><div class="kb"><a class="hc" href="${$('.bar-in').href}">Sign in with Hack Club</a></div><b>Sign in</b><p>Your browser opens to sign in. After that, the clock sits in your ${o.where} and you're all set.</p></li>`;
}
function initStrips() {
  if (!document.documentElement.classList.contains('live')) return;
  for (const ul of $$('.strip ul')) {
    for (const li of [...ul.children]) { const c = li.cloneNode(true); c.setAttribute('aria-hidden', 'true'); ul.append(c); }
  }
}
function initGet() {
  tablist($('.os'), (b) => pickOS(b.dataset.os));
  const ua = navigator.userAgent;
  pickOS(/Mac|iPhone|iPad/.test(ua) ? 'mac' : /Linux|X11/.test(ua) && !/Android/.test(ua) ? 'linux' : 'win');
  $('#copy').onclick = async () => {
    const b = $('#copy'), text = $('#cmd').textContent;
    let ok = true;
    try { await navigator.clipboard.writeText(text); } catch {
      const t = document.createElement('textarea');
      t.value = text; document.body.append(t); t.select(); ok = document.execCommand('copy'); t.remove(); b.focus({ preventScroll: true });
    }
    if (!ok) getSelection().selectAllChildren($('#cmd'));
    b.textContent = ok ? 'Copied' : 'Press Ctrl C';
    if (ok) Small.pop(b);
    setTimeout(() => { b.textContent = 'Copy'; }, 1800);
  };
  new IntersectionObserver((e) => $('#steps').style.setProperty('--play', e[0].isIntersecting ? 'running' : 'paused')).observe($('#steps'));
}

const First = {
  init() {
    const v = $('#hero-day'), again = $('#again'), dlg = $('#video'), film = $('video', dlg);
    if (live() && v.offsetWidth) {
      v.src = v.dataset.src;
      setTimeout(() => v.play().catch(() => {}), 1500);
    }
    v.onended = () => { again.hidden = false; };
    again.onclick = () => { again.hidden = true; v.currentTime = 0; v.play(); };
    const watch = $('#watch');
    watch.onclick = () => {
      dlg.showModal();
      if (!film.src) film.src = film.dataset.src;
      film.currentTime = 0;
      film.play().catch(() => {});
    };
    dlg.onclose = () => {
      film.pause();
      watch.focus({ preventScroll: true });
    };
    dlg.onclick = (e) => { if (e.target === dlg) dlg.close(); };
    $('button', dlg).onclick = () => dlg.close();
  },
};

// The dripping edge between two sections, one canvas pixel per square.
const Drips = {
  all: $$('.drip'), STEP: 6, H: 20, PAPER: [245, 245, 248],
  DITHER: [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + .5) / 16),
  init() {
    this.draw();
    addEventListener('resize', () => this.draw());
    setInterval(() => { if (live() && !document.hidden) this.draw(true); }, 160);
  },
  draw(seen) {
    const now = live() ? performance.now() / 1000 : 0, { H, PAPER } = this, reach = H / 1.45;
    const rnd = (n) => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
    const noise = (x) => { const i = Math.floor(x), f = x - i, u = f * f * (3 - 2 * f); return rnd(i) * (1 - u) + rnd(i + 1) * u; };
    this.all.forEach((c, n) => {
      const r = c.getBoundingClientRect(), W = Math.ceil(r.width / this.STEP);
      if (!W || (seen && (r.bottom < 0 || r.top > innerHeight))) return;
      const ink = c.dataset.from === 'ink', seed = n * 17 + 3, field = ink ? [29, 22, 51] : [58, 51, 163];
      const bands = ink ? [[58, 51, 163], [94, 92, 205], [134, 119, 251], [176, 152, 255], [218, 190, 255]] : [[94, 92, 205], [134, 119, 251], [176, 152, 255], [218, 190, 255], [238, 211, 255]];
      if (c.width !== W) c.width = W;
      if (c.height !== H) c.height = H;
      const g = c.getContext('2d'), img = g.createImageData(W, H);
      for (let x = 0; x < W; x++) {
        const edge = noise(x * .06 + seed + now * .05) * reach * .5 + noise(x * .31 + seed + 9 + now * .09) * reach * .18 + rnd(x * 7.3 + seed) * reach * .08;
        for (let y = 0; y < H; y++) {
          const t = (y - edge) / (reach * .62), b = t > 0 ? Math.floor(t * 6 + this.DITHER[(y & 3) * 4 + (x & 3)] - .5) : 0;
          img.data.set([...(b < 1 ? field : b > 5 ? PAPER : bands[b - 1]), 255], (y * W + x) * 4);
        }
      }
      g.putImageData(img, 0, 0);
    });
  },
};

const Small = {
  init() {
    $('#film-date').textContent = TODAY;
    let left = false;
    const DID = { reading: 'reading', testing: 'trying things out', making: 'drawing' };
    const tell = () => {
      const t = Track.total, most = Object.entries(Track.work).sort((a, b) => b[1] - a[1])[0];
      document.title = left || !t ? 'Kairos' : Track.paused ? 'Paused · Kairos' : document.hidden ? 'On a break · Kairos' : `${secs(t)} · Kairos`;
      $('#here').textContent = most ? `You've spent ${secs(t)} here, mostly ${DID[most[0]]}.` : '';
    };
    addEventListener('pagehide', () => { left = true; tell(); });
    addEventListener('pageshow', () => { left = false; tell(); });
    document.addEventListener('visibilitychange', tell);
    setInterval(tell, 500);
    this.hand();
    setInterval(() => this.hand(), 30000);
  },
  // The logo's ring, with its hand on the visitor's hour.
  hand() {
    const d = new Date(), a = (d.getHours() + d.getMinutes() / 60) / 6 * Math.PI, snap = (n) => (Math.round((n - 1) * 3) / 3).toFixed(3);
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 9 9' shape-rendering='crispEdges'><path d='M3 0h3v1H3zM1 1h7v1H1zM1 2h2v1H1zM6 2h2v1H6zM0 3h2v3H0zM7 3h2v3H7zM1 6h2v1H1zM6 6h2v1H6zM1 7h7v1H1zM3 8h3v1H3zM${snap(4.5 + Math.sin(a) * 1.6)} ${snap(4.5 - Math.cos(a) * 1.6)}h2v2h-2z'/></svg>`;
    $('#tray .mark').style.setProperty('--mark', `url("data:image/svg+xml,${encodeURIComponent(svg)}")`);
  },
  pop(el) {
    if (!live()) return;
    const box = el.getBoundingClientRect();
    for (let i = 0; i < 18; i++) {
      const s = document.createElement('i'), a = Math.PI * (1.08 + .84 * (i + Math.random()) / 18), far = 50 + Math.random() * 90, size = 6 + (i % 3) * 3;
      s.className = 'pop';
      Object.assign(s.style, { left: box.left + scrollX + box.width * (.15 + .7 * i / 17) + 'px', top: box.top + scrollY + 'px', width: size + 'px', height: size + 'px', background: PAL[i % 4] });
      document.body.append(s);
      const x = Math.cos(a) * far, y = Math.sin(a) * far;
      s.animate([{ transform: 'none' }, { transform: `translate(${x}px,${y}px)`, easing: 'ease-in', offset: .45 }, { transform: `translate(${x * 1.25}px,${y + 150}px)`, opacity: 0 }], { duration: 900 + Math.random() * 300, easing: 'cubic-bezier(.1,.8,.3,1)' }).onfinish = () => s.remove();
    }
  },
};

const Pointer = { x: -9999, y: -9999, sx: 0, sy: 0, heat: 0 };
function initInput() {
  const here = () => Track.read(6000);
  for (const e of ['scroll', 'pointermove', 'keydown', 'touchstart']) addEventListener(e, here, { passive: true });
  $('#win').addEventListener('click', () => Track.touch('testing'));
  addEventListener('pointermove', (e) => { Pointer.x = e.clientX; Pointer.y = e.clientY; Pointer.heat = 1; }, { passive: true });
  document.addEventListener('pointerleave', () => { Pointer.heat = 0; });
  document.addEventListener('click', (e) => { const a = e.target.closest('a[href^="#"]'); if (a) { e.preventDefault(); goTo(a.getAttribute('href')); } });
  $('#app').addEventListener('focusin', () => { if (live() && Scene.len && (scrollY - Scene.top - Scene.hold) / Scene.len < .88) goTo('#app'); });
}
function goTo(id) {
  const el = $(id);
  Scene.measure();
  let y = el.getBoundingClientRect().top + scrollY - 48;
  if (live() && id === '#app') y = Scene.top + Scene.len * .94 + Scene.hold;
  if (id === '#day') y = Scene.top + (live() ? Scene.len * .05 : 0);
  if (id === '#top') y = 0;
  if (id === '#frames') y = Scene.tun + (live() ? Scene.H * .15 : 0);
  scrollTo({ top: y, behavior: live() && Math.abs(y - scrollY) < innerHeight * 2.5 ? 'smooth' : 'instant' });
  if (id === '#get' || id === '#private') { el.tabIndex = -1; el.style.outline = 'none'; el.focus({ preventScroll: true }); }
  history.replaceState(null, '', id);
}

function loop(ms) {
  const dt = Math.min(.034, (ms - (loop.last || ms)) / 1000), t = ms / 1000;
  loop.last = ms;
  if (Scene.intro < 1 && Scene.begun) Scene.intro = clamp((ms - Scene.begun) / 1900);
  if (live()) {
    Pointer.sx += (((Pointer.x < -999 ? innerWidth / 2 : Pointer.x) / innerWidth - .5) * 2 - Pointer.sx) * .06;
    Pointer.sy += (((Pointer.y < -999 ? innerHeight / 2 : Pointer.y) / innerHeight - .5) * 2 - Pointer.sy) * .06;
    const P = Cells.ptr;
    for (let i = P.length - 1; i > 0; i--) for (let k = 0; k < 2; k++) P[i][k] += (P[i - 1][k] - P[i][k]) * .34;
    P[0][0] = Pointer.x; P[0][1] = Pointer.y;
    P.forEach((p, i) => { p[2] += ((Pointer.heat ? .62 - i * .09 : 0) - p[2]) * .12; });
    for (const f of [heroField, footField]) f?.rip.forEach((r) => { r[2] += dt; });
    Scene.frame(t);
    Tunnel.frame();
  }
  requestAnimationFrame(loop);
}
document.fonts.load('700 100px "Funnel Display"').then(() => document.fonts.ready).then(() => {
  if (live() && !Cells.init($('#cells'))) root.classList.replace('live', 'still');
  if (live()) root.classList.add('cells-on');
  App.init(); Pad.init(); new Viewer($('#viewer')); Tunnel.init(); initPrivate(); Panel.init(); First.init(); Drips.init(); Small.init(); initStrips(); initGet(); initInput();
  const all = () => { if (live()) Cells.size(); build(); Scene.measure(); Tunnel.p = Tunnel.box = null; Scene.q = null; };
  let w = innerWidth, h = innerHeight, wait;
  Clock.init(); all();
  addEventListener('resize', () => { if (innerWidth === w && Math.abs(innerHeight - h) < 130 && matchMedia('(pointer: coarse)').matches) return; w = innerWidth; h = innerHeight; clearTimeout(wait); wait = setTimeout(() => { if (!live()) root.classList.remove('cells-on'); all(); }, 120); });
  new ResizeObserver(() => Scene.measure()).observe(document.body);
  setInterval(() => Track.tick(), 100);
  if (['#top', '#day', '#app', '#frames', '#private', '#get'].includes(location.hash)) goTo(location.hash);
  Scene.begun = performance.now() + 350;
  requestAnimationFrame(loop);
});
