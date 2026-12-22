import assert from 'node:assert/strict';
import { insights } from '../ui/insights.mjs';

const MiB = 1024 ** 2;
const a = {id:'a', project:'demo', count:3, memory:50*MiB, cpu:0.5,
  members:[{mcp:'tools'}, {mcp:'tools'}, {mcp:'MCP server'}]};
const b = {...a, id:'b', count:2, members:[{mcp:'tools'}, {mcp:'MCP server'}]};
const c = {...a, id:'c', project:null, members:[{mcp:'other'}]};
const first = insights([a,b,c], 0);
assert.deepEqual(first.repeated, [{label:'tools',owners:[a,b]}]);
assert.deepEqual(first.projects, [{project:'demo',groups:[a,b],count:5,memory:100*MiB,cpu:1}]);
assert.equal(insights([a,{...b,cpu:null}],0).projects[0].cpu,null);

const status = view => view.activity.get('a').status;
let view = first;
for (let t=5000; t<60000; t+=5000) view = insights([a],t,view);
assert.equal(status(view),'insufficient');
const full = insights([a],60001,view);
assert.deepEqual(full.activity.get('a'), {status:'low',peakCpu:0.5,memoryRange:0,durationMs:60000});
assert.equal(status(first),'insufficient');
assert.equal(full.history.size,1);
assert.equal(status(insights([a],80000,full)),'insufficient');
assert.equal(status(insights([{...a,cpu:null}],65000,full)),'insufficient');
assert.equal(status(insights([a],65000,insights([],62000,full))),'insufficient');
for (const spike of [{cpu:1},{memory:42*MiB}]) {
  let next = insights([{...a,...spike}],60000,view);
  for (let t=65000; t<=120000; t+=5000) next = insights([a],t,next);
  assert.equal(status(next),'active');
  assert.equal(status(insights([a],125000,next)),'low');
}
console.log('PASS: rolling activity, gaps, missing CPU, distinct MCP owners and project totals');
