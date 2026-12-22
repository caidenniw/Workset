// Observed resource changes only. A quiet group may still have work in progress.
export function insights(groups, t, previous) {
  const history = new Map(), activity = new Map();
  const helpers = new Map(), projects = new Map();
  for (const g of groups) {
    const {id,cpu,memory,project} = g;
    const old = previous?.history.get(id) ?? [];
    const gap = t - old.at(-1)?.t;
    const continuous = gap > 0 && gap <= 10000;
    const samples = continuous ? old.filter(s => t - s.t <= 60000) : [];
    const valid = Number.isFinite(cpu) && Number.isFinite(memory);
    if (valid) samples.push({t,cpu,memory});
    else samples.length = 0;
    history.set(id,samples);
    const durationMs = continuous && valid ? Math.min(60000, previous.activity.get(id).durationMs + gap) : 0;
    const peakCpu = valid ? Math.max(...samples.map(s=>s.cpu)) : null;
    const ram = samples.map(s=>s.memory);
    const memoryRange = valid ? Math.max(...ram) - Math.min(...ram) : null;
    const status = peakCpu >= 1 || memoryRange >= 8 * 1024 ** 2 ? 'active' : durationMs === 60000 ? 'low' : 'insufficient';
    activity.set(id,{status,peakCpu,memoryRange,durationMs});

    for (const label of new Set(g.members.map(p=>p.mcp))) {
      if (!label || label === 'MCP server') continue;
      if (!helpers.has(label)) helpers.set(label,{label,owners:[]});
      helpers.get(label).owners.push(g);
    }
    if (!project) continue;
    if (!projects.has(project)) projects.set(project,{project,groups:[],memory:0,cpu:0,count:0});
    const total = projects.get(project);
    total.groups.push(g);
    total.count += g.count;
    total.memory += memory;
    total.cpu = total.cpu === null || !Number.isFinite(cpu) ? null : total.cpu + cpu;
  }
  const repeated = [...helpers.values()].filter(h=>h.owners.length > 1);
  return {history,activity,repeated,projects:[...projects.values()]};
}
