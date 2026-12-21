// node tests/profiles.mjs · uses installed browser in an isolated, offline context
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const groups = [
  ['Claude Code', 'Agent'], ['claude.exe', 'Agent'], ['codex.exe', 'Agent'],
  ['chrome.exe', 'Browser'], ['private-project.exe', 'Development'], ['codex.exe', 'Agent', true],
].map(([name, kind, locked], i) => ({ id: `${9000+i}:100`, pid: 9000+i, name, kind, locked,
  project: 'private-project', members: [{ name: 'secret-token' }] }));
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge' });
try {
  const page = await browser.newPage({ offline: true, viewport: { width: 800, height: 550 } });
  page.setDefaultTimeout(3000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: `
      <link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/profiles.css">
      <main><section id="profiles"></section></main><script type="module">
        import { mountProfiles } from './profiles.mjs';
        window.items = ${JSON.stringify(groups)};
        window.applied = [];
        window.refresh = mountProfiles(document.querySelector('section'), {
          groups: () => items, protected: g => g.locked, marked: g => g.pid === 9002 || g.locked,
          apply: ids => applied.push([...ids]), status: message => window.feedback = message
        });
        refresh();
      </script>` });
    if (!['/style.css', '/profiles.css', '/profiles.mjs'].includes(pathname)) return route.abort();
    return route.fulfill({ path: fileURLToPath(new URL('../ui' + pathname, import.meta.url)) });
  });
  const load = () => page.goto('https://app.test/');
  const role = (type, name) => page.getByRole(type, { name, exact: true });
  const click = name => role('button', name).click();
  const check = name => role('checkbox', name).click();
  const stored = () => page.evaluate(() => JSON.stringify(localStorage));
  await load();
  assert.equal(await page.evaluate(() => typeof window.refresh), 'function');
  assert.equal(await stored(), '{}');
  for (const width of [800, 375]) {
    await page.setViewportSize({ width, height: 550 });
    assert.ok(await page.evaluate(() => profiles.scrollWidth <= profiles.clientWidth));
  }
  const name = role('textbox', 'Profile name');
  await name.fill('Deep focus');
  await check('Agent');
  await check('chrome.exe');
  await page.evaluate(() => { items.reverse(); refresh(); });
  assert.equal(await name.inputValue(), 'Deep focus');
  await click('Save profile');
  assert.match(await stored(), /Deep focus/);
  assert.deepEqual(await page.evaluate(() => applied), []);
  await load();
  await role('combobox', 'Saved profiles').selectOption({ label: 'Deep focus' });
  await page.evaluate(() => { items[1].locked = true; items[2].id = '9002:101'; refresh(); });
  await click('Apply to review');
  assert.deepEqual(await page.evaluate(() => applied), [['9000:100', '9002:101', '9003:100']]);
  await click('Use marked sessions');
  await page.evaluate(() => { items[2].id = '9002:102'; refresh(); });
  assert.equal(await page.locator('#parking-sessions input:checked').count(), 0, 'PID reuse must not transfer a selection');
  await click('Use marked sessions');
  await check('Claude Code · PID 9000');
  await check('Development · PID 9004');
  await page.evaluate(() => { items.reverse(); refresh(); });
  await click('Save checkpoint');
  assert.equal(await page.evaluate(() => applied.length), 1);
  assert.doesNotMatch(await stored(), /900\d|private|secret|project|members|\.exe.*token/);
  const recovery = page.locator('#parking-recovery');
  assert.match(await recovery.innerText(), /PID 9002/);
  assert.doesNotMatch(await recovery.innerText(), /PID 9005/);
  await page.evaluate(() => { items.find(g => g.pid === 9002).id = '9002:103'; refresh(); });
  assert.doesNotMatch(await recovery.innerText(), /PID 9002/);
  assert.match(await recovery.innerText(), /PID 9000/);
  await load();
  assert.match(await recovery.innerText(), /claude --resume/);
  assert.match(await recovery.innerText(), /codex resume/);
  assert.doesNotMatch(await recovery.innerText(), /PID|900\d/);
  assert.equal(await page.locator('#parking-sessions input:checked').count(), 0);
  assert.deepEqual(await page.evaluate(() => applied), []);
  await click('Clear checkpoint');
  assert.doesNotMatch(await stored(), /Claude Code|codex/i);
  await role('combobox', 'Saved profiles').selectOption({ label: 'Deep focus' });
  await click('Delete profile');
  assert.doesNotMatch(await stored(), /Deep focus/);
  await name.fill('C:\\private\\key');
  await check('Browser');
  await click('Save profile');
  assert.doesNotMatch(await stored(), /private/);
  await page.evaluate(() => {
    localStorage.setItem('workset.profiles.v1', JSON.stringify([['Bad', ['secret.exe']]]));
    localStorage.setItem('workset.checkpoint.v1', JSON.stringify([['private-project.exe', 2]]));
  });
  await load();
  assert.equal(await page.locator('#profile-list option').count(), 1);
  assert.ok(await recovery.isHidden());
  await page.evaluate(() => { items[2].locked = true; items[5].locked = false; refresh(); });
  await check('codex.exe · PID 9005');
  await page.evaluate(() => { items[5].locked = true; });
  await click('Save checkpoint');
  assert.ok(await recovery.isHidden());
  await page.evaluate(() => { items[2].locked = items[5].locked = false; refresh(); });
  await check('codex.exe · PID 9002');
  await click('Save checkpoint');
  assert.match(await recovery.innerText(), /codex\.exe × 2/);
  await click('Clear checkpoint');
  await check('Browser');
  await name.fill('Offline');
  await page.evaluate(() => Object.defineProperty(window, 'localStorage', { get() { throw Error('denied'); } }));
  await click('Save profile');
  assert.match(await page.evaluate(() => window.feedback), /cannot|unable|not saved|unavailable/i);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
console.log('PASS: profile save, apply, delete, PID-reuse guard, parking checkpoint, private-data filter and storage failure');
