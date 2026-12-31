const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const KINDS = {
  typing: { i: 0, name: 'Typing', say: 'writing a prompt' },
  reading: { i: 1, name: 'Reading', say: 'reading a reply' },
  editing: { i: 2, name: 'Editing', say: 'editing code' },
  testing: { i: 3, name: 'Testing', say: 'trying it out' },
  terminal: { i: 5, name: 'Terminal', say: 'in the terminal' },
  making: { i: 6, name: 'Making', say: 'drawing in Krita' },
};
const SHORT = { t: 'typing', r: 'reading', e: 'editing', p: 'testing', c: 'terminal', m: 'making' };
const mins = (m) => (m >= 60 ? `${m / 60 | 0}h ${String(m % 60).padStart(2, '0')}m` : `${m}m`);
const secs = (s) => (s >= 60 ? `${s / 60 | 0}m ${String(s % 60).padStart(2, '0')}s` : `${s}s`);
const clockOf = (m) => `${String(m / 60 | 0).padStart(2, '0')}:${String(Math.floor(m) % 60).padStart(2, '0')}`;
const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);

// A session is written as minutes per kind of work, `-` is a gap. Every total on the page is added up from these.
const DAYS = {
  agent: {
    tools: { ai: ['Claude Code', 'Codex', 'OpenCode'], ed: ['VS Code'] },
    split: { typing: .2, reading: .31, editing: .22, testing: .27 },
    sessions: [
      { at: 610, project: 'discord-bot', tools: 'Codex, VS Code', facts: '8 files changed, 2 commits', plan: 't4 r7 p5 -4 r6 e5 t3 r8 -5 p6 e4 t2 r5 p4 e3 t3 r9 e7 p6', agents: [[4, 9], [30, 12], [44, 7], [68, 9]] },
      { at: 795, project: 'platformer', tools: 'OpenCode, VS Code', facts: '9 files changed, 3 commits', plan: 't6 r5 e7 p6 t3 -6 r9 e6 p8 t4 r8 e9 p5 -3 r6 t3 e8 p9 e4 p6', agents: [[6, 14], [30, 11], [55, 16], [88, 12]] },
      { at: 962, project: 'platformer', tools: 'Krita', facts: '18 pictures', plan: 'm9', agents: [] },
      { at: 1085, project: 'discord-bot', tools: 'Claude Code', facts: '5 files changed, 1 commit', plan: 't5 r9 p4 t3 r7 -5 e6 r6 p7 t4 r5 p5 e8 -6 t3 r8 e5 p7 t2 r6 e9 p6', agents: [[5, 13], [33, 15], [80, 14]] },
    ],
    week: [['Sun', { 'discord-bot': 48 }], ['Mon', { platformer: 96 }], ['Tue', { platformer: 62, 'discord-bot': 71 }], ['Wed', {}], ['Thu', { platformer: 134 }], ['Fri', { 'discord-bot': 55, website: 83 }]],
    uses: { platformer: 'OpenCode, VS Code, Krita', 'discord-bot': 'Codex, Claude Code, VS Code', website: 'VS Code' },
  },
  hand: {
    tools: { ai: [], ed: ['VS Code', 'IntelliJ IDEA'] },
    split: { editing: .62, terminal: .13, testing: .25 },
    sessions: [
      { at: 585, project: 'chess-engine', tools: 'VS Code', facts: '4 files changed, 1 commit', plan: 'e14 c3 e11 p4 e9 -5 e12 c4 p6 e7', agents: [] },
      { at: 780, project: 'chess-engine', tools: 'VS Code', facts: '6 files changed, 3 commits', plan: 'e18 p5 c3 e12 p7 -4 e15 c5 e10 p9 e6 c2', agents: [] },
      { at: 962, project: 'platformer', tools: 'Krita', facts: '18 pictures', plan: 'm9', agents: [] },
      { at: 1130, project: 'platformer', tools: 'IntelliJ IDEA', facts: '3 files changed, 1 commit', plan: 'e16 p8 e13 c3 p10 e8 p7 -5 e19 p6 e12 c2', agents: [] },
    ],
    week: [['Sun', { platformer: 72 }], ['Mon', { 'chess-engine': 105 }], ['Tue', {}], ['Wed', { 'chess-engine': 88 }], ['Thu', { 'chess-engine': 41, platformer: 64 }], ['Fri', { platformer: 118 }]],
    uses: { platformer: 'IntelliJ IDEA, Krita', 'chess-engine': 'VS Code' },
  },
};
for (const d of Object.values(DAYS)) {
  d.spans = []; d.work = {}; d.ran = []; d.projects = {};
  for (const s of d.sessions) {
    let t = s.at;
    s.work = {};
    for (const bit of s.plan.split(' ')) {
      const kind = SHORT[bit[0]], n = +bit.slice(1);
      if (kind) {
        d.spans.push({ a: t, b: t + n, kind, project: s.project });
        for (const o of [d.work, s.work, d.projects[s.project] ??= {}]) o[kind] = (o[kind] || 0) + n;
      }
      t += n;
    }
    s.end = t;
    for (const [a, n] of s.agents) d.ran.push({ a: s.at + a, b: s.at + a + n });
  }
  d.total = sum(d.work);
  d.agents = d.ran.reduce((n, r) => n + r.b - r.a, 0);
  d.now = d.sessions.at(-1).end;
  d.days = d.week.map(([name, projects]) => ({ name, projects: Object.fromEntries(Object.entries(projects).map(([p, m]) => {
    const w = {}, ks = Object.keys(d.split);
    ks.forEach((k, i) => { w[k] = i === ks.length - 1 ? m - sum(w) : Math.round(m * d.split[k]); });
    return [p, w];
  })) }));
  d.days.push({ name: 'Sat', projects: d.projects });
}
const ago = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d; }, say = (d, o) => d.toLocaleDateString('en-US', o);
const LONG = { month: 'long', day: 'numeric' }, TODAY = say(ago(0), { weekday: 'long', ...LONG }), WEEKDAY = say(ago(0), { weekday: 'long' });
const WEEK = `${say(ago(6), LONG)} to ${ago(6).getMonth() === ago(0).getMonth() ? ago(0).getDate() : say(ago(0), LONG)}`;
const color = (k) => PAL[KINDS[k].i];
function mostly(spans, a, b) {
  const w = {};
  for (const s of spans) { const n = Math.min(s.b, b) - Math.max(s.a, a); if (n > 0) w[s.kind] = (w[s.kind] || 0) + n; }
  const best = Object.entries(w).sort((x, y) => y[1] - x[1])[0];
  return best && best[1] > .5 ? best[0] : null;
}

