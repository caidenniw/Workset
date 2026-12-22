import { assess } from './diagnosis.mjs';
import { insights } from './insights.mjs';
import { mountDeep } from './deep.mjs';
let activity, previousRun;
import { record, draw } from './performance.mjs';
import { mountProfiles } from './profiles.mjs';
const $ = id => document.getElementById(id);
const invoke = window.__TAURI__?.core.invoke;
const choices = new Map();
const expanded = new Set();
const modes = document.querySelectorAll('.modes button');
let mode = 'Manual';
let groups = [];
let available, baseline, current;
let busy = false;
let stale = true;
let pending = [];
let paused = false;
let sortKey = 'memory', descending = true;
const grid = document.querySelector('.grid');
const headers = document.querySelectorAll('[data-sort]');

function compareRows(a, b) {
  const x = a[sortKey], y = b[sortKey];
  if (x == null || y == null) return Number(x == null) - Number(y == null);
  const order = sortKey === 'name' ? x.localeCompare(y) : x - y;
  return (descending ? -order : order) || a.pid - b.pid;
}
for (const header of headers) header.onclick = () => {
  const key = header.dataset.sort;
  descending = sortKey === key ? !descending : key !== 'name';
  sortKey = key;
  for (const item of headers) item.parentElement.removeAttribute('aria-sort');
  header.parentElement.setAttribute('aria-sort', descending ? 'descending' : 'ascending');
  grid.scrollTop = 0;
  render();
};

function setTheme(dark) {
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  $('theme').ariaPressed = String(dark);
  $('theme').title = dark ? 'Switch to light mode' : 'Switch to dark mode';
}
try { setTheme(localStorage.getItem('theme') === 'dark'); } catch { setTheme(false); }
$('theme').onclick = () => {
  setTheme(document.documentElement.dataset.theme !== 'dark');
  try { localStorage.setItem('theme', document.documentElement.dataset.theme); } catch { /* Session only */ }
};
$('pause').onclick = () => {
  if (busy) return;
  paused = !paused;
  $('pause').ariaPressed = String(paused);
  $('pause').title = paused ? 'Resume updates' : 'Pause updates';
  $('pause').querySelector('path').setAttribute('d', paused ? 'M7 4v16l12-8Z' : 'M8 5v14M16 5v14');
  $('refresh').disabled = paused;
  if (paused) {
    activity = null;
    if (observations) recording(0);
    clearTimeout(timer);
    $('stamp').textContent = 'Paused · Resume to review';
    summarize();
  } else sample();
};
document.addEventListener('keydown', event => {
  if (document.querySelector('dialog[open]')) return;
  if (event.ctrlKey && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    $('commands').click();
  } else if (event.ctrlKey && event.key.toLowerCase() === 'f') {
    navigate('workloads');
    event.preventDefault();
    $('search').focus();
    $('search').select();
  } else if (event.key === 'Escape' && event.target === $('search')) {
    $('search').value = '';
    render();
  }
});

