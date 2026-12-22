// From project root, Node 20+ and installed Edge: npm --prefix tests ci && npm --prefix tests test
// Optional: set BROWSER_CHANNEL=chrome for installed Chrome. No native IPC or server.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const path = name => fileURLToPath(new URL(name, import.meta.url));
const { app } = JSON.parse(readFileSync(path('../tauri.conf.json'), 'utf8'));
const { width, height, minWidth, minHeight } = app.windows[0];
const GiB = 1024 ** 3;
const groups = [
  ['browser', 'Brave', 'Browser', true],
  ['editor', 'Code', 'Development', true],
  ['cli', 'node.exe', 'Development', false],
  ['agent', 'Agent CLI', 'Agent', false],
  ['stream', 'OBS', 'Streaming', false],
  ['expired', 'Chrome', 'Browser', true],
  ['other', 'System', 'Other', false],
].map(([id, name, kind, closable], index) => {
  const pid = 4000 + index, memory = (7 - index) * GiB / 2;
  return { id, name, kind, closable, pid, memory, age: 3725, cpu: index || null,
    count: 1, members: [{ pid, name, memory }] };
});
const snapshot = { groups, total: 16 * GiB, available: 4 * GiB, cpu: 30.5 };
const calls = [], errors = [], closed = new Set();
let failed = false, hold, slow, finish;
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge' });
try {
  const page = await browser.newPage({ viewport: { width, height } });
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://app.test' || !['/index.html', '/app.js', '/diagnosis.mjs', '/style.css', '/performance.mjs', '/profiles.mjs', '/profiles.css', '/insights.mjs', '/deep.mjs', '/deep.css'].includes(url.pathname)) return route.abort();
    return route.fulfill({ path: path('../ui' + url.pathname), headers: { 'Content-Security-Policy': app.security.csp } });
  });
  let duration = 0, polls = 0;
  await page.exposeFunction('invoke', (command, args) => {
    if (command === 'start_recording') { duration = args.seconds; polls = 0; return; }
    if (command === 'stop_recording') { duration = 0; return; }
    if (command === 'recording_status') {
      const elapsed = Math.min(++polls, duration);
      return {active:elapsed < duration,seconds:duration,elapsed:elapsed*1000,
        samples:Array.from({length:elapsed+1},(_,i)=>({t:i*1000,cpu:30,free:35,commit:94,gpu:i<40?100:null}))};
    }
    if (command === 'inspect_background') return {services_available:true, items:[
      {id:'4000:134000000000000001',pid:4000,name:'brave.exe',own:true,root:true,visible:true,memory:2*GiB,services:[],close:'window',reason:''},
      {id:'4100:134000000000000002',pid:4100,name:'Steam.exe',own:true,root:true,visible:false,memory:GiB/2,services:[],close:'tray',reason:''},
      {id:'8001:0',pid:8001,name:'example.exe',own:false,root:true,visible:false,memory:3*1024**2,services:['Example service'],close:null,reason:'Hosts a service'}
    ].filter(item => !closed.has(item.id))};
    if (command === 'close_app') { calls.push([command, args]); closed.add(args.id); snapshot.available += GiB; return 'closed'; }
    if (command === 'snapshot') {
      if (slow) { const old = { ...snapshot }; slow(); return new Promise(resolve => { finish = () => resolve(old); }); }
      if (failed) throw Error('Snapshot unavailable');
      return snapshot;
    }
    if (command === 'inspect_obs') return {encoder:'NVENC',rendering:1.1,encoding:2.3,dropped:0,age:400};
    calls.push([command, args]);
    if (args.id === 'expired') throw Error('Session expired');
    return hold ? hold : 'Request sent';
  });
  await page.addInitScript(() => { window.__TAURI__ = { core: { invoke: (...args) => window.invoke(...args) } }; });
  const $ = selector => page.locator(selector);
  const button = name => page.getByRole('button', { name, exact: true });
  const review = $('#review');
  const layout = async (w, h) => {
    await page.setViewportSize({ width: w, height: h });
    await page.screenshot({ path: path(`screenshots/${w}.png`) });
    const overflow = await page.evaluate(() => [document.documentElement, ...document.querySelectorAll('header, .grid, footer, th, td')]
      .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.tagName + ': ' + el.textContent.trim().slice(0, 30)));
    assert.deepEqual(overflow, [], `Horizontal overflow at ${w}px: ${overflow}`);
    assert.ok(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight), `Page scrolls at ${h}px`);
  };
  await page.goto('https://app.test/index.html');
  await $('[data-id=browser]').waitFor();
  assert.ok(await review.isDisabled());
  assert.equal(await $('#available').innerText(), '4.00 GiB');
  assert.ok(await $('[data-id=other] .choice').isHidden());
  await button('Deep review').click();
  assert.ok(await $('#deep').isVisible());
  assert.equal(calls.length,0,'opening the view must not send any request');
  await button('Workloads').click();
  await button('Gaming').click();
  await button('Keep Code, PID 4001').click();
  await button('Review OBS, PID 4004').click();
  await $('#refresh').click();
  await layout(width, height);
  await layout(minWidth, minHeight);
  await review.click();
  assert.deepEqual(await $('#targets li').allTextContents(), [
    'Request close · Brave · PID 4000', 'Manual · node.exe · PID 4002',
    'Manual · Agent CLI · PID 4003', 'Manual · OBS · PID 4004',
    'Request close · Chrome · PID 4005',
  ]);
  assert.ok(await $('#browser').isVisible());
  await button('Back').click();
  await $('#plan').waitFor({ state: 'hidden' });
  assert.deepEqual(calls, []);

  failed = true;
  await $('#refresh').click();
  await $('#error').waitFor();
  assert.match(await $('#error').innerText(), /stale/i);
  assert.ok(await review.isDisabled());
  failed = false;
  await $('#refresh').click();
  await review.click();
  assert.deepEqual(calls, []);
  await $('#request').click();
  await page.getByText('Request results', { exact: true }).waitFor();
  assert.deepEqual(calls, [['request_close', { id: 'browser' }], ['request_close', { id: 'expired' }]]);
  assert.match(await $('#targets').innerText(), /Request sent.*Session expired/s);
  await button('Back').click();
  snapshot.available += GiB;
  snapshot.groups[4].id = 'replacement'; // Same PID, new identity must not inherit manual selection.
  await $('#refresh').click();
  await $('#delta').filter({ hasText: '+1.00 GiB' }).waitFor();
  assert.equal(await button('Keep OBS, PID 4004').getAttribute('aria-pressed'), 'true');
  await page.reload();
  await $('[data-id=browser]').waitFor();
  assert.ok(await review.isDisabled());
  assert.equal(await button('Manual').getAttribute('aria-pressed'), 'true');
  assert.equal(calls.length, 2);
  let release;
  hold = new Promise(resolve => { release = resolve; });
  await button('Gaming').click();
  await review.click();
  await $('#request').click();
  await $('#delta').filter({ hasText: 'Sending' }).waitFor();
  await button('Keep Chrome, PID 4005').click();
  release('Request sent');
  await page.getByText('Request results', { exact: true }).waitFor();
  assert.deepEqual(calls.slice(2), [['request_close', { id: 'browser' }]]);
  await button('Back').click();
  await $('#plan').waitFor({ state: 'hidden' });

  // Scramble input so default RAM order cannot pass by preserving snapshot order.
  snapshot.groups = [groups[2], groups[0], groups[6], groups[4], groups[3], groups[5], groups[1]];
  snapshot.groups.forEach((group, i) => { group.age = (i + 1) * 3600; });
  await page.setViewportSize({ width, height });
  await page.clock.install();
  await page.reload();
  await $('[data-id=browser]').waitFor();
  const rows = () => $('tr[data-id]').evaluateAll(nodes => nodes.map(row => row.dataset.id));
  const header = name => $('th').filter({ has: $('button').filter({ hasText: name }) });
  const ramOrder = groups.map(group => group.id);
  assert.equal(await header('RAM').count(), 1, 'Expected sortable RAM header');
  assert.equal(await header('RAM').getAttribute('aria-sort'), 'descending');
  assert.deepEqual(await rows(), ramOrder);
  for (const [name, descending] of [
    ['CPU', [...ramOrder.slice(1).reverse(), 'browser']],
    ['Runtime', snapshot.groups.map(group => group.id).reverse()],
    ['Session', [...groups].sort((a, b) => b.name.localeCompare(a.name)).map(group => group.id)],
    ['RAM', ramOrder],
  ]) {
    const th = header(name);
    await th.locator('button').click();
    const direction = await th.getAttribute('aria-sort');
    if (name === 'CPU') assert.equal(direction, 'descending');
    assert.match(direction, /^(ascending|descending)$/);
    const ascending = name === 'CPU' ? [...ramOrder.slice(1), 'browser'] : [...descending].reverse();
    assert.deepEqual(await rows(), direction === 'descending' ? descending : ascending, name);
    await th.locator('button').click();
    assert.equal(await th.getAttribute('aria-sort'), direction === 'descending' ? 'ascending' : 'descending');
    assert.deepEqual(await rows(), direction === 'descending' ? ascending : descending, name);
  }

  await page.keyboard.press('Control+f');
  assert.ok(await $('#search:focus').count());
  await page.keyboard.type('Brave');
  assert.deepEqual(await rows(), ['browser']);
  await page.keyboard.press('Escape');
  assert.equal(await $('#search').inputValue(), '');
  assert.equal((await rows()).length, groups.length);

  await button('Gaming').click();
  assert.ok(await review.isEnabled());
  await $('#pause').click();
  assert.equal(await $('#pause').getAttribute('aria-pressed'), 'true');
  const samples = () => page.evaluate(() => window.samples);
  await page.evaluate(() => {
    const invoke = window.invoke;
    window.samples = 0;
    window.invoke = (command, ...args) => {
      if (command === 'snapshot') window.samples++;
      return invoke(command, ...args);
    };
  });
  snapshot.available += GiB;
  await page.clock.fastForward(10000);
  assert.equal(await samples(), 0);
  assert.equal(await $('#available').innerText(), '5.00 GiB');
  assert.ok(await review.isDisabled());
  await $('#pause').click();
  assert.equal(await $('#pause').getAttribute('aria-pressed'), 'false');
  await page.clock.fastForward(10000);
  assert.ok(await samples() > 0);
  await $('#available').filter({ hasText: '6.00 GiB' }).waitFor();
  assert.ok(await review.isEnabled());

  await $('#search').fill('Brave');
  await review.click();
  assert.match(await $('#risk').innerText(), /4 hidden by your filters/);
  await button('Back').click();
  await $('#search').fill('');
  await $('#theme').click();
  assert.equal(await $('html').getAttribute('data-theme'), 'dark');
  await page.screenshot({ path: path('screenshots/dark.png') });
  await $('#theme').click();
  assert.notEqual(await $('html').getAttribute('data-theme'), 'dark');
  await page.screenshot({ path: path('screenshots/light.png') });
  snapshot.ports_available = true;
  snapshot.commit = 94;
  groups[3].project = 'demo-kit';
  groups[3].detached = true;
  groups[3].members[0].ports = [5173];
  groups[3].members[0].mcp = 'Playwright';
  groups[2].members[0].mcp = 'Playwright';
  await $('#refresh').click();
  await $('#search').fill('demo-kit');
  assert.deepEqual(await rows(), ['agent']);
  await $('#search').fill(':5173');
  assert.deepEqual(await rows(), ['agent']);
  await $('[data-id=agent] .expand').click();
  await $('.details:visible').filter({hasText:'Playwright'}).waitFor();
  assert.match(await $('.details:visible').innerText(), /2 sessions/);
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {value:{writeText: async value => {window.copied = value;}}}));
  await button(':5173').click();
  assert.equal(await page.evaluate(()=>window.copied), 'localhost:5173');
  await button('Protect session').click();
  const originalRow = await $('[data-id=agent]').elementHandle();
  await $('#refresh').click();
  assert.ok(await originalRow.evaluate(row => row.isConnected));
  assert.match(await $('#delta').innerText(), /CPU/);
  await $('#kind').selectOption('repeated');
  assert.deepEqual(await rows(), ['agent']);
  await $('#kind').selectOption('');
  await $('#reset').click();
  assert.ok(await $('[data-id=agent] .choice').isHidden());
  await button('Remove protection').click();
  await $('#search').fill('');
  assert.equal(await $('#kind option').filter({hasText:'demo-kit'}).count(),1);
  await $('#kind').selectOption('project:demo-kit');
  assert.deepEqual(await rows(), ['agent']);
  await $('#kind').selectOption('projects');
  assert.deepEqual(await rows(), ['agent']);
  await $('#kind').selectOption('detached');
  assert.deepEqual(await rows(), ['agent']);
  await $('#kind').selectOption('ports');
  assert.deepEqual(await rows(), ['agent']);
  await $('#kind').selectOption('');
  await button('Optimize').click();
  await $('#duration').selectOption('300');
  await $('#runScan').click();
  await page.waitForFunction(() => !document.querySelector('#pause').disabled);
  assert.equal(duration,300);
  await page.clock.fastForward(5000);
  await $('#pause').click();
  assert.match(await $('#report').innerText(), /interrupted/i);
  await $('#pause').click();
  await $('#diagnose').click();
  for (let i=0;i<65;i++) {
    await page.clock.runFor(1000);
    await page.waitForFunction(() => !document.querySelector('#pause').disabled);
  }
  await $('#report').filter({hasText:'Commit at or above 90%'}).waitFor();
  assert.match(await $('#evidence').innerText(), /GPU 40\/61/);
  assert.equal(duration,60);
  await layout(width,height);
  await layout(minWidth,minHeight);
  await $('#dismiss').click();
  snapshot.gpu = {load:98, used:7*GiB, total:8*GiB, temp:66, encoder:23};
  snapshot.disk = {latency:13.2, throughput:2*1048576, pages:12, cpu_temp:null};
  await $('#refresh').click();
  await button('Performance').click();
  await $('#measurements').filter({hasText:'66 °C'}).waitFor();
  await $('#metric').selectOption('gpu');
  await $('#showTable').click();
  assert.match(await $('#historyRows').innerText(), /98.0%/);
  await $('#showTable').click();
  // Timeline and sensor panel must inspect the same sample, including VRAM units.
  await $('#pause').click();
  await $('#clearHistory').click();
  const addReading = data => page.evaluate(async data => {
    const { record } = await import('./performance.mjs');
    return new Date(record(data).at).toLocaleTimeString();
  }, data);
  const first = await addReading({ ...snapshot, gpu: { load: 20, used: GiB, total: 8*GiB } });
  await page.clock.fastForward(2000);
  const latest = await addReading(snapshot);
  const checkReading = async (time, gpu, vram) => {
    assert.equal(await $('#reading').innerText(), `${time} · ${gpu}`);
    assert.equal(await $('#sensor-gpu').innerText(), gpu);
    assert.equal(await $('#sensor-vram').innerText(), vram);
  };
  await $('#plot').press('ArrowLeft');
  await checkReading(first, '20.0%', '1.0 / 8.0 GiB');
  await page.keyboard.press('ArrowRight');
  await checkReading(latest, '98.0%', '7.0 / 8.0 GiB');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Tab');
  await checkReading(latest, '98.0%', '7.0 / 8.0 GiB');
  await page.evaluate(() => {
    const { left } = document.querySelector('#chart').getBoundingClientRect();
    document.querySelector('#plot').dispatchEvent(new PointerEvent('pointermove', { clientX: left }));
  });
  await checkReading(first, '20.0%', '1.0 / 8.0 GiB');
  await page.clock.fastForward(2000);
  const incoming = await addReading(snapshot);
  await checkReading(first, '20.0%', '1.0 / 8.0 GiB');
  await page.evaluate(() => document.querySelector('#plot').dispatchEvent(new PointerEvent('pointerleave')));
  await checkReading(incoming, '98.0%', '7.0 / 8.0 GiB');
  await $('#pause').click();
  await $('#readObs').click();
  await $('#obsResult').filter({hasText:'NVENC'}).waitFor();
  await layout(minWidth,minHeight);
  await page.screenshot({path:path('screenshots/performance.png')});
  await button('Optimize').click();
  await $('#suggestions').filter({hasText:'Playwright'}).waitFor();
  await button('Profiles').click();
  assert.ok(await $('#profiles').isVisible());
  await page.keyboard.press('Control+k');
  await $('#commandQuery').fill('workloads');
  await $('#commandQuery').press('Enter');
  assert.equal(await $('#workloads').getAttribute('hidden'),null, JSON.stringify([errors, await $('#commandList').innerText(), await $('#palette').isVisible()]));
  assert.ok(await $('#rows').isVisible(), JSON.stringify(await page.evaluate(()=>[...document.querySelectorAll('main,#workloads,.grid,#rows,#profiles,#report')].map(e=>[e.id,e.clientHeight,e.getBoundingClientRect().height,getComputedStyle(e).display]))));
  const sent = calls.length;
  snapshot.groups = [{...groups[0],name:'brave.exe',id:'4000:12345',closable:true}];
  await $('#refresh').click();
  await $('[data-id="4000:12345"]').waitFor();
  await button('Deep review').click();
  assert.ok(await review.isHidden(),'hide unrelated workload plan while selecting background apps');
  await $('#deep-scope').selectOption({label:'Extreme Review'});
  await $('#deep-scan').click();
  await $('#deep').filter({hasText:'Example service'}).waitFor();
  await page.getByLabel('Select brave.exe').check();
  await page.getByLabel('Select steam.exe').check();
  await page.screenshot({path:path('screenshots/deep-review.png')});
  assert.ok(await $('#deep').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await button('Review and close').click();
  await $('#deep-plan[open]').waitFor();
  await page.screenshot({path:path('screenshots/deep-plan.png')});
  await page.keyboard.press('Escape');
  assert.equal(calls.length,sent,'staging and cancelling never submit requests');
  await button('Review and close').click();
  await button('Ask 2 apps to close').click();
  await $('#deep-progress').filter({hasText:'Done: 2 closed.'}).waitFor({timeout:9000});
  assert.deepEqual(calls.slice(sent),[['close_app',{id:'4000:134000000000000001'}],['close_app',{id:'4100:134000000000000002'}]]);
  assert.match(await $('#deep-memory').innerText(),/6\.00 GiB before, 8\.00 GiB after/);
  await page.screenshot({path:path('screenshots/deep-results.png')});

  // A reading that started before the run is never used as the current one.
  closed.clear();
  await button('Rescan').click();
  await page.getByLabel('Select brave.exe').check();
  const started = new Promise(resolve => { slow = resolve; });
  await started;
  slow = null;
  snapshot.available += GiB;
  await button('Review and close').click();
  await button('Ask 1 app to close').click();
  await $('#deep-progress').filter({hasText:'Reading available memory'}).waitFor();
  finish();
  await $('#deep-progress').filter({hasText:'Done: 1 closed.'}).waitFor({timeout:9000});
  assert.match(await $('#deep-memory').innerText(),/9\.00 GiB before, 10\.00 GiB after/);
  assert.deepEqual(errors, []);
  console.log('PASS: deep review, hybrid review, stale PID, search, sorting, themes, pause, viewport sizes, project, MCP, TCP copy, protection, stable rows, diagnosis, comparison, performance timeline, OBS summary, optimize, profiles and command palette');
} finally {
  await browser.close();
}