// The app's own clock: 25 by 25 cells, a ring of 24 hours.
const RING = [];
for (let y = 0; y < 25; y++) for (let x = 0; x < 25; x++) {
  const dx = x - 12, dy = y - 12, r = Math.hypot(dx, dy);
  if (r >= 8.3 && r <= 11.5) RING.push({ x, y, t: ((Math.atan2(dx, -dy) / Math.PI / 2 + 1) % 1) * 1440 });
}
function dial(canvas, spans, now, lit, bare) {
  const c = 12, g = canvas.getContext('2d');
  canvas.width = canvas.height = 25 * c;
  g.fillStyle = '#1d1633';
  for (let y = 0; y < 25; y++) for (let x = 0; x < 25; x++) if (Math.hypot(x - 12, y - 12) <= 12.45) g.fillRect(x * c, y * c, c, c);
  for (const p of RING) {
    const k = !bare && mostly(spans, p.t - 10.2, p.t + 10.2);
    if (k) {
      g.globalAlpha = lit && (p.t < lit[0] - 7 || p.t > lit[1] + 7) ? .2 : 1;
      g.fillStyle = color(k);
      g.fillRect(p.x * c + 1, p.y * c + 1, c - 2, c - 2);
      g.globalAlpha = 1;
    } else {
      g.fillStyle = p.t > now ? '#2e2758' : '#4a4180';
      g.fillRect(p.x * c + 5, p.y * c + 5, 3, 3);
    }
  }
  if (now != null && !bare) {
    const a = now / 720 * Math.PI;
    g.fillStyle = '#fff';
    g.fillRect(Math.round(12 + Math.sin(a) * 12) * c + 1, Math.round(12 - Math.cos(a) * 12) * c + 1, c - 2, c - 2);
  }
}
function strip(canvas, s, ran, step) {
  const n = Math.ceil((s.end - s.at) / step), dpr = 2;
  canvas.width = (n * 10 - 2) * dpr; canvas.height = 18 * dpr;
  canvas.style.width = n * 10 - 2 + 'px';
  const g = canvas.getContext('2d');
  g.scale(dpr, dpr);
  for (let i = 0; i < n; i++) {
    const a = s.at + i * step, k = mostly(s.spans, a, a + step);
    g.fillStyle = k ? color(k) : '#c6c3d6';
    k ? g.fillRect(i * 10, 0, 8, 12) : g.fillRect(i * 10 + 2.5, 4.5, 3, 3);
    if (ran.some((r) => Math.min(r.b, a + step) - Math.max(r.a, a) >= step / 2)) { g.fillStyle = PAL[7]; g.fillRect(i * 10, 15, 8, 3); }
  }
}
const stack = (work, total = sum(work)) => `<div class="stack" aria-hidden="true">${Object.entries(work).filter((e) => e[1]).map(([k, v]) => `<i style="flex:${v / total};background:${color(k)}"></i>`).join('')}</div>`;
const byKind = (work) => Object.keys(KINDS).filter((k) => work[k]).map((k) => [k, work[k]]);
const kindRows = (work, ran, f = mins) => `<ul class="kinds">${byKind(work).map(([k, v]) => `<li><i style="background:${color(k)}"></i>${KINDS[k].name}<b>${f(v)}</b></li>`).join('')}${ran ? `<li class="ran"><i class="ag" style="background:${PAL[7]}"></i>Your agents ran<b>${f(ran)}</b></li>` : ''}</ul>`;

