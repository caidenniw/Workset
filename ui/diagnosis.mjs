// At most one observation per second. Skip long gaps instead of counting idle time as evidence.
export function assess(samples) {
  const complete = samples.length >= 45 && samples.at(-1).t - samples[0].t >= 60000 &&
    samples.every((s,i) => Number.isFinite(s.cpu) && Number.isFinite(s.free) &&
      (!i || (s.t > samples[i-1].t && s.t - samples[i-1].t <= 3000)));
  if (!complete) return {complete:false};
  const findings = [];
  const commit = samples.every(s => Number.isFinite(s.commit)) ? Math.max(...samples.map(s=>s.commit)) : null;
  function check(key, threshold, advice, match) {
    const count = samples.filter(s => Number.isFinite(s[key]) && match(s[key])).length;
    if (count >= .75 * samples.length) findings.push({key,threshold,count,advice});
  }
  check('free','Available RAM below 10%', 'Review large working sets. Check paging before blaming RAM.', v => v < 10);
  if (commit !== null) check('commit','Commit at or above 90%', 'Save work before starting another job. Review memory-heavy workloads.', v => v >= 90);
  check('cpu','CPU at or above 90%', 'Sort by CPU and check builds or encoders before starting a stream.', v => v >= 90);
  check('gpu','GPU at or above 95%', 'Compare the same scene with an FPS cap before streaming.', v => v >= 95);
  check('vram','VRAM at or above 90%', 'Compare a lower texture setting. Allocation alone does not prove stutter.', v => v >= 90);
  check('latency','Disk transfers averaging at least 30 ms', 'Check file transfers and drive health before launching another build.', v => v >= 30);
  check('pages','At least 100 pages read per second', 'Compare free RAM and disk activity. File-backed reads also count.', v => v >= 100);
  return {complete,findings,commit,minimum:Math.min(...samples.map(s=>s.free)),
    cpu:samples.reduce((n,s)=>n+s.cpu,0)/samples.length};
}
