#!/usr/bin/env node
import readline from 'node:readline';
readline.createInterface({input:process.stdin}).on('line', line => {
 const m=JSON.parse(line); if (!m.id) return;
 let result={};
 if(m.method==='thread/resume') result={thread:{status:{type:process.env.AUDIT_ACTIVE==='1'?'active':'idle'}}};
 else if(m.method==='thread/fork') {
  if(m.params.beforeTurnId!=='turn-2' || m.params.deferGoalContinuation!==true) throw Error('bad fork boundary');
  result={thread:{id:'fork-test'}};
 } else if(m.method==='thread/revert') { if(m.params.beforeTurnId!=='turn-2') throw Error('bad revert boundary'); result={thread:{id:'source-test'}}; }
 else if(m.method==='thread/turns/list') result={data:[{id:'turn-2',status:'completed'}],nextCursor:'older'};
 console.log(JSON.stringify({id:m.id,result}));
});