// Pictures of the drawing app. One is kept per step, the way Frames keeps one every 30 seconds.
const Film = {
  list: [], subs: [], mine: false,
  sub(f) { this.subs.push(f); },
  changed(why) { this.subs.forEach((f) => f(why)); },
  add(px, time) { this.list.push({ px, time }); if (this.list.length > 60) this.list.shift(); this.changed('add'); },
  remove(i) { this.list.splice(i, 1); this.changed('remove'); },
  sample() {
    const order = [...DUCK].map((c, i) => [c, i]).filter(([c]) => c !== '.').sort((a, b) => (a[0] === 'k' ? 0 : a[0] === 'w' ? 1 : 2) - (b[0] === 'k' ? 0 : b[0] === 'w' ? 1 : 2) || a[1] - b[1]);
    this.list = Array.from({ length: 18 }, (_, n) => {
      const px = Array(144).fill('.');
      order.slice(0, Math.round((n + 1) / 18 * order.length)).forEach(([c, i]) => { px[i] = c; });
      return { px: px.join(''), time: `16:${String(2 + (n >> 1)).padStart(2, '0')}:${n & 1 ? '30' : '00'}` };
    });
    this.mine = false;
  },
};
Film.sample();
function picture(canvas, px, w = 320) {
  const h = w / 1.6, g = canvas.getContext('2d'), u = w / 320;
  canvas.width = w; canvas.height = h;
  const r = (c, x, y, a, b) => { g.fillStyle = c; g.fillRect(Math.round(x * u), Math.round(y * u), Math.ceil(a * u), Math.ceil(b * u)); };
  r('#3b3a44', 0, 0, 320, 200); r('#2b2a33', 0, 0, 320, 10); r('#2b2a33', 0, 10, 15, 190); r('#2b2a33', 254, 10, 66, 190);
  for (let i = 0; i < 8; i++) r(i === 2 ? '#a297f5' : '#5b5a68', 4, 16 + i * 12, 7, 7);
  ['k', 'w', 'd', 'l', 'y', 'm', 'p', 's'].forEach((c, i) => r(INK[c], 260 + (i % 4) * 14, 17 + (i >> 2) * 14, 12, 12));
  for (let i = 0; i < 4; i++) r('#44434f', 260, 128 + i * 16, 54, 13);
  r('#ecebf3', 46, 17, 176, 176);
  const s = 14 * u;
  pixels(g, px, Math.round(50 * u), Math.round(21 * u), s);
}

