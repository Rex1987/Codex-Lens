'use strict'
const fs=require('node:fs'), path=require('node:path'), zlib=require('node:zlib')
const {DatabaseSync}=require('node:sqlite')
const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const fileRE=/([a-f0-9-]{36})\.jsonl(\.zst)?$/i
const blank=()=>({t:0,c:0,o:0,reason:0,r:0})
const fields=Object.keys(blank())
function inc(a,b){for(const k of fields)a[k]+=b[k];return a}
function numbers(u){
 const o=+u?.output_tokens||0,t=+u?.total_tokens||(+u?.input_tokens||0)+o
 return {t,c:Math.max(0,Math.min(t-o,+u?.cached_input_tokens||0)),o,reason:+u?.reasoning_output_tokens||0,r:1}
}
function normalize(q,at,source='日志'){
 if(!q)return null
 const windows=[]
 for(const key of ['primary','secondary']){
  const a=q[key],used=a?.used_percent??a?.usedPercent,mins=a?.window_minutes??a?.window_duration_mins??a?.windowDurationMins
  if(!a||!Number.isFinite(used))continue
  windows.push({used,mins:+mins||0,reset:1000*(a.resets_at??a.resetsAt??0)})
 }
 return windows.length?{at,source,windows,id:q.limit_id||q.limitId||'codex'}:null
}
function decode(v){try{return JSON.parse(typeof v==='string'?v:Buffer.from(v).toString())}catch{return null}}
function local(value){
 const r=typeof value==='string'?value:value?.route
 const m=typeof r==='string'&&r.match(/^\/local\/([^/?#]+)(?:[/?#]|$)/)
 return m&&UUID.test(m[1])?m[1].toLowerCase():null
}
function route(home){
 const f=path.join(home,'.codex-global-state.sqlite')
 let db
 try{
  if(fs.existsSync(f)){
   db=new DatabaseSync(f,{readOnly:true,timeout:60})
   db.exec('PRAGMA query_only=ON; BEGIN')
   const read=db.prepare('SELECT value FROM settings WHERE scope=? AND key=?')
   const get=(k,n)=>decode(read.get(k,n)?.value)
   let owner=get('global','electron-renderer-content-owner')
   return local(get(owner?'electron-owner-atoms:'+owner:'atom','desktop-last-route-v1'))
  }
  const v=decode(fs.readFileSync(path.join(home,'.codex-global-state.json')))
  const owner=v['electron-renderer-content-owner']
  return local(v[owner?'electron-owner-atoms:'+owner:'electron-persisted-atom-state']?.['desktop-last-route-v1'])
 }catch{return undefined}finally{db?.close()}
}
function cleanTitle(s){return typeof s==='string'?s.replace(/\s+/g,' ').trim():''}
// In recent Codex versions "name" changes on rename while "title" may
// still contain the opening prompt. Older state databases lack "name".
function databaseTitles(home){
 const files=fs.readdirSync(home).filter(f=>/^state_\d+\.sqlite$/.test(f)).sort((a,b)=>b.localeCompare(a,'en',{numeric:true}))
 for(const f of files){
  let db
  try{
   db=new DatabaseSync(path.join(home,f),{readOnly:true,timeout:60})
   db.exec('PRAGMA query_only=ON')
   const cols=new Set(db.prepare('PRAGMA table_info(threads)').all().map(r=>r.name))
   if(!cols.has('id')||(!cols.has('name')&&!cols.has('title')))continue
   const name=cols.has('name')?'name':'NULL',title=cols.has('title')?'substr(title,1,92)':'NULL'
   return db.prepare('SELECT id,'+name+' AS label,'+title+' AS fallback FROM threads').all()
  }catch(e){
   // Never replace live names with an older database during a lock.
   if([5,6,14].includes(e.errcode))return null
  }finally{db?.close()}
 }
 return files.length?null:[]
}
function indexTitles(file){
 const ids=new Map()
 for(const line of fs.readFileSync(file,'utf8').split(/\r?\n/)){
  const item=decode(line.trim())
  if(!UUID.test(item?.id)||typeof item.thread_name!=='string')continue
  const name=cleanTitle(item.thread_name),id=item.id.toLowerCase()
  if(name)ids.set(id,name)
  else ids.delete(id)
 }
 return ids
}
function titleReader(home){
 const file=path.join(home,'session_index.jsonl')
 let stamp='',index=new Map(),last=new Map(),next=0,previousRows=[]
 return function read(force=false){
  if(!fs.existsSync(home))return last
  try{
   const info=fs.statSync(file,{throwIfNoEntry:false})
   const key=info?[info.ino,info.mtimeMs,info.size].join(':'):'missing'
   if(!force&&key===stamp&&Date.now()<next)return last
   if(force||key!==stamp){
    index=info?indexTitles(file):new Map()
    stamp=key
   }
   next=Date.now()+2000
   previousRows=databaseTitles(home)??previousRows
   const merged=new Map(index)
   for(const row of previousRows){
    if(!UUID.test(row.id))continue
    const id=row.id.toLowerCase(),value=cleanTitle(row.label)||index.get(id)||cleanTitle(row.fallback)
    if(value)merged.set(id,value)
   }
   if(last.size!==merged.size||[...merged].some(([id,name])=>name!==last.get(id)))last=merged
  }catch{} // A file can be replaced while it is being read. Retry on the next poll.
  return last
 }
}
function titles(home){return titleReader(home)(true)}
function threshold(home){
 try{
  const raw=fs.readFileSync(path.join(home,'config.toml'),'utf8').split(/^\s*\[/m)[0]
  return Number(raw.match(/^\s*model_auto_compact_token_limit\s*=\s*([0-9_]+)/m)?.[1].replaceAll('_',''))||null
 }catch{return null}
}
function make(id){
 return {id,turns:new Map,records:[],legacy:[],guardian:[],source:'主任务',tools:new Set,prev:blank(),ctx:null,win:null,trace:[],model:'未知模型',project:'未分类',at:0,seq:0,errors:0,owner:'',quota:null,compact:0,seen:new Set}
}
function turn(s,id,at){
 id=id||s.live||'unknown'
 if(!s.turns.has(id))s.turns.set(id,{id,at,end:0,tools:0,comp:0,before:s.ctx,after:null,state:'历史',model:s.model,q:'',last:at})
 return s.turns.get(id)
}
function prompt(txt){
 let v=String(txt||'')
 if(v.includes('## My request:'))v=v.split('## My request:').at(-1)
 if(/^\s*(?:<|# AGENTS\.md|# Files mentioned)/i.test(v))return ''
 return v.replace(/\s+/g,' ').trim().slice(0,900)
}
function record(s,v,at,legacy=false){
 const n=legacy?v:numbers(v.usage)
 if(n.t<=0)return
 const tid=legacy?s.live:v.turn_id||s.live, t=turn(s,tid,at)
 const model=v.model||(t.model!=='未知模型'?t.model:s.model)
 const dest=legacy?s.legacy:s.records
 if(!legacy&&v.response_id){
  if(s.seen.has(v.response_id))return
  s.seen.add(v.response_id)
 }
 t.last=at;t.model=model;s.at=at
 dest.push({...n,model,turn:t.id,at,order:s.records.length+s.legacy.length,response:v.response_id,source:model==='codex-auto-review'?'自动审核':s.source})
}
function parse(s,line){
 let e
 try{e=JSON.parse(line)}catch{s.errors++;return}
 const v=e?.payload||{},kind=e.type,k=v.type,at=Date.parse(e.timestamp)||0
 if(kind==='session_meta'){
  if(v.id&&s.id!==v.id)return
  s.owner=[v.creator_user_id,v.creator_account_id].filter(Boolean).join('|')
  s.account=v.creator_account_id||s.owner
  s.parent=v.parent_thread_id||v.forked_from_id
  s.boundary=v.subagent_history_start_ordinal
  s.start=Date.parse(v.timestamp)||at
  s.source=v.source?.subagent?.other==='guardian'?'自动审核':v.source?.subagent?'子代理':'主任务'
  s.project=path.basename(String(v.cwd||'').replaceAll('\\','/'))||'未分类'
  s.win=Number(v.context_window)||null
  s.at=at;return
 }
 const inherited=(Number.isSafeInteger(s.boundary)&&Number.isSafeInteger(e.ordinal)&&e.ordinal<s.boundary)||
  (s.parent&&s.start&&at<s.start)
 if(inherited){
  // Retain the inherited counter solely as the baseline for the next delta.
  if(k==='token_count'&&v.info?.total_token_usage)s.prev=numbers(v.info.total_token_usage)
  return
 }
 if(!at)return
 if(kind==='token_usage_record'){
  if(v.thread_id&&v.thread_id!==s.id)return
  record(s,v,at);return
 }
 if(kind==='turn_context'){
  s.effort=v.effort
  s.model=v.model||s.model
  if(v.turn_id)s.live=v.turn_id
  turn(s,s.live,at).model=s.model;return
 }
 if(kind==='compacted'){
  s.compact++;turn(s,s.live,at).comp++;return
 }
 if(kind==='response_item'){
  if(k==='message'&&v.role==='user'&&s.live){
   const t=turn(s,s.live,at)
   if(!t.q)t.q=prompt((v.content||[]).map(o=>o.text||'').join(' '))
  }
  if(['function_call','custom_tool_call','web_search_call','local_shell_call','mcp_tool_call'].includes(k)){
   const id=v.call_id||v.id||String(++s.seq)
   if(!s.tools.has(id)){s.tools.add(id);turn(s,s.live,at).tools++}
  }
  return
 }
 if(kind!=='event_msg')return
 if(k==='thread_settings_applied'&&v.thread_settings?.model){
  s.model=v.thread_settings.model
  if(s.live)turn(s,s.live,at).model=s.model
 }else if(k==='raw_response_completed'){
  const g=v.guardian,n=numbers(v.token_usage)
  if(g?.model&&v.response_id&&n.t>0&&Number.isSafeInteger(n.t)){
   s.guardian.push({...n,at,model:g.model,response:v.response_id,source:'自动审核'})
  }
 }else if(k==='task_started'||k==='turn_started'){
  s.live=v.turn_id||'turn-'+at
  const t=turn(s,s.live,at);t.state='执行中';t.at=at;s.at=at
  s.win=v.model_context_window||s.win
 }else if(k==='item_completed'&&v.item?.type==='UserMessage'||k==='user_message'){
  const t=turn(s,v.turn_id,at)
  const q=prompt(v.message||(v.item?.content||[]).map(o=>o.text||'').join(' '))
  if(q&&!t.userText){t.q=q;t.userText=true}
 }else if(['task_complete','turn_aborted','turn_complete','task_failed','turn_failed'].includes(k)){
  const t=turn(s,v.turn_id,at);t.end=at;t.last=at;t.state=k.includes('complete')?'已完成':k.includes('failed')?'失败':'已取消';s.at=at
 }else if(k==='token_count'){
  const q=normalize(v.rate_limits,at)
  if(q?.id==='codex')s.quota=q
  const info=v.info
  if(!info)return
  const total=numbers(info.total_token_usage)
  if(total.t&&total.t!==s.prev.t){
   const n=blank()
   for(const key of fields)n[key]=Math.max(0,total[key]-(total.t<s.prev.t?0:s.prev[key]))
   n.r=1;record(s,n,at,true)
  }
  if(total.t)s.prev=total
  s.win=info.model_context_window||s.win
  const ctx=info.last_token_usage?.total_tokens
  if(Number.isFinite(ctx)&&s.live){
   const t=turn(s,s.live,at);t.after=ctx;s.ctx=ctx;s.ctxAt=at
   if(s.trace.at(-1)?.v!==ctx)s.trace.push({at,v:ctx})
  }
 }
}
function resolved(s){
 // Detailed usage supersedes cumulative deltas only in the turns it covers.
 const covered=new Set(s.records.map(r=>r.turn))
 return [...s.records,...s.legacy.filter(v=>!covered.has(v.turn)&&!s.records.some(r=>
   Math.abs(r.at-v.at)<1000&&v.t===r.t&&v.o===r.o&&v.c===r.c))].sort((a,b)=>a.at-b.at||a.order-b.order)
}
function snapshot(s,title,raw=resolved(s)){
 const out={...blank(),id:s.id,source:s.source,project:s.project,at:s.at,ctx:s.ctx,ctxAt:s.ctxAt,win:s.win,trace:s.trace.slice(-240),compact:s.compact,model:s.model}
 out.effort=s.effort
 const turns=new Map()
 for(const [k,v] of s.turns)turns.set(k,{...blank(),...v,growth:v.before==null||v.after==null?null:v.after-v.before})
 for(const v of raw){inc(out,v);inc(turns.get(v.turn),v)}
 const live=turns.get(s.live)
 out.turns=Array.from(turns.values()).filter(t=>t.r||t.q||t===live).sort((a,b)=>a.at-b.at)
 out.name=displayTitle(out,title)
 out.state=live?.state||'历史';out.model=live?.model||raw.at(-1)?.model||s.model
 out.samples=raw.map(({at,t,c,o,r,model,source})=>({at,t,c,o,r,model,source}))
 return out
}
function displayTitle(row,title){
 return cleanTitle(title)||(row.turns.find(t=>t.q)?.q||'会话 '+row.id.slice(-6)).replace(/\s+/g,' ').slice(0,92)
}
function reconcile(logs,names=new Map(),aux=[]){
 // Canonical child records always win, even if the parent was indexed earlier.
 const seen=new Set(),buckets=new Map()
 const accept=(s,v)=>{
  if(!v.response)return true
  const key=JSON.stringify([s.account||s.owner,v.response])
  if(seen.has(key))return false
  seen.add(key);return true
 }
 const rows=logs.map(s=>snapshot(s,names.get(s.id),resolved(s).filter(v=>accept(s,v))))
 function supplement(v,label,project,account=''){
  const day=new Date(v.at).toLocaleDateString('sv-SE')
  const key=JSON.stringify([account,day,label,project,v.model])
  if(!buckets.has(key)){
   const id='aux-'+require('node:crypto').createHash('sha256').update(key).digest('hex').slice(0,20)
   buckets.set(key,{id,aux:true,name:label+' · '+day,source:v.source,model:v.model,project,at:v.at,
    turns:[],trace:[],samples:[],state:'后台用量',...blank()})
  }
  const group=buckets.get(key)
  inc(group,v);group.at=Math.max(group.at,v.at)
  const {at,t,c,o,r,model,source}=v
  group.samples.push({at,t,c,o,r,model,source})
 }
 for(const s of logs)for(const v of s.guardian)if(accept(s,v))supplement(v,'审核补录',s.project,s.account||s.owner)
 for(const v of aux)supplement(v,v.label,'桌面辅助')
 return rows.concat([...buckets.values()]).sort((a,b)=>b.at-a.at)
}
function readFile(file,old){
 const stat=fs.statSync(file),zip=file.endsWith('.zst'),id=file.match(fileRE)[1].toLowerCase()
 if(old&&old.size===stat.size&&old.mtime===stat.mtimeMs&&old.ino===stat.ino)return old
 const append=old&&!zip&&old.ino===stat.ino&&old.size<stat.size
 let log=append?old.log:make(id),pos=append?old.pos:0
 const fd=fs.openSync(file,'r')
 try{
  if(zip){
   let body=zlib.zstdDecompressSync(fs.readFileSync(fd),{maxOutputLength:512*1024*1024})
   for(let line of body.toString().split('\n'))if(line)parse(log,line)
  }else{
   let offset=pos,chunk=Buffer.allocUnsafe(Math.min(1024*1024,Math.max(1,stat.size-pos))),partial=Buffer.alloc(0)
   while(offset<stat.size){
    const n=fs.readSync(fd,chunk,0,Math.min(chunk.length,stat.size-offset),offset)
    if(!n)break
    offset+=n
    const buffer=partial.length?Buffer.concat([partial,chunk.subarray(0,n)]):chunk.subarray(0,n)
    let start=0,end
    while((end=buffer.indexOf(10,start))>=0){
     if(end>start)parse(log,buffer.toString('utf8',start,end))
     start=end+1
    }
    partial=Buffer.from(buffer.subarray(start))
    pos=offset-partial.length
   }
   if(partial.length&&partial.at(-1)===125){
    try{JSON.parse(partial);parse(log,partial);pos=offset}catch{}
   }
  }
 }finally{fs.closeSync(fd)}
 return {log,pos,ino:stat.ino,mtime:stat.mtimeMs,size:stat.size}
}
function discover(home){
 const files=new Map()
 for(const folder of ['sessions','archived_sessions']){
  const dir=path.join(home,folder)
  if(!fs.existsSync(dir))continue
  const base=fs.realpathSync(dir)+path.sep
  function walk(d){
   for(const ent of fs.readdirSync(d,{withFileTypes:true})){
    const f=path.join(d,ent.name)
    if(ent.isSymbolicLink())continue
    if(ent.isDirectory()){walk(f);continue}
    const m=fileRE.exec(ent.name)
    if(!m||!ent.isFile()||!UUID.test(m[1])||!fs.realpathSync(f).startsWith(base))continue
    const id=m[1].toLowerCase()
    if(!files.has(id))files.set(id,f)
   }
  }
  walk(dir)
 }
 return new Set(files.values())
}
module.exports={normalize,route,local,titles,titleReader,displayTitle,threshold,readFile,discover,snapshot,parse,make,reconcile}
