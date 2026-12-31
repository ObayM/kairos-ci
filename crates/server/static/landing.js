const root = document.documentElement;
const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const span = (x, a, b) => clamp((x - a) / (b - a));
const ease = (x) => x * x * (3 - 2 * x);
const live = () => root.classList.contains('live');
const DUSK = rgb('#3a33a3'), GOES = rgb('#a297f5'), WHITE = [1, 1, 1];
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
    $('#open-panel').onclick = (e) => { e.stopPropagation(); this.open(); };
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
  const day = DAYS.agent, bar = 48, caption = $('#cap-c');
  const size2 = tall
    ? Math.min(W - 24, H * .56, Math.max(180, H - caption.offsetTop - caption.offsetHeight - 44))
    : Math.min(H - bar - 60, W * .52);
  Scene.clock = tall ? { x: W / 2, y: H - size2 / 2 - 24, d: size2 } : { x: W - size2 / 2 - Math.max(24, W * .045), y: bar + (H - bar) / 2, d: size2 };
  const ck = Scene.clock;
  const el = $('#clock');
  Object.assign(el.style, { left: ck.x - ck.d / 2 + 'px', top: ck.y - ck.d / 2 + 'px', width: ck.d + 'px', height: ck.d + 'px' });
  Scene.px = null;
  if (!gl) { bars(day, W, H, small, 1); return; }

  const A = Object.fromEntries(['aH', 'aS', 'aC', 'aB', 'aD'].map((k) => [k, new Float32Array(n * 2)]));
  A.aR = new Float32Array(n * 4); A.aP = new Float32Array(n); A.aK = new Float32Array(n); A.aQ = new Float32Array(n * 4); A.aO = new Float32Array(n * 2);
  const fc = ck.d / 25, lit = RING.map((c) => ({ ...c, k: mostly(day.spans, c.t - 10.2, c.t + 10.2) })).filter((c) => c.k).sort((a, b) => a.t - b.t);
  const side = Math.max(1, Math.floor(Math.sqrt(n / lit.length))), inner = fc * .9 / side;
  const cols = bars(day, W, H, small, n), fill = {};
  // The clock in the app's window, wherever the window will come to rest.
  const wrap = $('#app'), dc = $('.wdial canvas'), keepT = wrap.style.transform;
  let dr = { left: W * .2, top: H * .3, width: 280 };
  if (dc) { wrap.style.transform = 'none'; const p = $('#pin').getBoundingClientRect(), b = dc.getBoundingClientRect(); dr = { left: b.left - p.left, top: b.top - p.top, width: b.width }; wrap.style.transform = keepT; }
  const dcell = dr.width / 25, ring = RING.map((p) => ({ ...p, k: mostly(day.spans, p.t - 10.2, p.t + 10.2) })).filter((p) => p.k).sort((a, b) => a.t - b.t);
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
    const li = Math.min(lit.length - 1, j / n * lit.length | 0), L = lit[li], q = side, a = Math.max(0, j - Math.ceil(li * n / lit.length)) % (q * q);
    A.aC.set([ck.x + (L.x - 12) * fc, ck.y + (L.y - 12) * fc], j * 2);
    A.aO.set([((a % q) + .5 - q / 2) * inner, ((a / q | 0) + .5 - q / 2) * inner], j * 2);
    A.aQ.set([KINDS[L.k].i, L.t / 1440, L.r1 ??= r(), L.r2 ??= r()], j * 4);
    const b = cols[kind], f = fill[kind] = (fill[kind] ?? -1) + 1;
    A.aB.set([b.x + (f % b.per + .5) * b.s, b.y - ((f / b.per | 0) + .5) * b.s], j * 2);
    const R = ring[Math.min(ring.length - 1, j / n * ring.length | 0)];
    A.aD.set([dr.left + (R.x + .1 + r() * .8) * dcell, dr.top + (R.y + .1 + r() * .8) * dcell], j * 2);
    A.aR.set([heroGeo.rnd[i], r(), t / 1440, KINDS[kind].i], j * 4);
    A.aK[j] = KINDS[R.k].i;
    A.aP[j] = c.goes ? 8 : -1;
  }
  if (heroField) heroField.free();
  heroField = Cells.field(A);
  const gap = (cell * dpr < 4 ? 0 : Math.max(1, Math.round(cell * dpr * .14))) / dpr;
  Scene.sizes = [cell - gap, small ? 7 : 9, inner + .6, cols.s - Math.max(.5, cols.s * .16), Math.max(1.4, dcell * .24)];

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
  $('#b-line').textContent = `${mins(day.total)} of focus time on a Saturday, split by what you were doing. Agents ran for ${mins(day.agents)} alongside it.`;
  return res;
}