const ARROW = (back) => `<svg viewBox="0 0 7 7" aria-hidden="true"><path d="${back ? 'M4 1h1v1H4zM3 2h1v1H3zM2 3h1v1H2zM3 4h1v1H3zM4 5h1v1H4z' : 'M2 1h1v1H2zM3 2h1v1H3zM4 3h1v1H4zM3 4h1v1H3zM2 5h1v1H2z'}"/></svg>`;
class Viewer {
  constructor(el, close) {
    this.el = el; this.at = Film.list.length - 1;
    el.innerHTML = `<div class="v-h"><span class="v-t"></span><small class="v-a"></small>${close ? '<button type="button" class="chip v-x">Close</button>' : ''}</div>
      <div class="v-p"><canvas role="img"></canvas></div>
      <div class="v-f"><button type="button" class="step v-b" aria-label="Previous picture">${ARROW(true)}</button><button type="button" class="chip v-play">Watch the day</button><button type="button" class="step v-n" aria-label="Next picture">${ARROW()}</button><input type="range" min="0" aria-label="Where in the day"><output></output><button type="button" class="chip del">Delete picture</button></div>`;
    $('.v-b', el).onclick = () => this.go(this.at - 1, true);
    $('.v-n', el).onclick = () => this.go(this.at + 1, true);
    $('input', el).oninput = (e) => this.go(+e.target.value, true);
    $('.v-play', el).onclick = () => (this.timer ? this.stop() : this.play());
    $('.del', el).onclick = () => { this.stop(); Film.remove(this.at); };
    if (close) $('.v-x', el).onclick = () => { this.stop(); close(); };
    Film.sub((why) => { if (!el.isConnected) return this.stop(); if (why === 'add' && !this.timer) this.at = Film.list.length - 1; this.go(this.at); });
    this.go(this.at);
  }
  play() {
    if (this.at >= Film.list.length - 1) this.go(0);
    this.timer = setInterval(() => (this.at >= Film.list.length - 1 ? this.stop() : this.go(this.at + 1)), 140);
    this.label();
  }
  stop() { clearInterval(this.timer); this.timer = null; this.label(); }
  label() { $('.v-play', this.el).textContent = this.timer ? 'Pause' : 'Watch the day'; }
  go(i, by) {
    if (by && this.timer) this.stop();
    const n = Film.list.length, el = this.el;
    this.at = Math.max(0, Math.min(i, n - 1));
    const f = Film.list[this.at];
    $('.v-t', el).textContent = f ? f.time : 'No pictures';
    $('.v-a', el).textContent = !f ? 'Draw something and they show up here' : Film.mine ? 'Your drawing, kept in this tab only' : 'A sample from Krita';
    $('output', el).textContent = n ? `${this.at + 1} of ${n}` : '0 of 0';
    const c = $('canvas', el);
    picture(c, f ? f.px : '.'.repeat(144), 960);
    c.setAttribute('aria-label', f ? `The drawing at ${f.time}` : 'An empty drawing');
    const r = $('input', el);
    r.max = Math.max(0, n - 1); r.value = this.at;
    $('.v-b', el).disabled = !n || this.at === 0;
    $('.v-n', el).disabled = !n || this.at === n - 1;
    $('.v-play', el).disabled = n < 2;
    $('.del', el).disabled = !n;
  }
}

const ICONS = {
  today: '..#####.. .#.....#. #...#...# #...#...# #...###.# #.......# #.......# .#.....#. ..#####..',
  week: '......... ......##. ......##. ...##.##. ...##.##. ...##.##. ##.##.##. ##.##.##. ##.##.##.',
  frames: '......... ######### #.......# #.##....# #.##.#..# #...###.# #.#####.# #.......# #########',
  device: '......... ######### #.......# #.......# #.......# #.......# ######### ...###... ..#####..',
  settings: '......... ..#...... ######### ..#...... ......#.. ######### ......#.. ...#..... #########',
};
const icon = (k) => `<svg viewBox="0 0 9 9" aria-hidden="true" shape-rendering="crispEdges"><path d="${ICONS[k].split(' ').map((r, y) => [...r].map((c, x) => (c === '#' ? `M${x} ${y}h1v1h-1z` : '')).join('')).join('')}"/></svg>`;

