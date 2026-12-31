/* The two bars: where you are, your seconds under the top one, the hour of the day under the bottom one. */
{
  const dpr = Math.min(devicePixelRatio || 1, 2), fit = (c) => { c.width = c.clientWidth * dpr; c.height = c.clientHeight * dpr; const g = c.getContext('2d'); g.scale(dpr, dpr); return [g, c.clientWidth]; };
  const day = $('#bar-day'), tray = $('#tray'), hint = $('#hint');
  let last = 0, told = false;
  const paintDay = () => {
    const [g, w] = fit(day), n = Math.ceil(w / 8), log = Track.log.slice(-n);
    for (let i = 0; i < n; i++) { g.fillStyle = log[i] ? color(log[i]) : '#d9d5ee'; g.fillRect(i * 8, 0, 6, 5); }
  };
  const show = Track.show;
  Track.show = function () {
    show.call(this); paintDay();
    if (this.total === last) return;
    last = this.total;
    tray.classList.remove('tick'); void tray.offsetWidth; if (last % 10 === 0) tray.classList.add('tick');
    if (!told && $('#panel').hidden) { told = true; hint.classList.add('on'); setTimeout(() => hint.classList.remove('on'), 4500); }
  };
  tray.addEventListener('click', () => hint.classList.remove('on'));

  const links = $$('.bar nav a[href^="#"]').map((a) => [a, $(a.getAttribute('href'))]);
  const where = () => {
    const y = innerHeight * .5;
    links.forEach(([a, s]) => { const r = s.getBoundingClientRect(), on = r.top < y && r.bottom > y; a.classList.toggle('here', on); on ? a.setAttribute('aria-current', 'location') : a.removeAttribute('aria-current'); });
  };
  addEventListener('scroll', where, { passive: true });

  const paintMoment = () => {
    const d = new Date(), at = (d.getHours() * 60 + d.getMinutes()) / 1440, [g, w] = fit($('#moment'));
    const n = innerWidth < 760 ? 48 : 96, step = w / n, now = Math.floor(at * n);
    for (let i = 0; i < n; i++) { g.fillStyle = i === now ? '#fff' : i < now ? '#a297f5' : '#3b3358'; const x = Math.round(i * step), k = Math.max(3, Math.round(step) - 3); i === now ? g.fillRect(x, 0, k, 26) : g.fillRect(x, 7, k, 12); }
    $('#moment-t').textContent = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };
  const all = () => { paintDay(); paintMoment(); where(); };
  addEventListener('resize', all); setInterval(paintMoment, 10000); all();
}
