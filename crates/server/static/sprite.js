const INK = { '.': null, k: '#1d1633', w: '#ffffff', d: '#3a33a3', l: '#a297f5', y: '#ffd166', m: '#6ee7c8', p: '#ff8fab', s: '#8fd3ff' };
const DUCK = ['....kkkk....', '...kyyyyk...', '...kyykyk...', '...kyyyypp..', '...kyyyyk...', 'k...kyyyk...', 'kk.kyyyyyk..', 'kyykyyyyyyk.', 'kyyywwyyyyk.', '.kyyyyyyyyk.', '..kyyyyyyk..', 'ssskkkkkksss'].join('');
const SIDE = 12;
const drawing = { px: DUCK };
function pixels(ctx, px, x, y, s) {
  for (let i = 0; i < px.length; i++) {
    const c = INK[px[i]];
    if (!c) continue;
    ctx.fillStyle = c;
    ctx.fillRect(x + (i % SIDE) * s, y + (i / SIDE | 0) * s, s, s);
  }
}