const App = {
  who: 'agent', tab: 'today', folders: ['~/school/diary'], login: true,
  init() {
    this.el = $('#win');
    this.el.innerHTML = '<div class="win-bar" aria-hidden="true"><i></i><i></i><i></i>Kairos</div><div class="rail"><i class="mark"></i><div class="tabs" role="tablist" aria-label="Kairos window"></div></div><div class="win-main body" role="tabpanel" id="win-body" tabindex="-1"></div>';
    const tabs = { today: 'Today', week: 'Week', frames: 'Frames', device: 'Device', settings: 'Settings' };
    $('.tabs', this.el).innerHTML = Object.entries(tabs).map(([k, v]) => `<button type="button" role="tab" id="tab-${k}" data-tab="${k}" aria-controls="win-body">${icon(k)}${v}</button>`).join('');
    tablist($('.tabs', this.el), (b) => this.show(b.dataset.tab));
    $$('.seg button').forEach((b) => { b.onclick = () => { this.who = b.dataset.who; $$('.seg button').forEach((o) => o.setAttribute('aria-pressed', o === b)); this.show(this.tab); }; });
    Film.sub(() => { if (this.tab === 'frames' && !this.viewing) this.show('frames'); });
    this.show('today');
  },
  show(tab) {
    this.tab = tab; this.viewing = false;
    $$('.tabs button', this.el).forEach((b) => { const on = b.dataset.tab === tab; b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1; });
    $('.body', this.el).setAttribute('aria-labelledby', 'tab-' + tab);
    this.body = $('.body', this.el);
    this[tab](DAYS[this.who]);
  },
  today(d) {
    const clock = `<div class="sum"><div class="wdial"><canvas role="img" aria-label="The day as a pixel clock, midnight at the top. Colored cells are focus time, by kind of work."></canvas><div><b>${mins(d.total)}</b>focus time today</div></div>${kindRows(d.work, d.agents)}</div>`;
    const long = Math.max(...d.sessions.map((s) => s.end - s.at)), step = Math.max(3, Math.ceil(long / 36));
    this.body.innerHTML = `<h3>${TODAY}</h3>` + clock + d.sessions.map((s, i) => `${i ? `<p class="gap">Break, ${mins(s.at - d.sessions[i - 1].end)}</p>` : ''}<div class="sess" tabindex="0"><time>${clockOf(s.at)}<span>${clockOf(s.end)}</span></time><div><strong>${s.project}</strong><small>${s.tools}</small><canvas aria-hidden="true"></canvas><small>${s.facts}</small></div><b>${mins(sum(s.work))}</b></div>`).join('');
    const c = $('.wdial canvas', this.body);
    dial(c, d.spans, d.now);
    $$('.sess', this.body).forEach((el, i) => {
      const s = d.sessions[i];
      s.spans = d.spans.filter((x) => x.a >= s.at && x.b <= s.end);
      strip($('canvas', el), s, d.ran, step);
      const on = () => dial(c, d.spans, d.now, [s.at, s.end]), off = () => dial(c, d.spans, d.now);
      el.onpointerenter = on; el.onpointerleave = off; el.onfocus = on; el.onblur = off;
    });
  },
  week(d) {
    const all = {}, projects = {};
    d.days.forEach((day, i) => Object.entries(day.projects).forEach(([p, w]) => {
      const o = projects[p] ??= { work: {}, days: Array(7).fill(0) };
      Object.entries(w).forEach(([k, v]) => { all[k] = (all[k] || 0) + v; o.work[k] = (o.work[k] || 0) + v; o.days[i] += v; });
    }));
    const cell = 20;
    const chart = `<div class="sum of-week"><div class="wk" aria-hidden="true">${d.days.map((day, i) => {
      let n = 0, at = 0, out = [];
      for (const k of Object.keys(KINDS)) { n += Object.values(day.projects).reduce((a, w) => a + (w[k] || 0), 0); while (at < Math.round(n / cell)) { out.unshift(`<i style="background:${color(k)}"></i>`); at++; } }
      return `<div class="${i === 6 ? 'now' : ''}">${out.join('') || '<i class="none"></i>'}<span>${say(ago(6 - i), { weekday: 'short' })}</span></div>`;
    }).join('')}</div><div><p class="big">${mins(sum(all))}</p><p class="soft">focus time this week</p>${kindRows(all)}</div></div>`;
    const top = Math.max(...Object.values(projects).flatMap((p) => p.days));
    this.body.innerHTML = `<h3>${WEEK}</h3>` + chart + Object.entries(projects).sort((a, b) => sum(b[1].work) - sum(a[1].work)).map(([p, o]) => `<div class="proj"><div><strong>${p}</strong><small>${d.uses[p]}</small></div><div class="days" aria-hidden="true">${o.days.map((n) => `<i style="height:${n / top * 100}%"></i>`).join('')}</div><b>${mins(sum(o.work))}</b>${stack(Object.fromEntries(byKind(o.work)))}</div>`).join('');
  },
  frames() {
    const n = Film.list.length;
    if (!n) { this.body.innerHTML = `<h3>${TODAY}</h3><p>No pictures left. Draw something further down and they show up here.</p>`; return; }
    this.body.innerHTML = `<h3>${TODAY}</h3><div class="sum of-frames"><div><p class="big">${n}</p><p class="soft">${n === 1 ? 'picture' : 'pictures'} today</p></div><p class="soft">A picture of the app you make things in, every 30 seconds. They stay here unless you share the project.</p><button type="button" class="chip solid">Watch the day</button></div><div class="tiles"><p><b>${Film.mine ? 'duck.png' : 'Krita'}</b>${Film.list[0].time.slice(0, 5)} to ${Film.list[n - 1].time.slice(0, 5)}, ${n} ${n === 1 ? 'picture' : 'pictures'}</p><div></div></div>`;
    const b = $('.of-frames button', this.body);
    b.disabled = n < 2;
    b.onclick = () => this.view(0, true);
    const box = $('.tiles > div', this.body);
    Film.list.forEach((f, i) => {
      const t = document.createElement('button'), c = document.createElement('canvas');
      t.type = 'button';
      t.setAttribute('aria-label', `Open the picture from ${f.time}`);
      picture(c, f.px, 320);
      t.append(c, f.time);
      t.onclick = () => this.view(i);
      box.append(t);
    });
  },
  view(i, play) {
    this.viewing = true;
    this.body.innerHTML = '<div class="viewer"></div>';
    const v = new Viewer($('.viewer', this.body), () => { this.show('frames'); $('#tab-frames').focus({ preventScroll: true }); });
    v.go(i);
    if (play) v.play();
  },
  device(d) {
    const list = (t, l) => (l.length ? `<h4>${t}</h4>${l.map((x) => `<div class="row"><i></i><div><b>${x}</b></div></div>`).join('')}` : '');
    this.body.innerHTML = `<h3>This device</h3>${list('AI tools', d.tools.ai)}${list('Editors', d.tools.ed)}<p style="margin-top:16px;color:var(--soft)">Install another tool later and Kairos picks it up on its own.</p>`;
  },
  settings() {
    this.body.innerHTML = `<h3>Settings</h3><div class="row"><div><b>ada</b><small>Your profile, projects and Hackatime are on the site.</small></div></div><h4>Folders Kairos skips</h4>${this.folders.map((f, i) => `<div class="row"><div><b>${f}</b></div><button type="button" class="chip" data-rm="${i}" aria-label="Remove ${f}">Remove</button></div>`).join('')}<p style="margin-top:8px"><button type="button" class="chip" data-add style="background:#fff">Add a folder</button></p><h4>This device</h4><div class="row"><div><b>Start when I log in</b>${this.login ? '' : '<small>After a restart, open Kairos and press Start</small>'}</div><button type="button" class="sw" role="switch" aria-checked="${this.login}" aria-label="Start when I log in"></button></div><div class="row"><div><b>Kairos</b><small>Updates itself</small></div></div>`;
    const again = (sel) => { this.show('settings'); $(sel, this.body)?.focus({ preventScroll: true }); };
    $$('[data-rm]', this.body).forEach((b) => { b.onclick = () => { this.folders.splice(+b.dataset.rm, 1); again('[data-add]'); }; });
    const add = $('[data-add]', this.body), more = ['~/school/diary', '~/school/essays', '~/secret-project'].filter((f) => !this.folders.includes(f));
    add.disabled = !more.length;
    add.onclick = () => { this.folders.push(more[0]); again('[data-add]'); };
    $('.sw', this.body).onclick = () => { this.login = !this.login; again('.sw'); };
  },
};

