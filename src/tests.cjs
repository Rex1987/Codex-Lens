'use strict'
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {DatabaseSync}=require('node:sqlite')
const L=require('./ledger.cjs'),{Refresh}=require('./service.cjs')
const a='00000000-1111-2222-3333-444444444444',b='00000000-1111-2222-3333-555555555555'
const event=(type,payload)=>JSON.stringify({timestamp:'2025-01-01T00:00:00Z',type,payload})+'\n'
const msg=(type,payload)=>event('event_msg',{type,...payload})
const record=(id,t='A',n=100)=>event('token_usage_record',{thread_id:a,turn_id:t,response_id:id,model:'one',usage:{total_tokens:n,input_tokens:n-10,cached_input_tokens:20,output_tokens:10,reasoning_output_tokens:5}})
function count(n){return msg('token_count',{info:{model_context_window:1000,last_token_usage:{total_tokens:n},total_token_usage:{total_tokens:n,input_tokens:n-10,output_tokens:10}}})}
function temp(t){let d=fs.mkdtempSync(path.join(os.tmpdir(),'codex-lens-check-'));t.after(()=>fs.rmSync(d,{recursive:true}));return d}
test('当前路由 A → B → 新页面，忽略同库其他账号',t=>{
 const home=temp(t),db=new DatabaseSync(path.join(home,'.codex-global-state.sqlite'))
 db.exec('create table settings(scope text,key text,value text)')
 const put=db.prepare('insert into settings values(?,?,?)')
 put.run('global','electron-renderer-content-owner','"main"')
 put.run('atom','desktop-last-route-v1',JSON.stringify('/local/'+b))
 put.run('electron-owner-atoms:main','desktop-last-route-v1',JSON.stringify('/local/'+a))
 assert.equal(L.route(home),a)
 const update=db.prepare("update settings set value=? where scope='electron-owner-atoms:main'")
 update.run(JSON.stringify({route:'/local/'+b+'?q=1'}));assert.equal(L.route(home),b)
 update.run(JSON.stringify('/new'));assert.equal(L.route(home),null);db.close()
})
test('增量日志、半行、去重、跨线程、压缩与迟到记录',t=>{
 const d=temp(t),file=path.join(d,'rollout-'+a+'.jsonl')
 fs.writeFileSync(file,msg('task_started',{turn_id:'A'})+record('r1')+record('r1')+count(100)+count(100)+record('other').replace(a,b)+msg('task_complete',{turn_id:'A'}))
 let f=L.readFile(file),x=L.snapshot(f.log)
 assert.equal(x.t,100);assert.equal(x.r,1);assert.equal(x.ctx,100)
 const more=msg('task_started',{turn_id:'B'})+event('compacted',{})+record('r2','B',200)+record('r3','A',50)+count(350)
 fs.appendFileSync(file,more.slice(0,11));f=L.readFile(file,f)
 fs.appendFileSync(file,more.slice(11));f=L.readFile(file,f);x=L.snapshot(f.log)
 assert.equal(x.t,350);assert.equal(x.turns[0].t,150);assert.equal(x.turns[1].t,200)
 assert.equal(x.compact,1);assert.equal(x.ctx,350)
 assert.deepEqual(L.snapshot(L.readFile(file).log),x)
 fs.writeFileSync(file,count(123)+count(123));f=L.readFile(file,f);assert.equal(L.snapshot(f.log).t,123)
})
test('纯本地即使点击刷新也不会调用账号接口',async()=>{
 let calls=0;const r=new Refresh(async()=>{calls++});r.visible=true
 for(let i=0;i<100;i++){await r.request('quota',null,true);await r.request('history',null,true)}
 assert.equal(calls,0)
})
const result={rateLimits:{primary:{usedPercent:15,windowDurationMins:300,resetsAt:23456789}}}
test('审核补录按账号和响应去重，子线程晚到以后替换，主会话不变',()=>{
 const p=L.make(a),c=L.make(b),other=L.make('another')
 const orphan=(key,model)=>msg('raw_response_completed',{response_id:key,guardian:{model,parent_turn_id:'A'},token_usage:{input_tokens:90,output_tokens:10,total_tokens:100}})
 for(const x of [p,c,other])L.parse(x,event('session_meta',{id:x.id,creator_account_id:x===other?'second':'same'}))
 L.parse(p,record('main'));L.parse(p,orphan('check','codex-auto-review'));L.parse(p,orphan('check','codex-auto-review'))
 L.parse(p,orphan('extra','gpt-5.6-luna'));L.parse(other,orphan('extra','gpt-5.6-luna'))
 const sum=xs=>xs.reduce((n,x)=>n+x.t,0)
 assert.equal(sum(L.reconcile([p,c,other])),400)
 L.parse(c,record('check').replace(a,b).replace('"one"','"codex-auto-review"'))
 for(const order of [[p,c,other],[c,p,other]]){
  const rows=L.reconcile(order)
  assert.equal(sum(rows),400);assert.equal(rows.filter(x=>x.aux).length,2)
  assert.equal(rows.find(x=>x.id===a).t,100)
  assert.equal(rows.find(x=>x.id===b).samples[0].source,'自动审核')
 }
})
test('单个会话同时含旧轮次和新轮次，继承快照只做基线',()=>{
 const x=L.make(a)
 const add=(n,row)=>L.parse(x,JSON.stringify({...JSON.parse(row),ordinal:n}))
 add(0,event('session_meta',{id:a,parent_thread_id:b,subagent_history_start_ordinal:5}))
 add(2,record('inherited'));add(3,count(2000))
 add(5,msg('task_started',{turn_id:'A'}));add(6,msg('thread_settings_applied',{thread_settings:{model:'legacy'}}));add(7,count(2020))
 add(8,msg('task_started',{turn_id:'B'}));add(9,record('own','B',50));add(10,count(2070))
 const out=L.reconcile([x])[0]
 assert.equal(out.t,70);assert.equal(out.r,2);assert.equal(out.samples[0].model,'legacy')
})
test('桌面辅助记录跨目录去重，拒绝残行、错误值和无关事件',t=>{
 const {desktop,parseDesktop}=require('./auxiliary.cjs')
 const line='2025-01-02T00:00:00.000Z info [ephemeral-generation] ephemeral_generation_token_usage cachedInputTokens=8 event=ephemeral_generation_token_usage feature=thread_summary inputTokens=150 model=gpt-6-luna outputTokens=50 reasoningEffort=medium reasoningOutputTokens=7 serviceTier=null status=success totalTokens=200'
 const d=temp(t),cache=new Map()
 for(const n of ['one','two'])fs.writeFileSync(path.join(d,'codex-desktop-'+n+'.log'),line+'\n')
 const rows=desktop(cache,[d]).samples
 assert.equal(rows.length,1);assert.equal(rows[0].t,200);assert.equal(rows[0].label,'对话摘要')
 for(const bad of [line.slice(0,-3),line.replace('success','error'),line.replace('=200','=99'),'user '+line])assert.equal(parseDesktop(bad),undefined)
 assert.equal(L.reconcile([],new Map(),rows)[0].source,'桌面辅助')
})
test('运行痕迹按轮归并，绝不把上下文长度当作 Token 消耗',t=>{
 const d=temp(t),db=new DatabaseSync(path.join(d,'logs_2.sqlite'))
 db.exec('create table logs(id integer primary key,thread_id text,ts integer,target text,feedback_log_body text)')
 for(const n of [700,800])db.prepare('insert into logs(thread_id,ts,target,feedback_log_body) values(?,?,?,?)').run(a,12,'codex_core::session::turn','turn{turn.id='+b+' model=gpt-6.1-terra }: post sampling token usage total_usage_tokens='+n)
 db.close()
 assert.deepEqual(require('./auxiliary.cjs').observations(d),[{model:'gpt-6.1-terra',at:12000}])
})
test('官方 app-server 协议模拟，只允许初始化和两个只读查询',async t=>{
 const cp=require('node:child_process'),{EventEmitter}=require('node:events'),{PassThrough}=require('node:stream')
 const {rpc}=require('./service.cjs'),calls=[]
 const prev=cp.spawn;t.after(()=>{cp.spawn=prev})
 cp.spawn=(cmd,args)=>{
  assert.deepEqual(args,['app-server','--stdio'])
  const child=new EventEmitter
  child.stdin=new PassThrough();child.stdout=new PassThrough()
  child.kill=()=>child.stdout.end()
  child.stdin.on('data',s=>{
   const msg=JSON.parse(s);calls.push(msg.method)
   if(msg.id)setImmediate(()=>child.stdout.write(JSON.stringify({id:msg.id,result:msg.id===1?{}:result})+'\n'))
  })
  return child
 }
 await rpc('quota',null,process.execPath)
 await rpc('history',null,process.execPath)
 assert.deepEqual(calls,['initialize','initialized','account/rateLimits/read','initialize','initialized','account/usage/read'])
})
test('智能刷新要求额度页面可见，5 分钟过期，手动冷却 1 分钟，历史 30 分钟',async()=>{
 let now=1234567890,hits=0
 const r=new Refresh(async type=>{hits++;return type==='quota'?result:{summary:{lifetimeTokens:300},dailyUsageBuckets:[]}},()=>{},()=>now)
 r.configure(true,'1');await r.request('quota');assert.equal(hits,0)
 r.visible=true;let local={at:now}
 await r.request('quota',local);assert.equal(hits,0)
 now+=300001;await Promise.all(Array.from({length:15},()=>r.request('quota',local)));assert.equal(hits,1)
 assert.equal(r.best(local).windows[0].mins,300)
 await r.request('quota',local,true);assert.equal(hits,1)
 now+=61000;await r.request('quota',local,true);assert.equal(hits,2)
 await r.request('history',local,true);await r.request('history',local,true);assert.equal(hits,3)
 assert.equal(r.history.total,300)
 now+=1800001;await r.request('history',local,true);assert.equal(hits,4)
 r.configure(true,'2');assert.equal(r.history,null);assert.equal(r.quota,null)
})
test('切回纯本地会取消在途查询，迟到结果不能覆盖缓存',async()=>{
 let end,signal
 const r=new Refresh((t,s)=>new Promise(resolve=>{end=resolve;signal=s}))
 r.configure(true,'1');r.visible=true
 const w=r.request('quota');r.configure(false,'1');assert.equal(signal.aborted,true)
 end(result);await w;assert.equal(r.quota,null)
})
test('失败后退避，保留可用本地快照',async()=>{
 let n=0
 const r=new Refresh(async()=>{n++;throw new Error('busy')})
 r.configure(true,'1');r.visible=true
 await r.request('quota');await r.request('quota',null,true);assert.equal(n,1)
 assert.ok(r.retry>Date.now()+290000)
 const l={at:1};assert.equal(r.best(l),l)
})

