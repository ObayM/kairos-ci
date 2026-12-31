// The headline, the clock and the bars are one set of squares. Everything they do is worked out in the vertex shader.
const PAL = ['#ffd166', '#6ee7c8', '#ff8fab', '#8fd3ff', '#a8e6a3', '#c3c8f5', '#e9a6f0', '#a297f5', '#7468e6'];
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);

const VERT = `
precision highp float;
attribute vec2 aH, aS, aC, aB, aD;
attribute vec4 aR;
attribute float aP, aK;
attribute vec4 aQ;
attribute vec2 aO;
uniform vec2 uRes, uOff;
uniform vec3 uClock;
uniform vec3 uBase, uPal[9];
uniform vec4 uP, uPtr[6], uRip[6];
uniform float uT, uDpr, uH, uSpan, uDim, uSizes[5];
varying vec4 vC;
float st(float p, float d, float w) {
  float x = clamp((p - d * (1. - w)) / w, 0., 1.);
  return x * x * (3. - 2. * x);
}
void main() {
  vec3 kind = uPal[int(aR.w + .5)];
  vec2 h = aH + uOff;
  float lift = 0.;
  vec2 push = vec2(0.);
  for (int i = 0; i < 6; i++) {
    vec2 d = h - uPtr[i].xy;
    float f = uPtr[i].z * exp(-dot(d, d) / (uH * uH * 90.));
    push += normalize(d + vec2(.01)) * f * uH * (3. + 5. * aR.x);
    lift += f;
  }
  for (int i = 0; i < 6; i++) {
    float d = distance(aH, uRip[i].xy), age = uRip[i].z, reach = age * 1100.;
    float w = uRip[i].w * exp(-age * 3.4) * exp(-d / (uH * 34.)) * step(d, reach);
    push.y += w * cos(d / (uH * 3.4) - age * 15.);
    lift += w * .035 * step(.15, uRip[i].w);
  }
  float band = mod(uT * 520., uSpan * 3.2) - 200.;
  float sweep = exp(-pow((aH.x + aH.y * .6 - band) / 46., 2.));
  lift = clamp(lift + sweep * .55 * step(.35, aR.y), 0., 1.);
  push.y -= sweep * uH * .5 * aR.x;

  float s1 = st(uP.x, clamp(aH.x / uSpan, 0., 1.) * .55 + aR.x * .45, .42);
  float s2 = st(uP.y, aQ.y, .075);
  float s3 = st(uP.z, aR.x * .75 + aR.y * .25, .5);
  float s4 = st(uP.w, aR.y, .55);

  vec2 s = aS + vec2(sin(uT * (.25 + aR.x * .3) + aR.y * 44.), cos(uT * (.2 + aR.y * .3) + aR.x * 37.)) * 26.;
  vec2 a = h + push;
  vec2 pos = mix(a, s, s1);
  vec2 dv = s - a;
  pos += vec2(-dv.y, dv.x) * sin(3.1416 * s1) * (aR.x - .5) * .5;
  // The cloud drifts apart and is gone before the first minute lands.
  float g = st(clamp(uP.y / .13, 0., 1.), aR.y, .55);
  pos += normalize(pos - uClock.xy + vec2(.01)) * g * 240.;
  vec2 rel = aC - uClock.xy;
  float way = atan(rel.y, rel.x) - (1. - s2) * (.12 + aQ.z * .3);
  if (s2 > 0.) pos = uClock.xy + vec2(cos(way), sin(way)) * mix(uClock.z * (1.1 + aQ.w * .16), length(rel), s2);
  float here = s2 > 0. ? smoothstep(0., .35, s2) : 1. - g;
  if (s2 > 0.) pos += aO * here;
  float drop = s3 * s3;
  pos = vec2(mix(pos.x, aB.x, s3), mix(pos.y, aB.y, mix(drop, s3, .3)) - sin(3.1416 * s3) * 90. * aR.y);
  dv = aD - pos;
  pos = mix(pos, aD, s4) + vec2(-dv.y, dv.x) * sin(3.1416 * s4) * .22;

  float size = mix(mix(mix(mix(uSizes[0] * (1. + lift * .35), uSizes[1] * (.45 + aR.y), s1), uSizes[2], step(.0001, s2)), uSizes[3], s3), uSizes[4], s4);
  vec3 col = aP > -.5 ? uPal[int(max(aP, 0.) + .5)] : uBase;
  col = mix(col, kind, max(lift, smoothstep(0., .35, s1)));
  col = mix(col, uPal[int(aQ.x + .5)], step(.0001, s2) * (1. - s3));
  col = mix(col, uPal[int(aK + .5)], s4);
  vC = vec4(col, 1.) * uDim;
  size *= here;
  if (size * uDpr < .6) pos = vec2(-99.);
  gl_PointSize = max(1., size * uDpr);
  gl_Position = vec4(pos.x / uRes.x * 2. - 1., 1. - pos.y / uRes.y * 2., 0., 1.);
}`;
const FRAG = 'precision mediump float; varying vec4 vC; void main() { gl_FragColor = vC; }';

