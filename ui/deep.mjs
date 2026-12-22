const key = 'workset.deep.v2', oldKey = 'workset.deep.v1';
const workspaces = ['Gaming', 'Streaming', 'Development'];
const exe = /^[^\\/:*?"<>|]{1,64}\.exe$/i;
const cap = 100, maxAge = 120000, settle = 3000;
// Closing one of these ends every tab, terminal or session it hosts.
const hosts = new Set(['chrome','msedge','brave','firefox','opera','vivaldi','arc','chromium','librewolf','waterfox','zen',
  'windowsterminal','wt','cmd','powershell','pwsh','conhost','openconsole','mintty','alacritty','wezterm-gui','warp','tabby','hyper',
  'code','cursor','orca'].map(name => `${name}.exe`));
// Worst first: an app with several requests reports the first match.
const outcomes = {
  error: 'Not closed.',
  running: 'Still running. Check it for a save prompt, or exit it from its tray icon.',
  unknown: 'The result could not be checked. Scan again.',
  skipped: 'Not asked. You stopped before this app finished.',
  restarted: 'Restarted. It is running again as a new process.',
  closed: 'Closed'
};
const size = bytes => Math.abs(bytes) >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(2)} GiB` : `${(bytes / 1024 ** 2).toFixed(0)} MiB`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const names = values => [...new Set((Array.isArray(values) ? values : [])
  .filter(name => typeof name === 'string' && exe.test(name)).map(name => name.toLowerCase()))].slice(0, cap);

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function validItem(p, services) {
  const id = /^(\d+):(\d+)$/.exec(p?.id);
  return id && Number.isSafeInteger(p.pid) && p.pid >= 0 && id[1] === String(p.pid) &&
    typeof p.name === 'string' && p.name && Number.isFinite(p.memory) && p.memory >= 0 &&
    [p.visible, p.own, p.root].every(flag => typeof flag === 'boolean') &&
    Array.isArray(p.services) && p.services.every(name => typeof name === 'string') && typeof p.reason === 'string' &&
    (p.close === null ? p.reason : ['window', 'tray'].includes(p.close) && services && p.own && p.root && !/^0+$/.test(id[2]));
}

export function mountDeep(root, api) {
  root.classList.add('deep-review');
  root.insertAdjacentHTML('beforeend', `
    <h1>Deep review</h1>
    <p>Find running apps and ask the ones you choose to close before you play, stream or build. Scanning closes nothing.</p>
    <section id="deep-run" aria-labelledby="deep-run-title" hidden>
      <h2 id="deep-run-title" tabindex="-1"></h2>
      <p id="deep-progress" role="status"></p>
      <div class="deep-actions"><progress aria-label="Apps asked to close"></progress><button type="button" id="deep-stop">Stop after this one</button></div>
      <ul id="deep-results" role="list" aria-label="Results by app"></ul>
      <p id="deep-memory"></p>
    </section>
    <p id="deep-warning" role="alert"></p>
    <div id="deep-setup">
      <search>
        <label>Scope<select id="deep-scope"><option>Standard</option><option>Deep Clean</option><option>Extreme Review</option></select></label>
        <label>Workspace<select id="deep-workspace"></select></label>
        <label>Search apps<input type="search" autocomplete="off"></label>
        <button type="button" id="deep-scan">Scan apps</button>
      </search>
      <p id="deep-help"></p>
      <section id="deep-recovery" aria-labelledby="deep-recovery-title" hidden>
        <h2 id="deep-recovery-title">Reopen checklist</h2>
        <p>Reopen these yourself when you are done. Only app names are saved, not tabs, files or sessions.</p>
        <div id="deep-checks"></div><button type="button" id="deep-clear">Clear checklist</button>
      </section>
      <section aria-labelledby="deep-keep-title"><h2 id="deep-keep-title"></h2>
        <p id="deep-keep-empty">None yet. Use Keep on an app below to leave it out of every selection.</p>
        <ul id="deep-keep" role="list" aria-labelledby="deep-keep-title"></ul></section>
      <div class="deep-actions deep-bar">
        <button type="button" id="deep-review" class="primary">Review and close</button>
        <button type="button" id="deep-all">Select all eligible</button>
        <button type="button" id="deep-none">Clear selection</button>
        <span id="deep-status" role="status"></span>
      </div>
      <ul id="deep-apps" role="list" aria-label="Scanned apps"></ul>
    </div>
    <dialog id="deep-plan" aria-labelledby="deep-plan-title">
      <h1 id="deep-plan-title"></h1>
      <p id="deep-tray-warning" class="deep-note">Background apps may close without offering to save.</p>
      <div id="deep-plan-body" tabindex="0" role="group" aria-label="Apps to close">
        <p>Save your work first. Apps close normally, and some may ask you to save.</p>
        <p id="deep-hidden"></p>
        <section><h2 id="deep-window-title">Will ask its window to close</h2><ul id="deep-window" role="list" aria-labelledby="deep-window-title"></ul></section>
        <section><h2 id="deep-tray-title">Will ask to exit in the background</h2>
          <ul id="deep-tray" role="list" aria-labelledby="deep-tray-title"></ul></section>
      </div>
      <form method="dialog"><button value="cancel" autofocus>Cancel</button><button value="ask" class="primary" id="deep-ask"></button></form>
    </dialog>`);
  const get = selector => root.querySelector(selector);
  const scope = get('#deep-scope'), workspace = get('#deep-workspace'), search = get('input[type=search]');
  const scan = get('#deep-scan'), review = get('#deep-review'), list = get('#deep-apps'), plan = get('#deep-plan');
  const status = get('#deep-status'), warning = get('#deep-warning'), stop = get('#deep-stop'), progress = get('progress');
  workspace.append(...workspaces.map(name => new Option(name)));
  const keeps = Object.fromEntries(workspaces.map(name => [name, []]));
  const selected = new Set();
  let checklist = [], apps = null, scannedAt = 0, busy = false, stopped = false;

  function persist() {
    try {
      localStorage.setItem(key, JSON.stringify({ keeps, checklist }));
      return true;
    } catch {
      warning.textContent = 'Could not save on this device. Kept apps and the checklist last until Workset closes.';
      return false;
    }
  }
  try {
    const current = localStorage.getItem(key), old = localStorage.getItem(oldKey);
    const stored = JSON.parse(current ?? old);
    for (const name of workspaces) keeps[name] = names(stored?.keeps?.[name]);
    checklist = names(stored?.checklist ?? stored?.checkpoint);
    if (old !== null && (current !== null || persist())) localStorage.removeItem(oldKey);
  } catch { warning.textContent = 'Could not load saved app names.'; }

  const kept = name => keeps[workspace.value].includes(name);
  const boxes = () => [...list.querySelectorAll('input')];

  async function inspect() {
    const data = await api.scan();
    if (typeof data?.services_available !== 'boolean' || !Array.isArray(data.items) ||
        !data.items.every(p => validItem(p, data.services_available)) ||
        new Set(data.items.map(p => p.pid)).size !== data.items.length) throw Error('Invalid scan');
    return data;
  }
  function load(data) {
    apps = null;
    selected.clear();
    if (data) {
      apps = new Map();
      for (const p of data.items) {
        const name = p.name.toLowerCase();
        if (!apps.has(name)) apps.set(name, []);
        apps.get(name).push(p);
      }
      scannedAt = Date.now();
      scan.textContent = 'Rescan';
      if (!data.services_available) warning.textContent = 'Service information unavailable. All apps are read only. Scan again.';
    }
    render();
  }
  const inScope = items => scope.selectedIndex === 2 ||
    items.some(p => p.own && !p.services.length && (scope.selectedIndex === 1 || p.visible));
  const closable = name => apps.get(name).filter(p => p.close);

  function update() {
    review.disabled = !selected.size;
    get('#deep-all').disabled = !boxes().some(box => !box.checked);
    get('#deep-none').disabled = !boxes().some(box => box.checked);
    if (!apps) return;
    const shown = list.childElementCount;
    const hidden = selected.size - boxes().filter(box => box.checked).length;
    status.textContent = (shown ? `${plural(shown, 'app')} shown` : 'No matches. Try another scope or search.') +
      (selected.size ? ` · ${selected.size} selected${hidden ? ` (${hidden} hidden by search)` : ''}` : '');
  }
  function toggleKeep(name) {
    const keep = keeps[workspace.value], index = keep.indexOf(name);
    warning.textContent = '';
    if (index >= 0) keep.splice(index, 1);
    else if (keep.length < cap) keep.push(name);
    else warning.textContent = `This workspace already keeps ${cap} apps. Remove one first.`;
    persist();
    render();
  }
  function keepList() {
    const keep = keeps[workspace.value];
    get('#deep-keep-title').textContent = `Always kept for ${workspace.value}`;
    get('#deep-keep-empty').hidden = !!keep.length;
    get('#deep-keep').replaceChildren(...keep.map(name => {
      const item = element('li', name), remove = element('button', 'Remove');
      remove.type = 'button';
      remove.ariaLabel = `Remove ${name} from kept apps`;
      remove.onclick = () => {
        toggleKeep(name);
        (get('#deep-keep button') ?? workspace).focus();
      };
      item.append(remove);
      return item;
    }));
  }
  function recovery() {
    get('#deep-recovery').hidden = !checklist.length;
    get('#deep-checks').replaceChildren(...checklist.map(name => {
      const label = element('label'), input = element('input');
      input.type = 'checkbox';
      input.autocomplete = 'off';
      label.append(input, `Reopened ${name}`);
      return label;
    }));
  }
  function row(name, items) {
    const li = element('li'), targets = items.filter(p => p.close), keep = kept(name);
    const notes = [items.length === 1 ? '1 process' : `${items.length} processes`];
    if (targets.length) {
      if (targets.some(p => p.close === 'window')) notes.unshift('Open window');
      if (targets.some(p => p.close === 'tray')) notes.unshift('Background or tray');
      if (keep) notes.unshift(`Kept for ${workspace.value}`);
    } else {
      notes.unshift(`Read only: ${[...new Set(items.map(p => p.reason))].join(', ')}`);
      const services = [...new Set(items.flatMap(p => p.services))];
      if (services.length) notes.push(`Services: ${services.join(', ')}`);
    }
    if (targets.length && !keep) {
      const label = element('label'), input = element('input');
      input.type = 'checkbox';
      input.autocomplete = 'off';
      input.checked = selected.has(name);
      input.ariaLabel = `Select ${name}`;
      input.dataset.name = name;
      input.onchange = () => {
        if (input.checked) selected.add(name);
        else selected.delete(name);
        update();
      };
      label.append(input, name);
      li.append(label);
    } else li.append(element('span', name, 'deep-name'));
    li.append(element('span', notes.join(' · ')),
      element('bdi', size(items.reduce((sum, p) => sum + p.memory, 0))));
    if (exe.test(name)) {
      const button = element('button', 'Keep');
      button.type = 'button';
      button.ariaPressed = String(keep);
      button.ariaLabel = `Keep ${name}`;
      button.dataset.name = name;
      button.onclick = () => {
        toggleKeep(name);
        [...list.querySelectorAll('button')].find(next => next.dataset.name === name)?.focus();
      };
      li.append(button);
    }
    return li;
  }
  function render() {
    keepList();
    get('#deep-help').textContent = [
      'Apps with a visible window in your account.',
      'Apps in your account, including background and tray apps. A background app may still be busy.',
      'Everything running. Services and other accounts are read only.'
    ][scope.selectedIndex];
    list.replaceChildren();
    status.textContent = '';
    if (apps) {
      for (const name of selected) if (kept(name) || !inScope(apps.get(name))) selected.delete(name);
      const query = search.value.trim().toLowerCase();
      const total = items => items.reduce((sum, p) => sum + p.memory, 0);
      list.append(...[...apps].filter(([, items]) => inScope(items)).sort((a, b) => total(b[1]) - total(a[1]))
        .map(([name, items]) => row(name, items)).filter(li => [...li.children].some(part => part.tagName !== 'BUTTON' && part.textContent.toLowerCase().includes(query))));
    }
    update();
  }
  function selectShown(on) {
    for (const box of boxes()) {
      box.checked = on;
      if (on) selected.add(box.dataset.name);
      else selected.delete(box.dataset.name);
    }
    update();
  }
  // Date.now also counts time asleep. A clock set backwards invalidates the scan too.
  function fresh() {
    const age = Date.now() - scannedAt;
    if (apps && age >= 0 && age <= maxAge) return true;
    load(null);
    warning.textContent = 'This scan is older than 2 minutes. Scan again before closing apps.';
    scan.focus();
    return false;
  }

  scan.onclick = async () => {
    if (busy) return;
    busy = scan.disabled = true;
    warning.textContent = '';
    get('#deep-run').hidden = true;
    load(null);
    status.textContent = 'Scanning…';
    try { load(await inspect()); }
    catch {
      load(null);
      warning.textContent = 'Scan failed. Try again.';
    }
    busy = scan.disabled = false;
    if (document.activeElement === document.body) scan.focus();
  };
  review.onclick = () => {
    if (busy || !selected.size || !fresh()) return;
    warning.textContent = '';
    for (const kind of ['window', 'tray']) {
      const items = [...selected].filter(name => closable(name).some(p => p.close === kind)).map(name => {
        const li = element('li', name);
        if (hosts.has(name)) li.append(element('span', 'All its windows, tabs and running sessions close.', 'deep-note'));
        return li;
      });
      get(`#deep-${kind}`).replaceChildren(...items);
      get(`#deep-${kind}`).parentElement.hidden = !items.length;
    }
    get('#deep-tray-warning').hidden = !get('#deep-tray').childElementCount;
    const hidden = selected.size - boxes().filter(box => box.checked).length;
    get('#deep-hidden').textContent = hidden ? `Includes ${plural(hidden, 'app')} hidden by your search.` : '';
    get('#deep-plan-title').textContent = `Close ${plural(selected.size, 'app')}?`;
    get('#deep-ask').textContent = `Ask ${plural(selected.size, 'app')} to close`;
    plan.returnValue = '';
    plan.showModal();
    get('#deep-plan-body').scrollTop = 0;
  };
  plan.onclose = () => {
    const confirmed = plan.returnValue === 'ask';
    plan.returnValue = '';
    if (confirmed && !busy && selected.size && fresh()) run();
  };
  stop.onclick = () => {
    stopped = true;
    stop.disabled = true;
    stop.textContent = 'Stopping…';
  };

  async function run() {
    const chosen = [...selected];
    const requests = chosen.flatMap(name => closable(name).map(p => ({ name, id: p.id, state: 'skipped', message: '' })));
    const previous = checklist, title = get('#deep-run-title'), message = get('#deep-progress');
    busy = true;
    stopped = false;
    get('#deep-setup').inert = true;
    get('#deep-run').hidden = progress.hidden = stop.hidden = stop.disabled = false;
    stop.textContent = 'Stop after this one';
    title.textContent = 'Closing apps';
    get('#deep-memory').textContent = '';
    get('#deep-results').replaceChildren();
    progress.max = requests.length;
    progress.value = 0;
    root.scrollTop = 0;
    stop.focus();
    checklist = names([...chosen, ...previous]);
    persist();
    recovery();
    message.textContent = 'Reading available memory…';
    await api.refresh();
    const before = api.available();
    for (const [index, request] of requests.entries()) {
      if (stopped) break;
      message.textContent = `Asking ${chosen.indexOf(request.name) + 1} of ${chosen.length}: ${request.name}`;
      try {
        const reply = await api.close(request.id);
        if (!['requested', 'closed'].includes(reply)) throw Error('Unexpected reply.');
        request.state = 'asked';
      } catch (error) {
        request.state = 'error';
        request.message = String(error?.message ?? error).slice(0, 200);
      }
      progress.value = index + 1;
    }
    // Move focus before hiding Stop, unless the user went elsewhere.
    if (root.contains(document.activeElement) || document.activeElement === document.body) title.focus();
    stop.hidden = progress.hidden = true;
    let data = null;
    if (requests.some(request => request.state !== 'skipped')) {
      message.textContent = 'Waiting for apps to close…';
      await new Promise(resolve => setTimeout(resolve, settle));
      message.textContent = 'Checking what is still running…';
      try { data = await inspect(); } catch { /* Reported per app below. */ }
      await api.refresh();
    }
    const after = api.available();
    const known = new Set([...apps.values()].flat().map(p => p.id));
    const alive = new Set(data?.items.map(p => p.id));
    const returned = new Set(data?.items.filter(p => !known.has(p.id)).map(p => p.name.toLowerCase()));
    for (const request of requests) {
      if (request.state === 'skipped' || (request.state === 'error' && alive.has(request.id))) continue;
      request.state = !data ? 'unknown' : alive.has(request.id) ? 'running' : returned.has(request.name) ? 'restarted' : 'closed';
    }
    const counts = {};
    const reopen = [];
    get('#deep-results').replaceChildren(...chosen.map(name => {
      const own = requests.filter(request => request.name === name);
      const state = Object.keys(outcomes).find(kind => own.some(request => request.state === kind));
      counts[state] = (counts[state] ?? 0) + 1;
      if (own.some(request => ['closed', 'running', 'unknown'].includes(request.state))) reopen.push(name);
      const li = element('li');
      li.append(element('strong', name), element('span', [outcomes[state],
        ...(['error', 'unknown'].includes(state) ? new Set(own.map(request => request.message).filter(Boolean)) : [])].join(' ')));
      return li;
    }));
    // Apps that were never asked, or are already back, do not need reopening.
    checklist = names([...reopen, ...previous]);
    load(data);
    persist();
    recovery();
    title.textContent = 'Results';
    const labels = { closed: 'closed', running: 'still running', restarted: 'restarted', error: 'not closed', skipped: 'not asked', unknown: 'not checked' };
    message.textContent = `${stopped ? 'Stopped' : 'Done'}: ${Object.keys(labels).filter(kind => counts[kind]).map(kind => `${counts[kind]} ${labels[kind]}`).join(', ')}.`;
    get('#deep-memory').textContent = Number.isFinite(before) && Number.isFinite(after) ?
      `Available memory: ${size(before)} before, ${size(after)} after. Observed change: ${after < before ? '−' : '+'}${size(Math.abs(after - before))}. Other activity affects this too, so it is not a guaranteed gain.` :
      'Available memory could not be compared.';
    get('#deep-setup').inert = false;
    busy = false;
  }

  scope.onchange = workspace.onchange = search.oninput = render;
  get('#deep-all').onclick = () => selectShown(true);
  get('#deep-none').onclick = () => selectShown(false);
  get('#deep-clear').onclick = () => { checklist = []; persist(); recovery(); scan.focus(); };
  recovery();
  render();
}
