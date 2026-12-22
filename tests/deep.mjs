import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const path = name => fileURLToPath(new URL(name, import.meta.url));
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge' });
try {
  const page = await browser.newPage({ offline: true, viewport: { width: 760, height: 560 } });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="en">
      <link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/deep.css">
      <header></header><main><section id="deep" class="workspace"></section></main>` });
    if (!['/style.css','/deep.css','/deep.mjs'].includes(pathname)) return route.abort();
    return route.fulfill({ path: path('../ui' + pathname) });
  });
  const load = async (stored = {}) => {
    await page.goto('https://app.test/');
    await page.evaluate(async stored => {
      localStorage.clear();
      for (const [key, value] of Object.entries(stored)) localStorage.setItem(key, value);
      const { mountDeep } = await import('/deep.mjs');
      const ticks = '134000000000000001';
      const item = (pid, name, close, extra = {}) => ({ id: `${pid}:${ticks}`, pid, name, memory: 104857600, visible: close === 'window',
        services: [], own: true, root: true, close, reason: close ? '' : 'Protected app', ...extra });
      window.item = item;
      window.data = { services_available: true, items: [
        item(9100, 'Chrome.exe', 'window'), item(9101, 'chrome.exe', null, { root: false, reason: 'Part of another app' }),
        item(9102, 'chrome.exe', 'window'), item(9103, 'Steam.exe', 'tray'), item(9104, 'notes.exe', 'window'),
        item(9105, 'shell.exe', null, { visible: true, reason: 'Windows component' }),
        item(9106, 'svc.exe', null, { services: ['SecretService'], reason: 'Hosts a service' }),
        item(9107, 'other.exe', null, { own: false, id: '9107:0', reason: 'Other account or unknown owner' })
      ] };
      window.calls = [];
      window.behave = {};
      window.memory = 4 * 1024 ** 3;
      window.reading = null; // Only refresh() publishes memory, as in the real app.
      const timer = window.setTimeout;
      window.waits = [];
      window.setTimeout = (fn, ms) => { waits.push(ms); return timer(fn, 0); };
      const remove = id => { data.items = data.items.filter(p => p.id !== id); };
      mountDeep(document.querySelector('#deep'), {
        scan: async () => { calls.push('scan'); return structuredClone(data); },
        available: () => reading, refresh: async () => { reading = memory; },
        close: async id => {
          calls.push(id);
          window.savedFirst ??= localStorage.getItem('workset.deep.v2');
          const act = behave[id.split(':')[0]];
          if (act === 'hold') await new Promise(resolve => { window.release = resolve; });
          if (act === 'fail') throw 'Access denied';
          if (act === 'refuse') throw 'The app did not close. Open it, finish or save your work, then close it there.';
          if (act === 'lost') { data.items = null; throw 'Windows could not confirm that the app closed. Scan again.'; }
          if (act === 'stay') return 'requested';
          const old = data.items.find(p => p.id === id);
          remove(id);
          if (act === 'restart') data.items.push({ ...old, pid: 9900, id: '9900:134000000000000009' });
          memory += 1024 ** 3;
          return 'closed';
        }
      });
    }, stored);
  };
  const id = pid => `${pid}:134000000000000001`;
  const role = (type, name) => page.getByRole(type, { name, exact: true });
  const click = name => role('button', name).click();
  const calls = () => page.evaluate(() => calls);
  const requests = async () => (await calls()).filter(call => call !== 'scan');
  const options = () => page.getByRole('checkbox', { name: /^Select / });
  const scope = label => role('combobox', 'Scope').selectOption({ label });
  const scan = async (name = 'Scan apps') => { await click(name); await page.getByText(/^\d+ apps? shown/).waitFor(); };
  const finished = () => role('heading', 'Results').waitFor();
  const result = name => page.locator('#deep-results li').filter({ hasText: name }).innerText();
  const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('workset.deep.v2')));

  // Scopes, grouping and read-only rows.
  await load();
  assert.deepEqual(await calls(), []);
  await scan();
  assert.equal(await page.locator('#deep-apps li').count(), 3);
  assert.equal(await options().count(), 2);
  assert.equal(await page.locator('#deep-apps :checked').count(), 0, 'nothing preselected');
  assert.match(await page.locator('#deep-apps li').first().innerText(), /chrome\.exe[^]*3 processes[^]*300 MiB/);
  await scope('Deep Clean');
  assert.equal(await page.locator('#deep-apps li').count(), 4);
  await scope('Extreme Review');
  assert.equal(await page.locator('#deep-apps li').count(), 6);
  assert.equal(await options().count(), 3);
  assert.match(await page.locator('#deep-apps').innerText(), /Hosts a service[^]*SecretService/);

  // Shown-only selection; kept and read-only apps stay out; cancelling requests nothing.
  await click('Keep steam.exe');
  assert.equal(await role('button', 'Keep steam.exe').getAttribute('aria-pressed'), 'true');
  assert.ok(await role('button', 'Keep steam.exe').evaluate(el => el === document.activeElement), 'focus survives the toggle');
  await role('searchbox', 'Search apps').fill('notes');
  await click('Select all eligible');
  await role('searchbox', 'Search apps').fill('');
  assert.equal(await page.locator('#deep-apps :checked').count(), 1);
  await role('searchbox', 'Search apps').fill('chrome');
  await click('Select all eligible');
  await click('Clear selection');
  assert.match(await page.locator('#deep-status').innerText(), /1 selected \(1 hidden by search\)/);
  await role('searchbox', 'Search apps').fill('');
  await click('Select all eligible');
  await role('button', 'Review and close').focus();
  await page.keyboard.press('Enter');
  assert.ok(await role('button', 'Cancel').evaluate(el => el === document.activeElement), 'initial focus is Cancel');
  assert.match(await page.locator('#deep-window').innerText(), /chrome\.exe[^]*running sessions close/);
  assert.ok(await page.locator('#deep-tray').isHidden());
  await page.keyboard.press('Enter');
  await page.locator('#deep-plan').waitFor({ state: 'hidden' });
  await click('Review and close');
  await page.keyboard.press('Escape');
  await page.locator('#deep-plan').waitFor({ state: 'hidden' });
  assert.deepEqual(await calls(), ['scan'], 'nothing requested before confirmation');

  // Keyboard-only confirmation. Several ids per app, one result per app.
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  assert.ok(await role('button', 'Ask 2 apps to close').evaluate(el => el === document.activeElement));
  await page.keyboard.press('Enter');
  await finished();
  assert.deepEqual(await requests(), [9104, 9100, 9102].map(id), 'kept and read-only apps never requested');
  assert.deepEqual(await page.evaluate(() => waits.filter(ms => ms === 3000)), [3000]);
  assert.equal(await page.evaluate(() => calls.at(-1)), 'scan');
  assert.deepEqual(await page.evaluate(() => JSON.parse(savedFirst).checklist), ['notes.exe', 'chrome.exe'], 'checklist saved before the first request');
  assert.match(await result('chrome.exe'), /Closed/);
  assert.match(await page.locator('#deep-memory').innerText(), /4\.00 GiB before, 7\.00 GiB after.*\+3\.00 GiB.*not a guaranteed gain/);
  assert.equal(await page.locator('#deep-apps :checked').count(), 0);
  assert.ok(await role('button', 'Review and close').isDisabled());
  assert.ok(await role('heading', 'Results').evaluate(el => el === document.activeElement));

  // Storage holds names only.
  const raw = await page.evaluate(() => JSON.stringify(localStorage));
  assert.doesNotMatch(raw, /910\d|134000|secret|memory|reason|svc|other\.exe/i);
  assert.deepEqual(Object.keys(await stored()).sort(), ['checklist', 'keeps']);
  assert.deepEqual((await stored()).keeps, { Gaming: ['steam.exe'], Streaming: [], Development: [] });
  await role('combobox', 'Workspace').selectOption('Streaming');
  assert.ok(await role('checkbox', 'Select steam.exe').isVisible());
  await role('combobox', 'Workspace').selectOption('Gaming');
  assert.equal(await options().count(), 0);
  await click('Remove steam.exe from kept apps');
  assert.ok(await role('checkbox', 'Select steam.exe').isVisible());
  await click('Clear checklist');
  assert.deepEqual((await stored()).checklist, []);

  // Still running, restarted and failed requests.
  await load();
  await page.evaluate(() => { behave = { 9100: 'stay', 9103: 'restart', 9104: 'fail' }; });
  await scope('Deep Clean');
  await scan();
  await click('Select all eligible');
  await click('Review and close');
  assert.match(await page.locator('#deep-plan').innerText(), /without offering to save[^]*exit in the background[^]*steam\.exe/);
  await page.screenshot({ path: path('screenshots/deep-dialog-760.png') });
  await click('Ask 3 apps to close');
  await finished();
  assert.match(await result('chrome.exe'), /Still running.*save prompt.*tray icon/);
  assert.match(await result('steam.exe'), /Restarted/);
  assert.match(await result('notes.exe'), /Not closed\. Access denied/);
  assert.deepEqual((await stored()).checklist, ['chrome.exe']);

  // A tray app can refuse after it was asked, and a lost result keeps its name for reopening.
  for (const [act, text, saved] of [
    ['refuse', /Not closed\. The app did not close\. Open it/, []],
    ['lost', /could not be checked\. Scan again\. Windows could not confirm/, ['steam.exe']]
  ]) {
    await load();
    await page.evaluate(act => { behave = { 9103: act }; }, act);
    await scope('Deep Clean');
    await scan();
    await role('checkbox', 'Select steam.exe').check();
    await click('Review and close');
    await click('Ask 1 app to close');
    await finished();
    assert.match(await result('steam.exe'), text);
    assert.doesNotMatch(await page.locator('#deep-run').innerText(), /could not (be asked|ask)/i);
    assert.deepEqual((await stored()).checklist, saved);
  }

  // Stop during a request leaves later apps alone.
  await load();
  await page.evaluate(() => { behave = { 9100: 'hold' }; });
  await scope('Deep Clean');
  await scan();
  await click('Select all eligible');
  await click('Review and close');
  await click('Ask 3 apps to close');
  await page.waitForFunction(() => window.release);
  assert.match(await page.locator('#deep-progress').innerText(), /Asking 1 of 3: chrome\.exe/);
  await page.screenshot({ path: path('screenshots/deep-running.png') });
  await click('Stop after this one');
  await page.evaluate(() => release());
  await finished();
  assert.deepEqual(await requests(), [id(9100)]);
  assert.match(await result('steam.exe'), /Not asked/);
  assert.match(await result('notes.exe'), /Not asked/);

  // A rescan that fails after the run never claims success.
  await load();
  await scan();
  await role('checkbox', 'Select notes.exe').check();
  await click('Review and close');
  await page.evaluate(() => { data.items = null; memory = null; });
  await page.evaluate(() => { data = { items: [item(9104, 'notes.exe', 'window')], services_available: 'yes' }; });
  await click('Ask 1 app to close');
  await finished();
  assert.match(await result('notes.exe'), /could not be checked/);

  // Scans older than 2 minutes are refused before and inside the dialog.
  for (const inside of [false, true]) {
    await load();
    await scan();
    await role('checkbox', 'Select notes.exe').check();
    if (inside) await click('Review and close');
    await page.evaluate(() => { const now = Date.now; Date.now = () => now() + 121000; });
    await click(inside ? 'Ask 1 app to close' : 'Review and close');
    await page.getByText(/older than 2 minutes/).waitFor();
    assert.ok(await page.locator('#deep-plan').isHidden());
    assert.equal(await options().count(), 0);
    assert.deepEqual(await requests(), []);
  }

  // Malformed backend data is rejected as a whole.
  await load();
  for (const change of [{ id: 9104 }, { id: '1:2' }, { close: 'kill' }, { own: false }, { root: false }, { id: '9104:0' }, { memory: -1 },
    { services: 'x' }, { visible: 1 }, { name: '' }, { close: null }, { reason: null }]) {
    await page.evaluate(change => { data = { services_available: true, items: [item(9104, 'notes.exe', 'window', change)] }; }, change);
    await page.locator('#deep-scan').click();
    await page.getByText('Scan failed. Try again.').waitFor();
    assert.equal(await options().count(), 0, JSON.stringify(change));
  }
  for (const code of ['null', '({items:[]})', '({services_available:false,items:[item(1,"a.exe","window")]})', '({services_available:true,items:[item(1,"a.exe","window"),item(1,"a.exe","window")]})']) {
    await page.evaluate(code => { data = window.eval(code); }, code);
    await page.locator('#deep-scan').click();
    await page.getByText('Scan failed. Try again.').waitFor();
  }
  await page.evaluate(() => { data = { services_available: false, items: [item(9104, 'notes.exe', null, { visible: true, reason: 'Service information unavailable' })] }; });
  await scan();
  assert.match(await page.locator('#deep-warning').innerText(), /All apps are read only/);

  // v1 keeps migrate; invalid stored names do not.
  await load({ 'workset.deep.v1': JSON.stringify({ keeps: { Gaming: ['Brave.exe', 'C:\\secret\\a.exe', 7, 'brave.exe', 'plain'] }, checkpoint: ['chrome.exe'] }) });
  assert.deepEqual(await stored(), { keeps: { Gaming: ['brave.exe'], Streaming: [], Development: [] }, checklist: ['chrome.exe'] });
  assert.equal(await page.evaluate(() => localStorage.getItem('workset.deep.v1')), null);
  assert.ok(await role('button', 'Remove brave.exe from kept apps').isVisible());
  await load({ 'workset.deep.v2': '{broken' });
  assert.match(await page.locator('#deep-warning').innerText(), /Could not load/);

  // Actions stay reachable in a long list, and a long plan keeps its buttons on screen.
  await load();
  await page.evaluate(() => { data.items = Array.from({ length: 60 }, (_, i) => item(1000 + i, `app${i}.exe`, i % 2 ? 'window' : 'tray')); });
  await scope('Deep Clean');
  await scan();
  await click('Select all eligible');
  await page.locator('#deep').evaluate(el => { el.scrollTop = el.scrollHeight; });
  await page.screenshot({ path: path('screenshots/deep-long.png') });
  assert.ok(await role('button', 'Review and close').evaluate(el => el.contains(document.elementFromPoint(...(r => [r.x + 9, r.y + 9])(el.getBoundingClientRect())))));
  await click('Review and close');
  assert.ok(await role('button', 'Ask 60 apps to close').evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
  await page.screenshot({ path: path('screenshots/deep-dialog-long.png') });

  // Narrow, dark and forced-colors layouts.
  await load();
  await scope('Extreme Review');
  await scan();
  await click('Keep steam.exe');
  await click('Select all eligible');
  await page.setViewportSize({ width: 600, height: 560 });
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await page.screenshot({ path: path('screenshots/deep-600.png') });
  const fits = selector => page.locator(selector).evaluate(el => el.scrollWidth <= el.clientWidth + 1);
  assert.ok(await fits('#deep'));
  await page.locator('#deep').evaluate(el => { el.scrollTop = el.scrollHeight; });
  await page.screenshot({ path: path('screenshots/deep-600-end.png') });
  await click('Review and close');
  assert.ok(await fits('#deep-plan-body'));
  await page.screenshot({ path: path('screenshots/deep-dialog-600.png') });
  await page.keyboard.press('Escape');
  await page.emulateMedia({ forcedColors: 'active' });
  await page.screenshot({ path: path('screenshots/deep-forced.png') });
  assert.deepEqual(errors, []);
  console.log('Deep review: confirmation, keeps, results, stop, stale scan, validation, privacy and migration passed');
} finally { await browser.close(); }
