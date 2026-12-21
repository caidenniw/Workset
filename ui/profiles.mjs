const profilesKey = 'workset.profiles.v1';
const checkpointKey = 'workset.checkpoint.v1';
// Only these labels may cross the storage boundary. Never derive labels from members or paths.
const apps = {
  Agent: ['Claude Code', 'Codex', 'Gemini CLI', 'Copilot', 'OpenCode', 'Hermes', 'Aider',
    'claude.exe', 'codex.exe', 'gemini.exe', 'copilot.exe', 'opencode.exe', 'hermes.exe', 'hermes-agent.exe', 'aider.exe'],
  Development: ['node.exe', 'bun.exe', 'deno.exe', 'python.exe', 'pythonw.exe', 'python3.exe', 'uv.exe', 'uvx.exe',
    'code.exe', 'cursor.exe', 'windsurf.exe', 'devenv.exe', 'idea64.exe', 'java.exe', 'javaw.exe', 'cargo.exe',
    'rustc.exe', 'rust-analyzer.exe', 'go.exe', 'dotnet.exe', 'docker desktop.exe', 'wsl.exe', 'pwsh.exe', 'powershell.exe', 'cmd.exe'],
  Browser: ['chrome.exe', 'brave.exe', 'msedge.exe', 'firefox.exe', 'vivaldi.exe', 'opera.exe'],
  Streaming: ['obs64.exe', 'obs32.exe', 'obs.exe', 'streamlabs obs.exe'],
};
const kinds = Object.keys(apps);
const labels = new Map(kinds.flatMap(kind => [kind, ...apps[kind]].map(label => [label, kind])));
const app = g => apps[g.kind].find(label => label.toLowerCase() === g.name.toLowerCase()) ?? g.kind;
const validName = name => typeof name === 'string' && name.length <= 24 && /^\p{L}{1,16}( \p{L}{1,16})*$/u.test(name);

function recovery(label) {
  if (['claude.exe', 'Claude Code', 'codex.exe', 'Codex'].includes(label)) {
    const picker = label.toLowerCase().startsWith('claude') ? 'claude --resume' : 'codex resume';
    return `For CLI sessions, open the original folder in a terminal. Use ${picker} and choose the saved conversation, if available.`;
  }
  if (['code.exe', 'cursor.exe', 'windsurf.exe', 'devenv.exe', 'idea64.exe'].includes(label))
    return 'Open the editor and select the saved workspace from recent projects.';
  switch (labels.get(label)) {
    case 'Agent': return 'Open the original agent in its working folder and check for saved conversations.';
    case 'Browser': return 'Reopen the browser and check recently closed windows. Private tabs may be lost.';
    case 'Streaming': return 'Open the streaming app and verify the scene, audio and recording settings before going live.';
    default: return 'Check whether the job is still running. If it ended, reopen the original folder and follow its startup instructions.';
  }
}

function read(key, valid, fallback, status) {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    const data = JSON.parse(raw);
    if (valid(data)) return data;
  } catch { /* Storage can be blocked even on read. */ }
  status('Could not read local data. Check storage before saving.');
  return fallback;
}

function write(key, data, status) {
  try {
    if (data === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(data));
    return true;
  } catch {
    status('Local storage unavailable. Changes were not saved.');
    return false;
  }
}

function checkbox(value, text) {
  const label = document.createElement('label');
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.value = value;
  input.autocomplete = 'off';
  label.append(input, text);
  return label;
}

