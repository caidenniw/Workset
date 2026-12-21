const $ = id => document.getElementById(id);
const metrics = {
  cpu: ['CPU', '%'], free: ['Available RAM', '%'], commit: ['Commit', '%'],
  gpu: ['GPU', '%'], vram: ['VRAM', '%'], encoder: ['Video encoder', '%'],
  gpuTemp: ['GPU temperature', ' °C'], cpuTemp: ['CPU package', ' °C'],
  latency: ['Disk latency', ' ms'], throughput: ['Disk transfers', ' MiB/s'], pages: ['Pages input', ' /s']
};
const samples = [];
let inspected = null;
const time = s => new Date(s.at).toLocaleTimeString();
function value(s, key) {
  const unit = metrics[key][1];
  return Number.isFinite(s?.[key]) ? s[key].toFixed(unit === ' °C' ? 0 : 1) + unit : '—';
}
export function record(data) {
  const { gpu = {}, disk = {} } = data;
  const reading = {
    at: Date.now(), cpu:data.cpu, free:100*data.available/data.total, commit:data.commit,
    gpu:gpu.load, encoder:gpu.encoder, gpuTemp:gpu.temp, cpuTemp:disk.cpu_temp,
    vram:gpu.total > 0 && Number.isFinite(gpu.used) ? 100*gpu.used/gpu.total : null,
    used:gpu.used, total:gpu.total, latency:disk.latency, pages:disk.pages,
    throughput:Number.isFinite(disk.throughput) ? disk.throughput/1048576 : null
  };
  if (samples.length && reading.at <= samples.at(-1).at) samples.length = 0;
  samples.push(reading);
  if (samples.length > 120) samples.shift();
  if (!$('performance').hidden) draw();
  return reading;
}
for (const [key,[name]] of Object.entries(metrics)) {
  $('metric').add(new Option(name,key));
  const label = document.createElement('dt'), metric = document.createElement('dd');
  label.textContent = name;
  metric.id = `sensor-${key}`;
  $('measurements').append(label,metric);
}
function set(el, attrs) {
  for (const [key,v] of Object.entries(attrs)) el.setAttribute(key,String(v));
}
function plot() {
  const key = $('metric').value;
  const values = samples.filter(s => Number.isFinite(s[key]));
  const maximum = Math.max(...values.map(s => s[key]),metrics[key][1] === '%' ? 100 : 1);
  const ceiling = metrics[key][1] === '%' ? Math.ceil(maximum) : Math.ceil(maximum*1.1);
  const width = Math.max(1,$('chart').clientWidth), height = Math.max(1,$('chart').clientHeight);
  const start = samples[0]?.at ?? 0, span = Math.max(1,(samples.at(-1)?.at ?? 0)-start);
  const x = s => (s.at-start) / span * width;
  const y = s => height - s[key]/ceiling*height;
  let path = '', previous;
  for (const s of samples) {
    if (!Number.isFinite(s[key])) { previous = null; continue; }
    path += `${previous && s.at-previous.at < 8000 ? 'L':'M'}${x(s)},${y(s)} `;
    previous = s;
  }
  set($('trace'), {d:path});
  $('maxLabel').textContent = ceiling;
  $('since').textContent = samples.length ? `${time(samples[0])} · ${samples.length} readings` : 'No readings yet';
  const chosen = samples.includes(inspected) ? inspected : samples.at(-1);
  $('reading').textContent = chosen ? `${time(chosen)} · ${value(chosen,key)}` : '—';
  set($('cursor'),{x1:chosen ? x(chosen):0, x2:chosen ? x(chosen):0, y1:0, y2:height, visibility:chosen?'visible':'hidden'});
  const hasPoint = Number.isFinite(chosen?.[key]);
  set($('point'),{cx:hasPoint?x(chosen):0,cy:hasPoint?y(chosen):0,visibility:hasPoint?'visible':'hidden'});
}
export function draw() {
  const last = samples.at(-1);
  for (const key of Object.keys(metrics)) {
    let result = value(last,key);
    if (key === 'vram' && Number.isFinite(last?.vram)) result = `${(last.used/2**30).toFixed(1)} / ${(last.total/2**30).toFixed(1)} GiB`;
    $(`sensor-${key}`).textContent = result;
  }
  const key = $('metric').value;
  if (!$('historyTable').hidden) {
    $('quantity').textContent = metrics[key][0];
    $('historyRows').replaceChildren(...samples.slice().reverse().map(s=>{
      const row = document.createElement('tr');
      row.insertCell().textContent = time(s);
      row.insertCell().textContent = value(s,key);
      return row;
    }));
  }
  plot();
}
$('metric').onchange = draw;
$('showTable').onclick = () => {
  const table = $('historyTable').hidden;
  $('historyTable').hidden = !table;
  $('plot').hidden = table;
  $('showTable').ariaPressed = String(table);
  draw();
};
$('clearHistory').onclick = () => { samples.length = 0; inspected = null; draw(); };
$('plot').onpointermove = event => {
  if (!samples.length) return;
  const rect = $('chart').getBoundingClientRect();
  const target = samples[0].at + (event.clientX-rect.left)/rect.width * (samples.at(-1).at-samples[0].at);
  inspected = samples.reduce((a,b)=>Math.abs(b.at-target)<Math.abs(a.at-target)?b:a);
  plot();
};
$('plot').onpointerleave = $('plot').onblur = () => {inspected = null; plot();};
$('plot').onkeydown = event => {
  if (!['ArrowLeft','ArrowRight'].includes(event.key) || !samples.length) return;
  event.preventDefault();
  const index = samples.includes(inspected) ? samples.indexOf(inspected) : samples.length-1;
  inspected = samples[Math.max(0,Math.min(samples.length-1,index+(event.key==='ArrowLeft'?-1:1)))];
  plot();
};
new ResizeObserver(()=>{ if (!$('performance').hidden) plot(); }).observe($('plot'));
$('readObs').onclick = async () => {
  const output = $('obsResult');
  $('readObs').disabled = true;
  output.textContent = 'Checking local OBS summary…';
  try {
    const obs = await window.__TAURI__.core.invoke('inspect_obs');
    const pct = n => Number.isFinite(n) ? `${n.toFixed(1)}%` : '—';
    output.textContent = obs.age == null ? 'No readable OBS log from the past 24 hours. Check the standard OBS Studio log folder.' :
      `Log updated ${Math.floor(obs.age/60)} min ago · Encoder ${obs.encoder || '—'} · Rendering lag ${pct(obs.rendering)} · Encoding lag ${pct(obs.encoding)} · Network drops ${pct(obs.dropped)}. OBS writes lag and drop totals when a stream or recording stops.`;
  } catch { output.textContent = 'Unable to read the OBS summary. Retry after ending a stream.'; }
  finally { $('readObs').disabled = false; output.scrollIntoView({block:'nearest'}); }
};