function size(n) {
  const unit = Math.min(4, Math.floor(Math.log2(Math.max(1, n)) / 10));
  return `${(n / 1024 ** unit).toFixed(unit >= 3 ? 2 : 0)} ${['B','KiB','MiB','GiB','TiB'][unit]}`;
}
const percent = n => n == null ? '—' : `${n.toFixed(1)}%`;
const duration = s => s < 60 ? `${Math.floor(s)}s` : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h ${Math.floor(s / 60) % 60}m`;
const locked = new Set();
const known = g => !g.id.endsWith(':0') && ['Browser','Development','Agent','Streaming'].includes(g.kind);
const protectedGroup = g => locked.has(g.id) || !known(g);
let portsAvailable = false;
let observations = null;
let timer;
function schedule() {
  clearTimeout(timer);
  if (!invoke || paused || document.hidden) return;
  timer = setTimeout(() => { if (busy || $('plan').open) schedule(); else sample(); }, observations ? 1000 : 5000);
}
function stopScan(message) {
  observations = null;
  $('diagnose').textContent = 'Diagnose · 60s';
  $('verdict').textContent = message;
  $('evidence').textContent = '';
  $('dismiss').hidden = false;
  schedule();
}
const names = {cpu:'CPU',free:'Available RAM',commit:'Commit',gpu:'GPU',vram:'VRAM',latency:'Disk latency',pages:'Pages input'};
function reportRun({samples,seconds}) {
  const count = samples.length;
  const result = assess(samples,seconds*1000);
  if (!result.complete) {
    stopScan('Diagnosis interrupted. Not enough continuous samples.');
    $('readiness').textContent = 'Insufficient data. Repeat the recording.';
    return;
  }
  const missing = result.coverage.filter(c=>c.insufficient).map(c=>`${names[c.key]} ${c.valid}/${count}`);
  const issues = result.findings.map(f=>names[f.key]);
  const verdict = issues.length ? `Sustained pressure detected: ${issues.join(', ')}` :
    missing.length ? 'Incomplete sensor coverage' : 'No sustained pressure in measured counters';
  stopScan(verdict);
  const summary = `${count} samples · Average CPU ${percent(result.cpu)} · Lowest free RAM ${percent(result.minimum)} · Peak commit ${percent(result.commit)}`;
  const lines = result.findings.map(f=>`${f.threshold} in ${f.count}/${count} samples. ${f.advice}`);
  if (missing.length) lines.push(`Insufficient data: ${missing.join(', ')}.`);
  if (result.spikes.length) lines.push('Intermittent: '+result.spikes.map(f=>`${f.threshold} (${f.count}/${count})`).join('; '));
  $('evidence').textContent = summary;
  for (const line of lines) {
    const detail = document.createElement('p');
    detail.textContent = line;
    $('evidence').append(detail);
  }
  $('readiness').textContent = `Last ${seconds}s recording · ${new Date().toLocaleTimeString()} · ${verdict}. ${summary}. ${lines.join(' ')}`;
  $('comparison').textContent = previousRun?.seconds === seconds ?
    `Previous ${seconds}s run: average CPU ${percent(previousRun.cpu)}, lowest free RAM ${percent(previousRun.minimum)}, peak commit ${percent(previousRun.commit)}. Compare under similar load; differences are not attributed savings.` : 'Repeat the same duration to compare two recordings.';
  previousRun = {...result,seconds};
}
async function recording(seconds) {
  if (busy || (seconds && (paused || stale || observations))) return;
  busy = true;
  $('pause').disabled = true;
  clearTimeout(timer);
  summarize();
  try {
    if (!seconds) {
      await invoke('stop_recording');
      stopScan(paused ? 'Diagnosis interrupted by pause. Run again.' : 'Diagnosis stopped. No conclusion.');
      return;
    }
    await invoke('start_recording',{seconds});
    observations = seconds;
    $('diagnose').textContent = 'Stop diagnosis';
    $('verdict').textContent = `Recording · 0 / ${seconds}s`;
    $('evidence').textContent = 'Workset can be minimized. Keep it open until recording finishes.';
    $('dismiss').hidden = true;
    $('report').hidden = false;
  } catch {
    $('error').textContent = seconds ? 'Could not start the recorder. Check for an active recording.' : 'Unable to stop. Resume and retry.';
  } finally {
    busy = false;
    $('pause').disabled = false;
    summarize();
    schedule();
  }
}
$('diagnose').onclick = () => recording(observations ? 0 : 60);
$('dismiss').onclick = () => { $('report').hidden = true; $('diagnose').focus(); };
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    activity = null;
    clearTimeout(timer);
  } else if (!paused && !busy && !$('plan').open) sample();
  else schedule();
});
// Only browser windows can be sent a normal close request. Rust revalidates each one.
const canRequest = g => g.kind === 'Browser' && g.closable === true;
function marked(g) {
  if (protectedGroup(g)) return false;
  return choices.get(g.id) ?? (mode !== 'Manual' &&
    (['Development','Agent'].includes(g.kind) || (mode === 'Gaming' && g.kind === 'Browser')));
}

function summarize() {
  const selected = groups.filter(marked);
  const count = selected.filter(canRequest).length;
  $('summary').textContent = selected.length ? `${selected.length} for review · ${count} close request${count === 1 ? '' : 's'} · ${selected.length - count} manual` : 'No sessions marked';
  $('review').disabled = paused || stale || busy || !!observations || !selected.length;
  $('runScan').disabled = $('diagnose').disabled = paused || stale || busy;
  $('duration').disabled = !!observations || busy;
  text($('runScan'), observations ? 'View diagnosis' : 'Record');
  $('refresh').disabled = paused || busy || !!observations;
  $('reset').disabled = !choices.size;
}

const cache = new Map();
const instances = new Map();
let projectMenu = '';
function prepare(data) {
  portsAvailable = data.ports_available === true;
  instances.clear();
  const projects = new Map();
  for (const g of data.groups) if (g.project) projects.set(g.project, (projects.get(g.project) ?? 0) + 1);
  const filter = $('kind').value;
  if (filter.startsWith('project:') && !projects.has(filter.slice(8))) projects.set(filter.slice(8), 0);
  const menu = [...projects].sort(([a],[b])=>a.localeCompare(b));
  const key = JSON.stringify(menu);
  if (key !== projectMenu) {
    $('projects').replaceChildren(...menu.map(([name,count])=>new Option(`${name} (${count})`, `project:${name}`)));
    $('kind').value = filter;
    projectMenu = key;
  }
  for (const g of data.groups) {
    g.ports = [...new Set(g.members.flatMap(p => p.ports ?? []))];
    g.helpers = [...new Set(g.members.map(p => p.mcp).filter(Boolean))];
    for (const label of g.helpers) instances.set(label, (instances.get(label) ?? 0) + 1);
    g.search = [g.name,g.project,g.pid,...g.helpers,...g.members.map(p=>`${p.name} ${p.pid}`),...g.ports.map(p=>`:${p}`)].join(' ').toLowerCase();
  }
}
function matches(g, kind) {
  if (kind.startsWith('project:')) return g.project === kind.slice(8);
  switch (kind) {
    case 'ports': return g.ports.length > 0;
    case 'mcp': return g.helpers.length > 0;
    case 'repeated': return g.helpers.some(label => label !== 'MCP server' && instances.get(label) > 1);
    case 'projects': return !!g.project;
    case 'detached': return g.detached;
    case 'protected': return protectedGroup(g);
    default: return !kind || kind === g.kind;
  }
}
function text(el, value) { if (el.textContent !== value) el.textContent = value; }
function createRow(id) {
  const copy = $('session').content.cloneNode(true);
  const [row, details] = copy.children;
  const [expand,keep,review] = copy.querySelectorAll('button');
  row.dataset.id = id;
  const bar = document.createElement('meter');
  bar.setAttribute('aria-hidden','true');
  bar.title = 'Relative to the largest session';
  const amount = document.createElement('span');
  row.cells[4].append(amount,bar);
  expand.onclick = () => {
    if (!expanded.delete(id)) expanded.add(id);
    render();
  };
  for (const button of [keep,review]) button.onclick = () => {
    choices.set(id, button === review);
    render();
  };
  return {row,details,expand,keep,review,bar,amount};
}
function render(live = false) {
  const query = $('search').value.trim().toLowerCase();
  const only = $('only').ariaPressed === 'true';
  const focus = document.activeElement;
  const kind = $('kind').value;
  const peak = Math.max(1, ...groups.map(g => g.memory));
  const body = $('rows');
  const stable = live && cache.size && (grid.matches(':hover') || grid.contains(focus) || expanded.size);
  const visible = groups.filter(g => (!only || marked(g)) && matches(g, kind) && g.search.includes(query));
  if (stable) {
    const order = new Map([...body.querySelectorAll('[data-id]')].map((r,i)=>[r.dataset.id,i]));
    visible.sort((a,b)=>(order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity));
  } else visible.sort(compareRows);
  const ids = new Set(visible.map(g=>g.id));
  for (const [id,entry] of cache) if (!ids.has(id)) {
    entry.row.remove(); entry.details.remove(); cache.delete(id);
  }
  let next = body.firstElementChild;
  for (const g of visible) {
    if (!cache.has(g.id)) cache.set(g.id,createRow(g.id));
    const entry = cache.get(g.id);
    const {row,details,expand,keep,review,bar,amount} = entry;
    if (row !== next) {
      body.insertBefore(row,next);
      body.insertBefore(details,next);
    }
    next = details.nextElementSibling;
    row.dataset.kind = g.kind;
    const name = g.project ? `${g.name} · ${g.project}` : g.name;
    text(row.querySelector('bdi'), name);
    expand.title = name;
    const meta = [`PID ${g.pid}`, `${g.count} ${g.count === 1 ? 'process' : 'processes'}`];
    if (g.ports.length) meta.push(`:${g.ports[0]}${g.ports.length > 1 ? ` +${g.ports.length-1}` : ''}`);
    if (g.helpers.length) meta.push(`${g.helpers.length} MCP`);
    const info = row.querySelector('small');
    text(info, meta.join(' · '));
    info.title = info.textContent;
    text(row.cells[1],g.kind);
    text(row.cells[2],duration(g.age));
    text(row.cells[3],percent(g.cpu));
    text(amount,size(g.memory));
    bar.max = peak;
    bar.value = g.memory;
    row.querySelector('.choice').hidden = protectedGroup(g);
    row.querySelector('.lock').hidden = !protectedGroup(g);
    function toggleDetails() {
      const open = expanded.has(g.id);
      expand.ariaExpanded = String(open);
      details.hidden = !open;
      if (!open) return;
      const note = protectedGroup(g) ? 'Protected. Workset will not close this group.' : canRequest(g) ? 'Eligible for a close request after confirmation.' : `Manual only. Verify PID ${g.pid} in the original terminal or app. Save your work and stop it there.`;
      const panel = details.cells[0];
      if (!panel.firstChild) {
        const top = document.createElement('div');
        const hint = document.createElement('span');
        top.append(hint);
        if (known(g)) {
          const protect = document.createElement('button');
          protect.onclick = () => {
            if (!locked.delete(g.id)) locked.add(g.id);
            choices.set(g.id,false);
            render();
          };
          top.append(protect);
        }
        panel.append(top,document.createElement('p'),document.createElement('ul'));
      }
      const [top,context,list] = panel.children;
      text(top.firstChild,note);
      if (top.children[1]) text(top.children[1],locked.has(g.id) ? 'Remove protection' : 'Protect session');
      const facts = [];
      if (g.project) facts.push(`Project hint: ${g.project}.`);
      if (g.detached) facts.push('Original parent not found. This may be intentional.');
      if (!portsAvailable) facts.push('TCP data unavailable.');
      for (const label of g.helpers) if (label !== 'MCP server' && instances.get(label) > 1) facts.push(`${label} appears in ${instances.get(label)} sessions. Check each before stopping.`);
      text(context,facts.join(' '));
      const signature = JSON.stringify(g.members.map(p=>[p.pid,p.parent,p.name,p.ports,p.mcp]));
      if (signature === entry.signature) {
        g.members.forEach((p,i)=>text(list.children[i].lastChild,size(p.memory)));
        return;
      }
      entry.signature = signature;
      const contents = document.createDocumentFragment();
      for (const p of g.members) {
        const item = document.createElement('li');
        const label = document.createElement('bdi');
        label.textContent = p.name + (p.mcp ? ` · ${p.mcp}` : '');
        const pid = document.createElement('span');
        pid.textContent = `PID ${p.pid}${p.parent ? ` · parent ${p.parent}` : ''}`;
        const ports = document.createElement('div');
        for (const port of p.ports ?? []) {
          const copy = document.createElement('button');
          copy.textContent = `:${port}`;
          copy.title = `Copy localhost:${port} (TCP only, protocol unknown)`;
          copy.onclick = async () => {
            try { await navigator.clipboard.writeText(`localhost:${port}`); copy.textContent = `Copied :${port}`; }
            catch { copy.textContent = `localhost:${port}`; copy.classList.add('selectable'); }
          };
          ports.append(copy);
        }
        const memory = document.createElement('bdi');
        memory.textContent = size(p.memory);
        item.append(label,pid,ports,memory);
        contents.append(item);
      }
      list.replaceChildren(contents);
    }
    toggleDetails();
    for (const button of [keep, review]) {
      button.ariaPressed = String(marked(g) === (button === review));
      button.ariaLabel = `${button.textContent} ${g.name}, PID ${g.pid}`;
    }
  }
  if (focus.isConnected && document.activeElement !== focus) focus.focus({preventScroll:true});
  $('empty').hidden = !!visible.length;
  $('empty').textContent = kind === 'ports' && !portsAvailable ? 'TCP listener data unavailable. Refresh to retry.' : groups.length ? 'No matches. Check your search and filters.' : 'No sessions found.';
  text($('total'), String(visible.length === groups.length ? visible.length : `${visible.length} of ${groups.length}`));
  summarize();
}

function valid(data) {
  const number = n => Number.isFinite(n) && n >= 0;
  const process = p => Number.isSafeInteger(p.pid) && p.pid >= 0 && typeof p.name === 'string' && number(p.memory);
  return number(data.total) && data.total > 0 && number(data.available) && data.available <= data.total &&
    (data.cpu === null || number(data.cpu)) && Array.isArray(data.groups) &&
    data.groups.every(g => process(g) && typeof g.id === 'string' && g.id && number(g.age) && number(g.count) &&
      (g.cpu === null || number(g.cpu)) && Array.isArray(g.members) && g.members.every(process)) &&
    new Set(data.groups.map(g => g.id)).size === data.groups.length;
}

async function sample(compare = false) {
  if (paused || busy || $('plan').open) return;
  busy = true;
  $('pause').disabled = true;
  summarize();
  $('refresh').disabled = true;
  try {
    const data = await invoke('snapshot');
    if (!valid(data)) throw new Error('Invalid snapshot');
    const ids = new Set(data.groups.map(g => g.id));
    for (const id of [...choices.keys(), ...expanded, ...locked]) {
      if (!ids.has(id)) { choices.delete(id); expanded.delete(id); locked.delete(id); }
    }
    prepare(data);
    groups = data.groups;
    record(data);
    activity = insights(groups,performance.now(),activity);
    if (observations) {
      const state = await invoke('recording_status');
      if (state.active) $('verdict').textContent = `Recording · ${Math.floor(state.elapsed/1000)} / ${state.seconds}s`;
      else reportRun(state);
    }
    if (!$('profiles').hidden) updateProfiles();
    if (!$('optimize').hidden) suggest();
    $('commit').textContent = `Commit ${percent(data.commit)}`;
    available = data.available;
    $('cpu').textContent = percent(data.cpu);
    $('load').hidden = data.cpu === null;
    $('load').value = data.cpu ?? 0;
    $('ram').textContent = `${size(data.total - available)} / ${size(data.total)}`;
    $('usage').hidden = false;
    $('usage').value = 100 * (1 - available / data.total);
    $('available').textContent = size(available);
    current = {available, cpu:data.cpu, count:groups.length};
    if (compare && baseline != null) {
      const diff = available - baseline.available;
      $('delta').textContent = `Free RAM ${size(baseline.available)} to ${size(available)} (${diff < 0 ? '−' : '+'}${size(Math.abs(diff))}) · CPU ${percent(baseline.cpu)} to ${percent(data.cpu)} · Groups ${baseline.count} to ${current.count}`;
    }
    if (compare || baseline == null) baseline = current;
    $('stamp').textContent = `Updated ${new Date().toLocaleTimeString()} · Every ${observations ? 1 : 5}s`;
    $('error').textContent = '';
    stale = false;
    render(!compare);
  } catch {
    activity = null;
    stale = true;
    $('stamp').textContent = 'Unavailable';
    $('error').textContent = invoke ? 'Snapshot failed. Data may be stale. Refresh to retry.' : 'Open Workset in its desktop app to read running sessions.';
    if (available == null) $('empty').hidden = true;
  } finally {
    busy = false;
    $('pause').disabled = false;
    $('refresh').disabled = false;
    summarize();
    schedule();
  }
}

for (const button of modes) button.onclick = () => {
  mode = button.textContent.trim();
  for (const item of modes) item.ariaPressed = String(item === button);
  $('hint').textContent = mode === 'Manual' ? 'Mark sessions for review. Nothing closes automatically.' :
    `Review agents and development tools${mode === 'Gaming' ? ', plus browsers' : ''}. Your choices override suggestions.`;
  render();
};
$('reset').onclick = () => { choices.clear(); render(); };
$('search').oninput = $('kind').onchange = render;
$('only').onclick = () => {
  $('only').ariaPressed = String($('only').ariaPressed !== 'true');
  render();
};
$('refresh').onclick = () => sample(true);
$('review').onclick = () => {
  if (paused || stale || busy) return;
  const selected = groups.filter(marked);
  const visibleIds = new Set([...$('rows').querySelectorAll('[data-id]')].map(row => row.dataset.id));
  const hidden = selected.filter(g => !visibleIds.has(g.id)).length;
  pending = selected.filter(canRequest);
  $('targets').replaceChildren(...selected.map(g => {
    const item = document.createElement('li');
    item.textContent = `${canRequest(g) ? 'Request close' : 'Manual'} · ${g.name} · PID ${g.pid}`;
    return item;
  }));
  $('browser').hidden = !selected.some(g => g.kind === 'Browser');
  $('manual').hidden = pending.length === selected.length;
  $('risk').textContent = pending.length ? 'Save your work first. Apps may close immediately or prompt you. Unsaved changes could be lost.' : 'These sessions need manual attention. Workset won’t close them.';
  if (hidden) $('risk').prepend(`${hidden} hidden by your filters. This plan includes all marked sessions. `);
  $('request').hidden = !pending.length;
  $('request').textContent = `Request close (${pending.length})`;
  $('plan').showModal();
};
$('plan').onclose = async () => {
  const confirmed = $('plan').returnValue === 'request';
  $('plan').returnValue = '';
  if (!confirmed || busy || stale || !pending.length || $('request').hidden) return;
  if (!pending.every(g => groups.includes(g) && marked(g) && canRequest(g))) {
    $('error').textContent = 'Session choices changed. Review the plan again.';
    return;
  }
  busy = true;
  $('refresh').disabled = true;
  summarize();
  baseline = current;
  $('delta').textContent = 'Sending close requests…';
  const results = [];
  for (const g of pending) {
    if (!marked(g)) {
      results.push(`${g.name}: kept. No request sent.`);
      continue;
    }
    try {
      const message = await invoke('request_close', {id:g.id});
      results.push(`${g.name}: ${message}`);
    } catch (error) {
      results.push(`${g.name}: request failed (${String(error)})`);
    }
  }
  $('delta').textContent = 'Refresh to compare available RAM.';
  $('title').textContent = 'Request results';
  $('targets').replaceChildren(...results.map(text => {
    const item = document.createElement('li');
    item.textContent = text;
    return item;
  }));
  $('request').hidden = $('browser').hidden = $('manual').hidden = true;
  $('risk').textContent = 'Check for save prompts, then refresh to measure the change in available RAM.';
  $('plan').showModal();
  $('plan').addEventListener('close', () => { $('title').textContent = 'Review plan'; }, {once:true});
  busy = false;
  $('refresh').disabled = false;
  summarize();
};

const views = [...document.querySelectorAll('[data-view]')];
function navigate(view) {
  for (const button of views) {
    const active = button.dataset.view === view;
    $(button.dataset.view).hidden = !active;
    if (active) button.setAttribute('aria-current','page');
    else button.removeAttribute('aria-current');
  }
  document.querySelector('footer').hidden = view === 'deep';
  if (view === 'performance') draw();
  if (view === 'optimize') suggest();
  if (view === 'profiles') updateProfiles();
}
for (const button of views) button.onclick = () => navigate(button.dataset.view);
$('runScan').onclick = () => { navigate('workloads'); if (!observations) recording(Number($('duration').value)); };
function inspect(kind, key) {
  navigate('workloads');
  $('search').value = '';
  $('only').ariaPressed = 'false';
  $('kind').value = kind;
  if (key) {
    sortKey = '';
    document.querySelector(`[data-sort="${key}"]`).click();
  } else render();
  grid.scrollTop = 0;
  grid.focus();
}
function suggest() {
  const target = $('suggestions');
  const details = $('activity');
  const lines = [];
  if (activity && !paused) {
    for (const {project,groups,memory} of activity.projects) lines.push(`${project} · ${groups.length} groups · ${size(memory)} working sets`);
    for (const {label,owners} of activity.repeated) lines.push(`${label} · ${owners.map(g=>`${g.name} (${g.pid})`).join(', ')}`);
    for (const g of groups.filter(g=>['Agent','Development'].includes(g.kind))) {
      const status = activity.activity.get(g.id)?.status;
      lines.push(`${g.name} · PID ${g.pid} · ${status==='low'?'Low observed activity':status==='active'?'Activity observed':'Insufficient history'}`);
    }
  }
  lines.unshift('Low activity: CPU below 1% and working set range below 8 MiB for 60s. Waiting jobs may still be important. Project names can overlap.');
  details.replaceChildren(...lines.map(line=>{ const p=document.createElement('p'); p.textContent=line; return p; }));
  const cards = [
    ['Repeated MCP helpers','repeated','Multiple instances may be intentional. Compare the agent sessions before stopping either.'],
    ['Missing parent processes','detached','A launcher may have exited normally. Check detached servers in their original terminals.'],
    ['Local TCP listeners','ports','Check whether your local servers are still needed before gaming.'],
    ['Development tools','Development','Save work and stop only completed builds or idle servers you recognize.'],
    ['AI sessions','Agent','Protect jobs that are waiting for input or still running.']
  ];
  for (const [label,kind,advice] of cards) {
    const eligible = groups.filter(g => !protectedGroup(g) && matches(g,kind));
    let item = target.querySelector(`[data-kind="${kind}"]`);
    if (!item) {
      item = document.createElement('section');
      item.dataset.kind = kind;
      const title = document.createElement('h2');
      const detail = document.createElement('p');
      detail.textContent = advice;
      const button = document.createElement('button');
      button.textContent = 'Inspect';
      button.ariaLabel = `Inspect ${label}`;
      button.onclick = () => inspect(kind,'memory');
      item.append(title,detail,button);
      target.append(item);
    }
    item.hidden = !eligible.length;
    const names = kind === 'repeated' ? [...instances].filter(([name,n])=>n>1 && name !== 'MCP server').map(([name])=>name) : [];
    text(item.firstChild,`${label} (${eligible.length})${names.length ? ` · ${names.join(', ')}`:''}`);
  }
  let note = $('suggestionNote');
  if (!note) { note = document.createElement('p'); note.id = 'suggestionNote'; target.append(note); }
  text(note, target.querySelector('section:not([hidden])') ? 'Categories can overlap. Inspect includes protected workloads for context.' : 'No unprotected candidates in the tracked categories.');
}
const updateProfiles = mountProfiles($('profiles'), {
  groups:()=>groups, marked, protected:protectedGroup,
  apply(ids) {
    if (busy || stale || paused || observations) { $('delta').textContent = 'Resume sampling and finish diagnosis before applying a profile.'; return false; }
    const selected = new Set(ids);
    modes[0].click();
    choices.clear();
    for (const group of groups) if (!protectedGroup(group)) choices.set(group.id,selected.has(group.id));
    inspect('');
    return true;
  },
  status(message) { $('delta').textContent = message; }
});
let scannedBrowsers = new Set();
mountDeep($('deep'), {
  groups:()=>groups, protected:protectedGroup,
  async scan() {
    scannedBrowsers.clear();
    const snapshot = groups.filter(g=>canRequest(g) && !protectedGroup(g));
    const inventory = await invoke('inspect_background');
    if (inventory.services_available) {
      const safe = new Set(inventory.items.filter(i=>i.own && i.visible && !i.services.length).map(i=>i.pid));
      scannedBrowsers = new Set(snapshot.filter(g=>safe.has(g.pid)).map(g=>g.id));
    }
    return inventory;
  },
  review(ids) {
    const selected = new Set(ids);
    if (!selected.size || busy || stale || paused || observations || $('plan').open) return false;
    const eligible = groups.filter(g=>selected.has(g.id) && scannedBrowsers.has(g.id) && canRequest(g) && !protectedGroup(g));
    if (eligible.length !== selected.size) return false;
    modes[0].click();
    choices.clear();
    for (const g of eligible) choices.set(g.id,true);
    inspect('');
    $('review').click();
    return true;
  }
});
const commands = [
  ...views.map(button=>[button.textContent,()=>button.click()]),
  ['Review MCP helpers',()=>inspect('mcp')], ['Inspect TCP listeners',()=>inspect('ports')],
  ['Largest working sets',()=>inspect('','memory')], ['Highest CPU',()=>inspect('','cpu')],
  ['Switch theme',()=>$('theme').click()]
];
function filterCommands() {
  const query = $('commandQuery').value.toLowerCase().trim();
  const matches = commands.filter(([name])=>name.toLowerCase().includes(query));
  $('commandList').replaceChildren(...matches.map(([label,action])=>{
    const button = document.createElement('button');
    button.textContent = label;
    button.onclick = () => { $('palette').close(); action(); };
    return button;
  }));
  if (!matches.length) $('commandList').textContent = 'No matching commands.';
}
$('commands').onclick = () => { $('commandQuery').value = ''; filterCommands(); $('palette').showModal(); };
$('commandQuery').oninput = filterCommands;
$('commandQuery').onkeydown = event => {
  if (event.isComposing) return;
  const first = $('commandList').querySelector('button');
  if (event.key === 'Enter') { event.preventDefault(); first?.click(); }
  if (event.key === 'ArrowDown') first?.focus();
};
sample();
