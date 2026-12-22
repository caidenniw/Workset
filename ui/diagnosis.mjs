// At most one observation per second. Skip long gaps instead of counting idle time as evidence.
export function assess(samples, durationMs = 60000) {
  const total = samples.length;
  const timed = Number.isFinite(durationMs) && durationMs > 0 && total >= .75 * durationMs / 1000 &&
    samples.at(-1).t - samples[0].t >= durationMs && samples.every((s,i) => Number.isFinite(s.t) &&
      (!i || (s.t > samples[i-1].t && s.t - samples[i-1].t <= 3000)));
  const findings = [], coverage = [], spikes = [];
  function check(key, threshold, advice, match) {
    const values = samples.map(s=>s[key]).filter(Number.isFinite);
    const valid = values.length, insufficient = !valid || valid < .75 * total;
    coverage.push({key,valid,total,insufficient});
    if (insufficient) return null;
    const count = values.filter(match).length;
    if (count >= .75 * total) findings.push({key,threshold,count,advice});
    else if (count) spikes.push({key,count,threshold});
    return values;
  }
  const free = check('free','Available RAM below 10%', 'Review large working sets. Check paging before blaming RAM.', v => v < 10);
  const commit = check('commit','Commit at or above 90%', 'Save work before starting another job. Review memory-heavy workloads.', v => v >= 90);
  const cpu = check('cpu','CPU at or above 90%', 'Sort by CPU and check builds or encoders before starting a stream.', v => v >= 90);
  check('gpu','GPU at or above 95%', 'Compare the same scene with an FPS cap before streaming.', v => v >= 95);
  check('vram','VRAM at or above 90%', 'Compare a lower texture setting. Allocation alone does not prove stutter.', v => v >= 90);
  check('latency','Disk transfers averaging at least 30 ms', 'Check file transfers and drive health before launching another build.', v => v >= 30);
  check('pages','At least 100 pages read per second', 'Compare free RAM and disk activity. File-backed reads also count.', v => v >= 100);
  if (!timed || !free || !cpu) return {complete:false,coverage,spikes:[]};
  return {complete:true,findings,coverage,spikes,commit:commit ? Math.max(...commit) : null,
    minimum:Math.min(...free),cpu:cpu.reduce((n,v)=>n+v,0)/cpu.length};
}