function tablist(el, pick) {
  const all = () => $$('[role=tab]', el);
  el.addEventListener('click', (e) => { const b = e.target.closest('[role=tab]'); if (b) pick(b); });
  el.addEventListener('keydown', (e) => {
    const l = all(), i = l.indexOf(document.activeElement), to = { ArrowRight: i + 1, ArrowLeft: i - 1, ...(el.matches('.tabs') && { ArrowDown: i + 1, ArrowUp: i - 1 }), Home: 0, End: l.length - 1 }[e.key];
    if (to == null || i < 0) return;
    e.preventDefault();
    const b = l[(to + l.length) % l.length];
    pick(b); b.focus({ preventScroll: true });
  });
}

const Pad = {
  color: 'p', cur: [5, 6], down: false,
  init() {
    this.c = $('#pad');
    this.c.width = this.c.height = 384;
    $('#pal').innerHTML = [['k', 'Ink'], ['w', 'White'], ['d', 'Dusk'], ['l', 'Lavender'], ['y', 'Yellow'], ['m', 'Mint'], ['p', 'Pink'], ['s', 'Sky'], ['.', 'Eraser']].map(([k, n]) => `<button type="button" role="radio" data-c="${k}" class="${k === '.' ? 'rub' : ''}" style="--c:${INK[k] || ''}" aria-label="${n}"></button>`).join('');
    const pick = (b) => { this.color = b.dataset.c; $$('#pal button').forEach((o) => { o.setAttribute('aria-checked', o === b); o.tabIndex = o === b ? 0 : -1; }); };
    pick($('#pal [data-c=p]'));
    $('#pal').onclick = (e) => e.target.dataset.c && pick(e.target);
    $('#pal').onkeydown = (e) => {
      const l = $$('#pal button'), i = l.indexOf(document.activeElement), d = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
      if (d && i >= 0) { e.preventDefault(); const b = l[(i + d + l.length) % l.length]; pick(b); b.focus(); }
    };
    const at = (e) => { const r = this.c.getBoundingClientRect(); return [(e.clientX - r.left) / r.width * 12 | 0, (e.clientY - r.top) / r.height * 12 | 0]; };
    this.c.onpointerdown = (e) => { e.preventDefault(); this.c.focus({ preventScroll: true }); this.c.setPointerCapture(e.pointerId); this.down = true; this.keys = false; this.put(at(e)); };
    this.c.onpointermove = (e) => { if (this.down) this.put(at(e)); };
    this.c.onpointerup = this.c.onpointercancel = () => { this.down = false; };
    this.c.onkeydown = (e) => {
      const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (d) { e.preventDefault(); this.keys = true; this.cur = this.cur.map((v, i) => Math.max(0, Math.min(11, v + d[i]))); this.draw(); } else if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); this.keys = true; this.put(this.cur); }
    };
    this.c.onfocus = this.c.onblur = () => this.draw();
    $('#p-new').onclick = () => this.set('.'.repeat(144));
    $('#p-back').onclick = () => { this.set(DUCK); };
    this.draw();
  },
  put([x, y]) {
    if (x < 0 || y < 0 || x > 11 || y > 11) return;
    const i = y * 12 + x;
    if (drawing.px[i] === this.color) return;
    this.set(drawing.px.slice(0, i) + this.color + drawing.px.slice(i + 1));
  },
  set(px) {
    if (px === drawing.px) return;
    drawing.px = px;
    Track.touch('making');
    this.draw();
    if (!$('#keep').checked) return;
    if (!Film.mine) { Film.list = []; Film.mine = true; this.last = 0; }
    clearTimeout(this.wait);
    const save = () => { this.last = Date.now(); if (Film.list.at(-1)?.px !== drawing.px) Film.add(drawing.px, new Date().toTimeString().slice(0, 8)); };
    const due = this.last + 2000 - Date.now();
    due <= 0 ? save() : (this.wait = setTimeout(save, due));
  },
  draw() {
    const g = this.c.getContext('2d'), s = 32;
    g.fillStyle = '#ecebf3'; g.fillRect(0, 0, 384, 384);
    pixels(g, drawing.px, 0, 0, s);
    g.fillStyle = '#1d163322';
    for (let i = 1; i < 12; i++) { g.fillRect(i * s - .5, 0, 1, 384); g.fillRect(0, i * s - .5, 384, 1); }
    if (this.keys && document.activeElement === this.c) { g.strokeStyle = '#3a33a3'; g.lineWidth = 4; g.strokeRect(this.cur[0] * s + 2, this.cur[1] * s + 2, s - 4, s - 4); }
  },
};