export function mountProfiles(root, api) {
  // Static template only. Labels and profile names are inserted as text nodes below.
  root.insertAdjacentHTML('beforeend', `
    <form aria-labelledby="profile-title" autocomplete="off">
      <h2 id="profile-title">Custom profiles</h2>
      <p>Match any checked type or app. Applying replaces manual review choices, skips protected sessions and never closes apps.</p>
      <div class="profile-fields">
        <label>Saved profiles<select id="profile-list"></select></label>
        <label>Profile name<input id="profile-name" type="text" maxlength="24" required aria-describedby="profile-help"></label>
      </div>
      <small id="profile-help">Use a generic name like Deep focus. Letters and spaces only, up to 24 characters. Names and checked rules stay on this device.</small>
      <fieldset><legend>Workload types</legend><div class="profile-options" id="profile-kinds"></div></fieldset>
      <fieldset><legend>Recognized apps</legend><div class="profile-options" id="profile-apps"></div>
        <p id="profile-empty">No recognized apps available.</p>
      </fieldset>
      <div class="profile-actions">
        <button type="submit">Save profile</button><button type="button" id="profile-delete">Delete profile</button>
        <button type="button" id="profile-apply" class="primary">Apply to review</button>
      </div>
    </form>
    <div>
      <h2>Manual parking</h2>
      <p>Save your work first. Check each PID in its original app before exiting there. Workset never stops, suspends or relaunches these sessions.</p>
      <div id="parking-recovery" hidden>
        <h3>Recovery checklist</h3>
        <p>Check what is still running before reopening anything. This list cannot restore unsaved work or running tasks.</p>
        <small id="parking-live"></small>
        <div id="parking-steps"></div>
        <button type="button" id="parking-clear">Clear checkpoint</button>
      </div>
      <div id="parking-choose">
        <div class="profile-actions"><button type="button" id="parking-marked">Use marked sessions</button></div>
        <fieldset><legend>Sessions to park</legend><div id="parking-sessions"></div>
          <p id="parking-empty">No unprotected sessions available.</p>
        </fieldset>
        <small>Only app labels or types and counts are saved locally until cleared. Exact selections do not survive restart.</small>
        <button type="button" id="parking-save">Save checkpoint</button>
      </div>
    </div>`);
  const $ = id => root.querySelector('#' + id);
  const form = root.querySelector('form');
  const list = $('profile-list'), name = $('profile-name'), sessions = $('parking-sessions');
  const checked = node => [...node.querySelectorAll('input:checked')].map(box => box.value);
  const eligible = () => api.groups().filter(g => kinds.includes(g.kind) && !api.protected(g));
  const profiles = new Map(read(profilesKey, data => Array.isArray(data) && data.length <= 16 &&
    data.every(row => Array.isArray(row) && row.length === 2 && validName(row[0]) && Array.isArray(row[1]) &&
      row[1].length && row[1].length <= labels.size && row[1].every(rule => labels.has(rule))), [], api.status));
  const checkpoint = read(checkpointKey, data => Array.isArray(data) && data.length && data.length <= labels.size &&
    data.every(row => Array.isArray(row) && row.length === 2 && labels.has(row[0]) && Number.isSafeInteger(row[1]) && row[1] > 0), null, api.status);

  for (const kind of kinds) $('profile-kinds').append(checkbox(kind, kind));
  function refresh() {
    const groups = eligible();
    const saved = profiles.get(list.value) ?? [];
    const available = new Set([...groups.map(app), ...saved, ...checked(form)].filter(label => !kinds.includes(label)));
    const options = $('profile-apps');
    for (const input of options.querySelectorAll('input')) {
      if (!available.delete(input.value)) input.parentElement.remove();
    }
    for (const label of [...available].sort()) options.append(checkbox(label, label));
    $('profile-empty').hidden = !!options.children.length;

    const live = new Map(groups.map(g => [g.id, g]));
    for (const input of sessions.querySelectorAll('input')) {
      if (!live.delete(input.value)) input.parentElement.remove();
    }
    for (const g of live.values()) sessions.append(checkbox(g.id, `${app(g)} · PID ${g.pid}`));
    $('parking-empty').hidden = !!groups.length;
    if (!$('parking-recovery').hidden) {
      const selected = new Set(checked(sessions));
      const running = groups.filter(g => selected.has(g.id)).map(g => `${app(g)} · PID ${g.pid}`);
      $('parking-live').textContent = running.length ? `Still listed: ${running.join(', ')}.` : '';
    }
    $('parking-marked').disabled = !groups.some(api.marked);
    $('parking-save').disabled = !groups.length;
  }

  function selectProfile(selected = '') {
    list.replaceChildren(new Option('New profile', ''), ...[...profiles.keys()].map(key => new Option(key, key)));
    list.value = name.value = selected;
    $('profile-delete').disabled = !selected;
    name.setCustomValidity('');
    for (const input of form.querySelectorAll('input:checked')) input.checked = false;
    refresh();
    const rules = profiles.get(selected) ?? [];
    for (const input of form.querySelectorAll('input[type=checkbox]')) input.checked = rules.includes(input.value);
  }
  list.onchange = () => selectProfile(list.value);
  name.oninput = () => name.setCustomValidity('');
  form.onsubmit = event => {
    event.preventDefault();
    const key = name.value.trim(), rules = checked(form);
    if (!validName(key)) {
      name.setCustomValidity('Use letters and single spaces, up to 16 letters per word.');
      return name.reportValidity();
    }
    if (!rules.length) return api.status('Choose at least one workload type or app.');
    if (profiles.has(key) && key !== list.value) return api.status('Select that profile before updating it.');
    if (!profiles.has(key) && profiles.size >= 16) return api.status('Delete a profile before adding another. Limit: 16.');
    const next = new Map(profiles).set(key, rules);
    if (!write(profilesKey, [...next], api.status)) return;
    profiles.set(key, rules);
    selectProfile(key);
    api.status('Profile saved locally. Review choices unchanged.');
  };
  $('profile-delete').onclick = () => {
    const next = [...profiles].filter(([key]) => key !== list.value);
    if (!write(profilesKey, next.length ? next : null, api.status)) return;
    profiles.delete(list.value);
    selectProfile();
    api.status('Profile deleted.');
  };
  $('profile-apply').onclick = () => {
    const rules = checked(form);
    if (!rules.length) return api.status('Choose at least one workload type or app.');
    const ids = eligible().filter(g => rules.includes(g.kind) || rules.includes(app(g))).map(g => g.id);
    if (!ids.length) return api.status('No eligible sessions match. Review choices unchanged.');
    api.apply(ids);
    refresh();
  };

  function showCheckpoint(rows) {
    $('parking-choose').hidden = !!rows;
    $('parking-recovery').hidden = !rows;
    $('parking-steps').replaceChildren(...(rows ?? []).map(([label, count]) =>
      checkbox(label, `${label} × ${count} — ${recovery(label)}`)));
  }
  $('parking-marked').onclick = () => {
    const ids = new Set(eligible().filter(api.marked).map(g => g.id));
    for (const input of sessions.querySelectorAll('input')) input.checked = ids.has(input.value);
  };
  $('parking-save').onclick = () => {
    const selected = checked(sessions);
    if (!selected.length) return api.status('Choose at least one session to park.');
    const live = eligible().filter(g => selected.includes(g.id));
    if (live.length !== selected.length) return api.status('Sessions changed. Check your choices again.');
    const counts = new Map();
    for (const g of live) counts.set(app(g), (counts.get(app(g)) ?? 0) + 1);
    if (!write(checkpointKey, [...counts], api.status)) return;
    showCheckpoint([...counts]);
    refresh();
    $('parking-steps').querySelector('input').focus();
    api.status('Checkpoint saved. No sessions were stopped.');
  };
  $('parking-clear').onclick = () => {
    if (!write(checkpointKey, null, api.status)) return;
    for (const input of sessions.querySelectorAll('input:checked')) input.checked = false;
    showCheckpoint(null);
    api.status('Checkpoint cleared.');
  };
  showCheckpoint(checkpoint);
  selectProfile();
  return refresh;
}
