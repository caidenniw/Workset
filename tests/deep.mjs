import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge' });
try {
  const page = await browser.newPage({ offline: true, viewport: { width: 760, height: 560 } });
  page.setDefaultTimeout(3000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html>
      <link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/deep.css">
      <header></header><main><section id="deep"></section></main>` });
    if (!['/style.css','/deep.css','/deep.mjs'].includes(pathname)) return route.abort();
    return route.fulfill({ path: fileURLToPath(new URL('../ui' + pathname, import.meta.url)) });
  });
  const load = async () => {
    await page.goto('https://app.test/');
    await page.evaluate(async () => {
      const { mountDeep } = await import('/deep.mjs');
      const items = ['chrome.exe','brave.exe','obs64.exe','System','secret.exe','chrome.exe','chrome.exe','brave.exe','brave.exe','Steam.exe'].map((name,i) => ({
        pid: 9100+i, name, memory: 1048576, visible: i !== 9, own: i !== 6, services: i === 5 ? ['SecretService'] : []
      }));
      window.data = { items, services_available: true };
      window.groups = items.map(({name,pid},i) => ({name,pid,id: `${pid}:123`,kind:'Browser',closable:i !== 8, locked:i === 7, title:'SecretTitle',path:'SecretPath'}));
      window.calls = [];
      mountDeep(document.querySelector('#deep'), {
        groups: () => groups, protected: g => g.locked,
        scan: async () => { calls.push('scan'); return structuredClone(data); },
        review: ids => { calls.push([...ids]); return true; }
      });
    });
  };
  const role = (type,name) => page.getByRole(type,{name,exact:true});
  const click = name => role('button',name).click();
  const calls = () => page.evaluate(() => calls);
  const chrome = role('checkbox','Select chrome.exe');
  const keep = role('checkbox','Keep brave.exe');
  await load();
  assert.deepEqual(await calls(), []);
  await click('Scan apps');
  assert.equal(await chrome.isChecked(),false);
  await role('combobox','Scope').selectOption({label:'Deep Clean'});
  assert.match(await page.innerText('main'), /tray.*uncertain/i);
  await role('combobox','Scope').selectOption({label:'Extreme Review'});
  assert.equal(await page.getByRole('checkbox',{name:/^Select /}).count(),2);
  assert.match(await page.innerText('main'),/SecretService/);
  await keep.check();
  assert.equal(await page.getByRole('checkbox',{name:/^Select /}).count(),1);
  await role('searchbox','Search apps').fill('chrome');
  await chrome.check();
  await click('Save checkpoint');
  assert.deepEqual(await calls(), ['scan']);
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify(localStorage)),/910\d|123|secret|obs64|system|steam/i);
  await click('Review plan');
  assert.deepEqual(await calls(), ['scan',['9100:123']]);
  await load();
  assert.ok(await keep.isChecked());
  assert.ok(await role('checkbox','Reopened chrome.exe').isVisible());
  await role('combobox','Workspace').selectOption({label:'Development'});
  assert.equal(await keep.isChecked(),false);
  await click('Scan apps');
  await chrome.check();
  await page.evaluate(() => groups[0].id = '9100:456');
  await click('Review plan');
  assert.deepEqual(await calls(), ['scan']);
  await page.evaluate(() => { data.items.pop(); data.services_available = false; });
  await click('Rescan');
  assert.match(await page.innerText('main'),/Before.*10 MiB.*After.*9 MiB/i);
  assert.equal(await page.getByRole('checkbox',{name:/^Select /}).count(),0);
  assert.deepEqual(await calls(), ['scan','scan']);
  assert.deepEqual(errors,[]);
  console.log('Deep review: offline safety, comparison and privacy passed');
} finally { await browser.close(); }
