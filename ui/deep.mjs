const browsers = ['chrome.exe', 'brave.exe'];
const key = 'workset.deep.v1';
const size = bytes => `${+(bytes / 1048576).toFixed(1)} MiB`;
const summary = rows => `${size(rows.reduce((n, row) => n + row.memory, 0))} across ${rows.length} processes`;

function checkbox(container, label, checked, change) {
  const wrapper = document.createElement('label');
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.autocomplete = 'off';
  input.checked = checked;
  input.onchange = () => change(input.checked);
  wrapper.append(input, label);
  container.append(wrapper);
}

export function mountDeep(root, api) {
  root.classList.add('deep-review');
  root.insertAdjacentHTML('beforeend', `
    <h2>Deep review</h2>
    <p>Scan running apps without closing anything. Only verified browser windows can enter the plan. Save your work before confirming it.</p>
    <search>
      <label>Scope<select id="deep-scope"><option>Standard</option><option>Deep Clean</option><option>Extreme Review</option></select></label>
      <label>Workspace<select id="deep-workspace"><option>Gaming</option><option>Streaming</option><option>Development</option></select></label>
      <label>Search apps<input type="search" autocomplete="off"></label>
      <button type="button" id="deep-scan">Scan apps</button>
    </search>
    <fieldset><legend>Always keep in this workspace</legend><div id="deep-keep"></div></fieldset>
    <p id="deep-help"></p>
    <p id="deep-comparison"></p>
    <p id="deep-warning" role="alert"></p>
    <div class="deep-actions"><button type="button" id="deep-review" class="primary">Review plan</button>
      <button type="button" id="deep-save">Save checkpoint</button><span role="status"></span></div>
    <div id="deep-recovery" hidden><h3>Manual recovery checklist</h3>
      <p>Reopen each browser yourself and check recently closed windows. Only app labels are saved, not tabs or private sessions.</p>
      <div id="deep-checks"></div><button type="button" id="deep-clear">Clear checkpoint</button></div>
    <ul aria-label="Scanned apps"></ul>`);
  const get = selector => root.querySelector(selector);
  const scope = get('#deep-scope'), workspace = get('#deep-workspace'), search = get('input[type=search]');
  const scan = get('#deep-scan'), review = get('#deep-review'), save = get('#deep-save');
  const list = get('ul'), status = get('[role=status]'), warning = get('#deep-warning');
  const keeps = { Gaming: [], Streaming: [], Development: [] };
  let checkpoint = [], rows, before, available, snapshot;
  const selected = new Map();
  const safeLabels = values => browsers.filter(name => Array.isArray(values) && values.includes(name));
  try {
    const stored = JSON.parse(localStorage.getItem(key));
    for (const label of Object.keys(keeps)) keeps[label] = safeLabels(stored?.keeps?.[label]);
    checkpoint = safeLabels(stored?.checkpoint);
  } catch { status.textContent = 'Could not load saved labels.'; }

  function persist() {
    try {
      localStorage.setItem(key, JSON.stringify({ keeps, checkpoint }));
      status.textContent = 'Labels saved on this device.';
    } catch { status.textContent = 'Storage unavailable. Changes apply only to this session.'; }
  }
  function recovery() {
    get('#deep-recovery').hidden = !checkpoint.length;
    const checks = get('#deep-checks');
    checks.replaceChildren();
    for (const name of checkpoint) checkbox(checks, `Reopened ${name}`, false, () => {});
  }
  function choices() {
    const panel = get('#deep-keep');
    panel.replaceChildren();
    const keep = keeps[workspace.value];
    for (const name of browsers) checkbox(panel, `Keep ${name}`, keep.includes(name), checked => {
      if (checked) keep.push(name);
      else keep.splice(keep.indexOf(name), 1);
      render();
      persist();
    });
  }
  function eligible() {
    const result = new Map();
    for (const g of api.groups()) {
      const name = g.name.toLowerCase();
      if (g.kind === 'Browser' && g.closable === true && browsers.includes(name) && !api.protected(g) &&
          g.id.startsWith(`${g.pid}:`) && /^[1-9]\d*:[1-9]\d*$/.test(g.id)) result.set(g.pid, { id:g.id, name });
    }
    return result;
  }
  function update() {
    review.disabled = save.disabled = !selected.size;
    status.textContent = selected.size ? `Selected: ${[...selected.keys()].join(', ')}` : '';
  }
  function render() {
    selected.clear();
    update();
    list.replaceChildren();
    const level = scope.selectedIndex;
    get('#deep-help').textContent = [
      'Visible apps in your account. Services are excluded.',
      'Includes background apps. Tray status is uncertain: a process without a visible window may still be busy.',
      'Includes services and other accounts for inspection only. Tray status is uncertain.'
    ][level];
    if (!rows) return;
    const apps = new Map();
    for (const p of rows) {
      if ((!level && !p.visible) || (level < 2 && (!p.own || p.services.length))) continue;
      const name = p.name.toLowerCase();
      if (!apps.has(name)) apps.set(name, { memory:0, ids:[], notes:new Set() });
      const app = apps.get(name);
      app.memory += p.memory;
      const group = snapshot.get(p.pid);
      if (p.services.length) app.notes.add(`Service: ${p.services.join(', ')}`);
      else if (!p.own) app.notes.add('Other account or unknown owner');
      else if (!p.visible) app.notes.add('Background or tray candidate (uncertain)');
      else if (keeps[workspace.value].includes(name)) app.notes.add('Kept in this workspace');
      else if (available && group?.name === name) app.ids.push(group.id);
      else app.notes.add('Protected or unverified');
    }
    const query = search.value.trim().toLowerCase();
    for (const [name, app] of [...apps].sort((a,b) => b[1].memory - a[1].memory)) {
      if (![name,...app.notes].some(text => text.toLowerCase().includes(query))) continue;
      const li = document.createElement('li');
      if (app.ids.length) checkbox(li, `Select ${name}`, false, checked => {
        if (checked) selected.set(name, app.ids);
        else selected.delete(name);
        update();
      });
      else li.append(name);
      const detail = document.createElement('span');
      detail.textContent = [app.ids.length ? `${app.ids.length} eligible group(s)` : '',
        ...[...app.notes].map(note => `Read only: ${note}`)].filter(Boolean).join(' · ');
      const memory = document.createElement('bdi');
      memory.textContent = size(app.memory);
      li.append(detail, memory);
      list.append(li);
    }
    status.textContent = list.childElementCount ? `${list.childElementCount} apps shown` : 'No matches. Try another scope or search.';
  }
  scan.onclick = async () => {
    scan.disabled = true;
    warning.textContent = '';
    get('#deep-comparison').textContent = '';
    rows = null;
    render();
    status.textContent = 'Scanning…';
    try {
      snapshot = eligible();
      const data = await api.scan();
      if (!Array.isArray(data.items) || !data.items.every(p => Number.isSafeInteger(p.pid) && p.pid >= 0 &&
        typeof p.name === 'string' && p.name && Number.isFinite(p.memory) && p.memory >= 0 &&
        typeof p.own === 'boolean' && typeof p.visible === 'boolean' && Array.isArray(p.services) &&
        p.services.every(s => typeof s === 'string')) || new Set(data.items.map(p => p.pid)).size !== data.items.length) throw Error();
      rows = data.items;
      available = data.services_available === true;
      if (!available) warning.textContent = 'Service information unavailable. All apps are read only.';
      const now = summary(rows);
      const comparison = before ? `Before: ${before} · After: ${now}` : `Before: ${now}`;
      before ??= now;
      get('#deep-comparison').textContent = `All working sets · ${comparison}. Shared memory may be counted twice.`;
      scan.textContent = 'Rescan';
      render();
    } catch {
      rows = null;
      render();
      warning.textContent = 'Scan failed. Try again.';
    } finally { scan.disabled = false; }
  };
  review.onclick = () => {
    const current = eligible();
    const ids = [...selected.values()].flat();
    const valid = ids.every(id => {
      const pid = Number(id.split(':')[0]);
      return current.get(pid)?.id === id && current.get(pid).name === snapshot.get(pid).name;
    });
    if (!ids.length || !valid || !api.review(ids)) {
      rows = null;
      render();
      warning.textContent = 'Plan not staged. Rescan and verify your selection.';
    }
  };
  workspace.onchange = () => { choices(); render(); };
  scope.onchange = search.oninput = render;
  save.onclick = () => { checkpoint = safeLabels([...selected.keys()]); recovery(); persist(); };
  get('#deep-clear').onclick = () => { checkpoint = []; recovery(); persist(); save.focus(); };
  choices();
  recovery();
  render();
}