const Cells = {
  gl: null,
  ptr: Array.from({ length: 6 }, () => [-9999, -9999, 0]),
  init(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl', { alpha: true, antialias: false, powerPreference: 'low-power' });
    if (!gl) return false;
    const prog = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { console.error(gl.getShaderInfoLog(s)); return false; }
      gl.attachShader(prog, s);
    }
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { console.error(gl.getProgramInfoLog(prog)); return false; }
    gl.useProgram(prog);
    this.u = new Proxy({}, { get: (o, k) => (k in o ? o[k] : (o[k] = gl.getUniformLocation(prog, k))) });
    this.a = {};
    for (const n of ['aH', 'aS', 'aC', 'aB', 'aD', 'aR', 'aP', 'aK', 'aQ', 'aO']) this.a[n] = gl.getAttribLocation(prog, n);
    gl.uniform3fv(this.u.uPal, PAL.flatMap(rgb));
    this.gl = gl;
    canvas.addEventListener('webglcontextlost', () => { this.gl = null; document.documentElement.classList.replace('live', 'still'); dispatchEvent(new Event('resize')); });
    return true;
  },
  size() {
    const gl = this.gl;
    if (!gl) return;
    this.dpr = Math.min(devicePixelRatio || 1, 2);
    this.w = this.canvas.clientWidth;
    this.h = this.canvas.clientHeight + this.canvas.offsetTop;
    this.canvas.width = Math.round(this.w * this.dpr);
    this.canvas.height = Math.round(this.canvas.clientHeight * this.dpr);
    // The canvas starts under the bar, positions are still counted from the top of the window.
    const full = Math.round(this.h * this.dpr);
    gl.viewport(0, 0, this.canvas.width, full);
    gl.uniform2f(this.u.uRes, this.canvas.width / this.dpr, full / this.dpr);
    gl.uniform1f(this.u.uDpr, this.dpr);
  },
  field(data) {
    const gl = this.gl;
    const f = { n: data.aH.length / 2, rip: Array.from({ length: 6 }, () => [0, 0, 99, 0]), ripAt: 0, buf: {} };
    for (const n in data) {
      f.buf[n] = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, f.buf[n]);
      gl.bufferData(gl.ARRAY_BUFFER, data[n], n === 'aP' ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
    }
    f.paint = data.aP;
    f.free = () => { for (const n in f.buf) gl.deleteBuffer(f.buf[n]); };
    f.repaint = () => { f.dirty = true; };
    f.ripple = (x, y, amp) => { f.rip[f.ripAt] = [x, y, 0, amp]; f.ripAt = (f.ripAt + 1) % 6; };
    return f;
  },
  clear() {
    const gl = this.gl;
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  },
  draw(f, o) {
    const gl = this.gl, u = this.u;
    for (const n in this.a) {
      const loc = this.a[n], dim = { aR: 4, aP: 1, aK: 1, aQ: 4 }[n] || 2;
      if (loc < 0) continue;
      if (!f.buf[n]) { gl.disableVertexAttribArray(loc); gl.vertexAttrib4f(loc, 0, 0, 0, 0); continue; }
      gl.bindBuffer(gl.ARRAY_BUFFER, f.buf[n]);
      if (n === 'aP' && f.dirty) { gl.bufferSubData(gl.ARRAY_BUFFER, 0, f.paint); f.dirty = false; }
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, dim, gl.FLOAT, false, 0, 0);
    }
    gl.uniform2f(u.uOff, o.x, Math.round(o.y * this.dpr) / this.dpr);
    gl.uniform3fv(u.uBase, o.base);
    gl.uniform4fv(u.uP, o.p);
    gl.uniform4fv(u.uPtr, this.ptr.flatMap((p) => [p[0], p[1], p[2], 0]));
    gl.uniform4fv(u.uRip, f.rip.flat());
    gl.uniform3fv(u.uClock, o.clock || [0, 0, 1]);
    gl.uniform1f(u.uT, o.t);
    gl.uniform1f(u.uH, o.cell);
    gl.uniform1f(u.uSpan, o.span);
    gl.uniform1f(u.uDim, o.dim ?? 1);
    gl.uniform1fv(u.uSizes, o.sizes);
    gl.drawArrays(gl.POINTS, 0, f.n);
  },
  // Turns words on the page into squares on one grid, and remembers the top of every column for the game to stand on.
  read(stage, words, cell) {
    const box = stage.getBoundingClientRect(), up = 4, cells = [], tops = [];
    const c = document.createElement('canvas'), x = c.getContext('2d', { willReadFrequently: true });
    for (const el of words) {
      const r = el.getBoundingClientRect(), st = getComputedStyle(el), size = parseFloat(st.fontSize);
      const font = `${st.fontWeight} ${size * up / cell}px ${st.fontFamily}`;
      const gx = Math.floor((r.left - box.left) / cell), gy = Math.floor((r.top - box.top) / cell);
      const cols = Math.ceil(r.width / cell) + 2, rows = Math.ceil(r.height / cell) + 2;
      c.width = cols * up; c.height = rows * up;
      x.font = font;
      x.textBaseline = 'alphabetic';
      const asc = x.measureText('x').fontBoundingBoxAscent;
      x.fillText(el.textContent, ((r.left - box.left) / cell - gx) * up, ((r.top - box.top) / cell - gy) * up + asc);
      const d = x.getImageData(0, 0, c.width, c.height).data;
      const top = new Array(cols).fill(Infinity), full = new Uint8Array(cols * rows);
      for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
        let s = 0;
        for (let b = 0; b < up; b++) for (let a = 0; a < up; a++) s += d[(((j * up + b) * c.width) + i * up + a) * 4 + 3];
        full[j * cols + i] = s > 255 * up * up * .48 ? 1 : 0;
      }
      for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
        const at = j * cols + i;
        if (!full[at] || !(full[at - 1] || full[at + 1])) continue;
        const px = (gx + i) * cell, py = (gy + j) * cell;
        cells.push({ x: px + cell / 2, y: py + cell / 2, word: tops.length });
        if (top[i] === Infinity) top[i] = py;
      }
      tops.push({ el, x: gx * cell, cell, top });
    }
    return { cells, words: tops };
  },
};