const Scene = {
  intro: 0, px: null,
  measure() { this.top = $('#day').offsetTop; this.H = $('#pin').clientHeight; this.len = $('#day').offsetHeight - this.H; this.loose = this.top > this.H * 1.05 ? this.top - this.H * .5 : this.H * .1; this.ftop = fstage.getBoundingClientRect().top + scrollY; this.tun = $('#tunnel').offsetTop + $('#frames').offsetTop; this.tunLen = $('#tunnel').offsetHeight - this.H; },
  frame(t) {
    const y = scrollY, H = this.H, q = clamp((y - this.top) / this.len, -.3, 1.05);
    const p = [span(y, this.loose, this.top - H * .02), span(q, .13, .42), span(q, .49, .66), span(q, .73, .87)];
    const hand = span(p[1], .08, .92) * 1440, on = q !== this.q || this.ready === undefined;
    this.q = q;
    if (on) {
      const s = this.cap ??= { s: $('#cap-s'), c: $('#cap-c'), b: $('#cap-b'), k: $('#clock'), a: $('#app'), sky: $('#sky'), li: null };
      const fade = (el, a, b, c, d) => { const i = ease(span(q, a, b)), o = ease(span(q, c, d)); el.style.opacity = i * (1 - o); el.style.transform = `translateY(${(1 - i) * 50 - o * 50}px)`; el.style.visibility = i * (1 - o) > .01 ? 'visible' : 'hidden'; };
      fade(s.s, -.11, -.02, .09, .13);
      fade(s.c, .15, .2, .44, .49);
      fade(s.b, .58, .65, .73, .77);
      const inn = ease(span(q, .1, .165)), gone = ease(span(q, .48, .58));
      s.k.style.opacity = inn > .01 && gone < .99 ? 1 : 0;
      s.k.style.transform = `scale(${Math.round(inn * (1 - gone) * 25) / 25}) rotate(${(1 - inn) * -40}deg)`;
      $$('#bars li').forEach((li, i) => { const o = ease(span(q, .6 + i * .01, .66 + i * .01)) * (1 - span(q, .73, .76)); li.style.opacity = o; li.style.transform = `translateY(${(1 - o) * 16}px)`; });
      s.sky.style.transform = `translateY(${(1 - ease(span(q, .72, .83))) * 101}%)`;
      const up = ease(span(q, .74, .86));
      s.a.style.transform = `translateY(${(1 - up) * 112}%)`;
      const dc = $('.wdial canvas');
      if (dc) { const ready = p[3] >= .985; if (this.ready !== ready || this.dc !== dc) { this.ready = ready; this.dc = dc; if (App.who === 'agent') dial(dc, DAYS.agent.spans, DAYS.agent.now, null, !ready); } }
      this.hand(hand, p[1]);
    }
    if (!Cells.gl || !live()) return;
    const gone = y > this.top + this.len || p[3] >= .999, fh = fstage.offsetHeight, inFoot = y + H > this.ftop + fh * .3;
    if (gone && !inFoot) { if (!this.blank) { Cells.clear(); this.blank = true; } return; }
    this.blank = false;
    Cells.clear();
    if (inFoot) {
      const at = span(y + H, this.ftop + fh * .3, this.ftop + fh * .97);
      const x = fstage.getBoundingClientRect();
      Cells.draw(footField, { x: x.left, y: x.top, base: WHITE, p: [1 - at, 0, 0, 0], t, cell: footGeo.cell, span: x.width, sizes: [footGeo.cell - 1 / Cells.dpr, 13 * Math.min(1, at * 5), 1, 1, 1] });
      return;
    }
    const b = stage.getBoundingClientRect();
    p[0] = Math.max(p[0], 1 - this.intro);
    Cells.draw(heroField, { x: b.left, y: b.top, base: DUSK, p, t, cell: heroGeo.cell, span: heroGeo.span, sizes: this.sizes, clock: [this.clock.x, this.clock.y, this.clock.d / 2] });
  },
  hand(m, p) {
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
    $('#c-proj').textContent = done ? 'a sample Saturday' : at ? at.project : '';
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

const Pointer = { x: -9999, y: -9999, sx: 0, sy: 0, heat: 0 };
function initInput() {
  const here = () => Track.read(6000);
  for (const e of ['scroll', 'pointermove', 'keydown', 'touchstart']) addEventListener(e, here, { passive: true });
  $('#win').addEventListener('click', () => Track.touch('testing'));
  addEventListener('pointermove', (e) => { Pointer.x = e.clientX; Pointer.y = e.clientY; Pointer.heat = 1; }, { passive: true });
  document.addEventListener('pointerleave', () => { Pointer.heat = 0; });
  document.addEventListener('click', (e) => { const a = e.target.closest('a[href^="#"]'); if (a) { e.preventDefault(); goTo(a.getAttribute('href')); } });
  $('#app').addEventListener('focusin', () => { if (live() && Scene.len && (scrollY - Scene.top) / Scene.len < .88) goTo('#app'); });
}
function goTo(id) {
  const el = $(id);
  Scene.measure();
  let y = el.getBoundingClientRect().top + scrollY - 48;
  if (live() && id === '#app') y = Scene.top + Scene.len * .94;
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
  App.init(); Pad.init(); new Viewer($('#viewer')); Tunnel.init(); initPrivate(); Panel.init(); First.init(); initStrips(); initGet(); initInput();
  const all = () => { if (live()) Cells.size(); build(); Scene.measure(); Tunnel.p = Tunnel.box = null; Scene.q = null; };
  let w = innerWidth, h = innerHeight, wait;
  all();
  addEventListener('resize', () => { if (innerWidth === w && Math.abs(innerHeight - h) < 130 && matchMedia('(pointer: coarse)').matches) return; w = innerWidth; h = innerHeight; clearTimeout(wait); wait = setTimeout(() => { if (!live()) root.classList.remove('cells-on'); all(); }, 120); });
  new ResizeObserver(() => Scene.measure()).observe(document.body);
  setInterval(() => Track.tick(), 100);
  if (['#top', '#day', '#app', '#frames', '#private', '#get'].includes(location.hash)) goTo(location.hash);
  Scene.begun = performance.now() + 350;
  requestAnimationFrame(loop);
});
