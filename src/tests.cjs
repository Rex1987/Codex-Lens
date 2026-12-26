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
// Exercise the same stream as the two windows, using only the three runtime
// modules in an empty installation. No settings or data from the real profile.
async function withService(t,ids,check){
 const dir=temp(t),home=path.join(dir,'home'),sessions=path.join(home,'sessions'),src=path.join(dir,'src')
 fs.mkdirSync(sessions,{recursive:true});fs.mkdirSync(src)
 for(const file of ['service.cjs','ledger.cjs','auxiliary.cjs'])fs.copyFileSync(path.join(__dirname,file),path.join(src,file))
 for(const id of ids){
  const transcript=event('session_meta',{id})+event('turn_context',{turn_id:'A',model:'fixture',effort:'persistent'})+
   event('response_item',{role:'user',type:'message',content:[{type:'input_text',text:'测试首问'}]})+
   record('r-'+id).replace(a,id)
  fs.writeFileSync(path.join(sessions,'rollout-'+id+'.jsonl'),transcript)
 }
 const env={...process.env,CODEX_HOME:home,LOCALAPPDATA:dir,LENS_SETTINGS_DIR:'',LENS_CODEX:''}
 const child=require('node:child_process').spawn(process.execPath,['--no-warnings',path.join(src,'service.cjs')],{cwd:dir,env,windowsHide:true,timeout:12000})
 const closed=require('node:events').once(child,'close')
 const feed=require('node:readline').createInterface({input:child.stdout})[Symbol.asyncIterator]()
 const push=line=>child.stdin.write(line+'\n')
 async function next(){
  const packet=await feed.next()
  assert.equal(packet.done,false,'未收到采集快照')
  return JSON.parse(packet.value)
 }
 async function ask(line){push(line);return next()}
 try{await check({ask,push,next,dir,home})}
 finally{child.stdin.end();await closed}
}
test('独立运行只依赖采集模块和本地数据，默认配置目录隔离',async t=>{
 await withService(t,[a],async({dir,home,ask})=>{
  const packet=await ask('ready')
  assert.equal(packet.type,'sync');assert.equal(packet.smart,false)
  assert.deepEqual(Object.keys(packet).sort(),[
   'type','revision','hasHome','active','unknown','threshold','smart','quota','history','error','busy','next','retry','cli','fail','rows','observed','desktop'
  ].sort())
  assert.equal(packet.rows[0].effort,'persistent')
  assert.equal(packet.rows[0].t,100)
  assert.deepEqual(fs.readdirSync(dir).sort(),['CodexLensDesktop','home','src'])
  assert.deepEqual(fs.readdirSync(home),['sessions'])
  assert.deepEqual(fs.readdirSync(path.join(dir,'CodexLensDesktop')),[])
 })
})
test('双窗口每次 ready 和 show 均返回完整会话列表',async t=>{
 await withService(t,[a,b],async({ask,push})=>{
  const both=packet=>assert.deepEqual(packet.rows.map(x=>x.id).sort(),[a,b])
  both(await ask('ready'));both(await ask('ready'))
  push('hide');both(await ask('show'));both(await ask('show'))
 })
})
test('不追加日志时，连续改名、清空和恢复显示保持相同 ID、排序与用量',async t=>{
 await withService(t,[a,b],async({home,ask,push,next})=>{
  const file=path.join(home,'session_index.jsonl')
  const row=(id,thread_name)=>JSON.stringify({id,thread_name})+'\n'
  const name=(m,id)=>m.rows.find(x=>x.id===id).name
  fs.writeFileSync(file,row(a,'原名称')+row(b,'保留'))
  const start=await ask('ready')
  assert.equal(name(start,a),'原名称')
  fs.appendFileSync(file,row(a,'过渡名')+row(a,'新名称'))
  const changed=await next()
  assert.deepEqual(changed.rows,start.rows.map(r=>r.id===a?{...r,name:'新名称'}:r))
  fs.writeFileSync(file,row(b,'保留'))
  const cleared=await next()
  assert.equal(name(cleared,a),'测试首问');assert.equal(name(cleared,b),'保留')
  push('hide');fs.writeFileSync(file,row(a,'重新显示'))
  assert.equal(name(await ask('show'),a),'重新显示')
 })
})
test('仅更新 SQLite 的 name 列也会推送新标题，不等待 15 秒全量扫描',async t=>{
 await withService(t,[a],async({home,ask,next})=>{
  const db=new DatabaseSync(path.join(home,'state_5.sqlite'))
  try{
   db.exec('PRAGMA journal_mode=WAL;CREATE TABLE threads(id TEXT,name TEXT,title TEXT)')
   db.prepare('INSERT INTO threads VALUES(?,?,?)').run(a,'旧名','最初的提问')
   const first=await ask('ready')
   assert.equal(first.rows[0].name,'旧名')
   db.prepare('UPDATE threads SET name=?').run('新名')
   assert.deepEqual((await next()).rows,[{...first.rows[0],name:'新名'}])
  }finally{db.close()}
 })
})
test('会话名称优先顺序为数据库 name、索引最新记录、历史 title、首问',t=>{
 const home=temp(t),db=new DatabaseSync(path.join(home,'state_5.sqlite'))
 db.exec('CREATE TABLE threads(id TEXT,name TEXT,title TEXT)')
 const put=db.prepare('INSERT INTO threads VALUES(?,?,?)')
 put.run(a,'  Codex-Lens  ','原始提问')
 put.run(b,'  ','未改名')
 const line=(id,thread_name)=>JSON.stringify({id,thread_name})
 const index=path.join(home,'session_index.jsonl')
 fs.writeFileSync(index,[line(a,'旧索引'),line(b,'旧名称'),line(b.toUpperCase(),'新名称'),'{"id":'].join('\n'))
 const read=L.titleReader(home),first=read()
 assert.equal(first.get(a),'Codex-Lens')
 assert.equal(first.get(b),'新名称')
 assert.equal(read(true),first)
 db.exec('BEGIN EXCLUSIVE')
 try{assert.equal(read(true),first)}finally{db.exec('ROLLBACK')}
 fs.writeFileSync(index,'')
 assert.equal(read().get(b),'未改名')
 db.exec('DELETE FROM threads');db.close()
 assert.equal(read(true).size,0)
 assert.equal(L.displayTitle({id:a,turns:[{q:'首问'}]}),'首问')
})
test('旧格式数据库缺少 name 列时保留索引名称，索引缺失时读 title',t=>{
 const home=temp(t),db=new DatabaseSync(path.join(home,'state_4.sqlite'))
 db.exec('CREATE TABLE threads(id TEXT,title TEXT)')
 db.prepare('INSERT INTO threads VALUES(?,?)').run(a,'原标题')
 db.close()
 assert.equal(L.titles(home).get(a),'原标题')
 fs.writeFileSync(path.join(home,'session_index.jsonl'),JSON.stringify({id:a,thread_name:'重命名后'}))
 assert.equal(L.titles(home).get(a),'重命名后')
})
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

