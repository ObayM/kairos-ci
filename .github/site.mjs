import { chromium } from 'playwright-core';
import { PNG } from 'pngjs';
import fs from 'node:fs';
const browser = await chromium.launch({channel:'chrome',args:['--enable-unsafe-swiftshader','--use-angle=swiftshader']});
const url = process.env.PUBLIC_URL;
const errors = [];
const check = (ok, msg) => { if (!ok) { console.error(msg); errors.push(msg); } };
async function visit(width, height, path, opts={}, prepare=async()=>{}) {
  const p = await browser.newPage({viewport:{width,height},isMobile:width<600,hasTouch:width<600,deviceScaleFactor:width<600 && !path.includes("privacy") && !Object.keys(opts).length?2:1,...opts});
  p.setDefaultTimeout(10000);
  const ref = path.startsWith('file:');
  p.film = [];
  p.on('pageerror', e => check(false,path+' '+e.stack));
  p.on('console', m => {if (m.type()==='error') check(false,path+' '+m.text())});
  p.on('request', r => {
    if (r.url().includes('kairos-web.')) p.film.push(r.url());
    if(!ref) check(r.url().startsWith(url+'/') || r.url().startsWith('data:'), 'external '+r.url());
  });
  await prepare(p);
  await p.goto(ref ? path : url+path, {waitUntil:'domcontentloaded'});
  await p.evaluate(()=>document.fonts.ready);
  if (path==='/' || path.endsWith('index.html')) {
    if(opts.javaScriptEnabled!==false) await p.waitForSelector('#steps li');
    if(await p.locator('html.live').count()) {
      await p.waitForFunction(()=>Scene.intro===1);
      await p.evaluate(()=>{const v=document.querySelector('#hero-day');v.pause();if(v.offsetWidth)v.currentTime=2});
      await p.waitForTimeout(450);
    }
  }
  check(!p.film.length,'early film');
  check(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),path+' overflow '+width);
  return p;
}
async function capture(p,fullPage) {
  if(fullPage && p.viewportSize().width<600) {
    const session=await p.context().newCDPSession(p);
    const {cssContentSize}=await session.send('Page.getLayoutMetrics');
    const {data}=await session.send('Page.captureScreenshot',{clip:{...cssContentSize,scale:0.75},captureBeyondViewport:true});
    return Buffer.from(data,'base64');
  }
  return p.screenshot({scale:'css',fullPage});
}
const shot = async (p,file,fullPage=false)=> {
  const buf=await capture(p,fullPage);
  fs.writeFileSync('shots/'+file+'.png',buf);
  return buf;
};
function compare(a,b,name) {
  const x=PNG.sync.read(a),y=PNG.sync.read(b);
  let count=0;
  for(let i=0;i<x.data.length;i+=4) if(Math.abs(x.data[i]-y.data[i])+Math.abs(x.data[i+1]-y.data[i+1])+Math.abs(x.data[i+2]-y.data[i+2])>24) count++;
  console.log(name,'changed pixels',count,'of',x.width*x.height,'heights',x.height,y.height);
}
async function task(name,f) {
  try {await f(); console.log(name,'complete')} catch(e) {check(false,name+' '+e.stack)}
}
for(const [w,h] of [[1440,900],[1024,768],[390,844],[360,640]]) {
  for(const [path,name,ref] of [['/','landing','index.html'],['/privacy','privacy','privacy.html']]) await task(name+w,async()=>{
    const key=name+'-'+w;
    const p=await visit(w,h,path);
    if(path==='/') check(await p.locator('html.cells-on').count(),'missing WebGL '+w);
    const top=await shot(p,key);
    const full=path==='/privacy'?await shot(p,key+'-full',true):null;
    console.log(key,await p.evaluate(()=>{
      const resources=[performance.getEntriesByType('navigation')[0],...performance.getEntriesByType('resource')].map(r=>[r.name.split('/').pop(),r.encodedBodySize]);
      return {resources,bytes:resources.reduce((s,r)=>s+r[1],0),film:document.querySelector('dialog video')?.currentSrc};
    }));
    if(path==='/') {
      for(const [section,q] of [['clock',.4],['app',.94]]) {
        await p.evaluate(q=>scrollTo(0,Scene.top+Scene.len*q),q);
        await p.waitForTimeout(350);
        await shot(p,key+'-'+section);
        if(section==='clock') check(await p.evaluate(()=>{
          const a=document.querySelector('#cap-c').getBoundingClientRect();
          const b=document.querySelector('#clock').getBoundingClientRect();
          return a.right+10<b.left || a.bottom+10<b.top;
        }),'caption overlap '+w);
      }
      for(const id of ['.studio','#get']) {
        await p.locator(id).evaluate(e=>e.scrollIntoView());
        await p.waitForTimeout(300);
        await shot(p,key+'-'+id.slice(1));
      }
    }
    await p.close();
    const mock=await visit(w,h,'file://'+process.cwd()+'/ref/'+ref);
    compare(top,await mock.screenshot({scale:'css'}),key);
    if(full) compare(full,await capture(mock,true),key+'-full');
    if(path==='/') {
      for(const [section,q] of [['clock',.4],['app',.94],['studio','.studio'],['get','#get']]) {
        await mock.evaluate(q=>typeof q==='number'?scrollTo(0,Scene.top+Scene.len*q):document.querySelector(q).scrollIntoView(),q);
        await mock.waitForTimeout(350);
        compare(fs.readFileSync('shots/'+key+'-'+section+'.png'),await mock.screenshot({scale:'css'}),key+'-'+section);
      }
    }
    await mock.close();
  });
}
await task('desktop fallback',async()=>{
  for (const [name,opts] of [['noscript',{javaScriptEnabled:false}],['reduced',{reducedMotion:'reduce'}]]) {
    const p=await visit(1440,900,'/',opts);
    if(name==='noscript') {
      check(!await p.locator('#hero-day').isVisible(),'empty player visible');
      check(await p.locator('.hero-win').evaluate(e=>getComputedStyle(e).backgroundImage.includes('/static/day.')),'poster absent');
    }
    await shot(p,name+'-desktop');
    await p.close();
  }
});
await task('ranges',async()=>{
  const res=await fetch(url+'/');
  const film=(await res.text()).match(/<video data-src="([^"]+)"/)[1];
  for(const range of ['0-1','200-','-15','999999999-']) {
    const r=await fetch(url+film,{headers:{Range:'bytes='+range}});
    console.log('range',range,r.status,r.headers.get('content-range'),r.headers.get('content-length'));
    check(r.status===(range.startsWith('999')?416:206),'range '+range);
    await r.body.cancel();
  }
});
await task('keyboard',async()=>{
  const p=await visit(1440,900,'/',{permissions:['clipboard-read','clipboard-write']});
  const key=k=>p.keyboard.press(k);
  const focus=sel=>p.locator(sel).evaluate(e=>e===document.activeElement);
  for(let i=0;i<15 && !await focus('#watch');i++)await key('Tab');
  check(await focus('#watch'),'tab to watch');
  await key('Enter');
  await p.waitForFunction(()=>document.querySelector('dialog video').currentTime>0.15);
  check(p.film.length>0,'film loaded');
  await shot(p,'playing');
  await key('Escape');
  await p.waitForTimeout(200);
  check(await focus('#watch')&&await p.evaluate(()=>!document.querySelector('dialog').open&&document.querySelector('dialog video').paused),'escape focus');
  await key('Enter');
  await p.locator('dialog button').press('Enter');
  await p.waitForTimeout(200);
  check(await focus('#watch')&&await p.evaluate(()=>!document.querySelector('dialog').open),'close focus');
  await p.goto(url+"/");
  await p.waitForSelector('#steps li');
  await key('Tab');
  await key('Enter');
  await key('Tab');
  await key('Home');
  for(const os of ['win','mac','linux']) {
    check(await focus('#os-'+os),'keyboard '+os);
    await key('Tab'); await key('Enter');
    await p.waitForFunction(()=>document.querySelector('#copy').textContent==='Copied');
    const text=await p.evaluate(()=>navigator.clipboard.readText());
    check(text===(os==='win'?'irm '+url+'/install.ps1 | iex':'curl -fsSL '+url+'/install.sh | sh'),'copy '+os+' '+text);
    await key('Shift+Tab'); await key('ArrowRight');
  }
  await p.close();
});
for(const [mode,opts] of [['reduced',{reducedMotion:'reduce'}],['noscript',{javaScriptEnabled:false}],['nogl',{}]]) {
  for(const path of ['/','/privacy']) await task(mode+path,async()=>{
    const p=await visit(360,640,path,{deviceScaleFactor:1,...opts},async p=>{
      if(mode==='nogl') await p.addInitScript(()=>{const get=HTMLCanvasElement.prototype.getContext;HTMLCanvasElement.prototype.getContext=function(type,...args){return type.startsWith('webgl')?null:get.call(this,type,...args)}});
    });
    if(path==='/'){
      check(await p.locator('html.still').count(),mode+' static');
      for(const sel of ['h1','.cap-s','.cap-c','.edge','.after a',...(mode==='noscript'?['#powershell','#shell']:['#cmd'])])check(await p.locator(sel).first().isVisible(),mode+sel);
      await shot(p,mode,true);
    }
    await p.locator('footer a').first().focus();
    check(await p.evaluate(()=>[...document.links].every(a=>!a.getAttribute('href').startsWith('#')||document.getElementById(a.hash.slice(1)))),'links '+mode);
    await p.close();
  });
}
await task('throttle',async()=>{
  const p=await visit(390,844,'/',{},async p=>{
    const c=await p.context().newCDPSession(p);
    await c.send('Emulation.setCPUThrottlingRate',{rate:4});
    let held=true;
    await p.route('**/*.js',async r=>{await p.waitForTimeout(2600);held=false;await r.continue()});
    p.once('response',async()=>{
      await p.waitForTimeout(1800);
      check(held&&await p.locator('h1').isVisible()&&await p.locator('.lede').isVisible(),'waiting on scripts');
      await shot(p,'before-scripts');
    });
  });
  console.log('throttle',await p.evaluate(async()=>{
    const dt=[],long=[];
    const observer=new PerformanceObserver(l=>long.push(...l.getEntries().map(e=>e.duration)));
    observer.observe({type:'longtask'});
    let prev=0;
    for(let i=0;i<=150;i++){
      const t=await new Promise(requestAnimationFrame);
      if(prev)dt.push(t-prev);
      prev=t;
      scrollTo(0,(document.body.scrollHeight-innerHeight)*i/150);
    }
    dt.sort((a,b)=>a-b);
    return {median:dt[75],p95:dt[142],max:dt.at(-1),long};
  }));
  await p.close();
});
await browser.close();
console.log('errors',errors);
if(errors.length)process.exitCode=1;
