'use strict'
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process')
const {createInterface}=require('node:readline')
const ledger=require('./ledger.cjs')
const auxiliary=require('./auxiliary.cjs')
const home=path.resolve(process.env.CODEX_HOME||path.join(os.homedir(),'.codex'))
const profile=process.env.LENS_SETTINGS_DIR||path.join(process.env.LOCALAPPDATA||os.homedir(),'CodexLensDesktop')
const settings=path.join(profile,'refresh.json')
const methods={quota:'account/rateLimits/read',history:'account/usage/read'}
function rpc(type,signal,exe=process.env.LENS_CODEX){
 return new Promise((resolve,reject)=>{
  if(!methods[type]||!exe||!path.isAbsolute(exe)||!fs.existsSync(exe))return reject(new Error('未找到 Codex CLI'))
  const child=cp.spawn(exe,['app-server','--stdio'],{cwd:profile,windowsHide:true,stdio:['pipe','pipe','ignore']})
  let done=false,asked=false
  const stop=()=>finish(new Error('查询已取消'))
  const timeout=setTimeout(()=>finish(new Error('额度服务响应超时')),20000)
  function finish(e,v){
   if(done)return
   done=true;clearTimeout(timeout);signal?.removeEventListener('abort',stop)
   child.stdin.end();child.kill()
   if(e)reject(e);else resolve(v)
  }
  function send(m){if(!done)child.stdin.write(JSON.stringify(m)+'\n')}
  child.on('error',()=>finish(new Error('无法启动 Codex CLI')))
  child.stdin.on('error',()=>finish(new Error('通信已中断')))
  child.on('close',()=>finish(new Error('Codex CLI 已退出')))
  signal?.addEventListener('abort',stop,{once:true})
  createInterface({input:child.stdout}).on('line',l=>{
   let m;try{m=JSON.parse(l)}catch{return}
   if(m.id!==1&&m.id!==2)return
   if(m.error){
    const msg=m.error.message||''
    const text=/401|authentication|login|sign.in/i.test(msg)?'请检查 Codex 登录状态':/429|overload|rate limit/i.test(msg)?'服务限流，稍后再试':'当前客户端不支持查询或服务暂不可用'
    return finish(new Error(text))
   }
   if(m.id===1&&!asked){
    asked=true
    send({method:'initialized'})
    send({id:2,method:methods[type],...(type==='quota'?{params:{excludeResetCreditDetails:true}}:{})})
   }else if(m.id===2)finish(null,m.result)
  })
  send({id:1,method:'initialize',params:{clientInfo:{name:'codex_lens',title:'Codex Lens',version:'0.2.2'},capabilities:{experimentalApi:true}}})
 })
}
class Refresh{
 constructor(call=rpc,notify=()=>{},clock=Date.now){
  this.call=call;this.notify=notify;this.now=clock;this.smart=false;this.visible=false;this.key='';this.clear()
 }
 clear(){
  this.work?.abort();this.work=null;this.busy='';this.error='';this.retry=0;this.fail=0
  this.quota=null;this.history=null;this.next={quota:0,history:0}
 }
 configure(smart,key){
  if(this.smart!==smart||key!==this.key){
   const {next,retry,fail}=this
   this.clear();this.smart=smart;this.key=key
   this.next.quota=next.quota;this.retry=retry;this.fail=fail
  }
 }
 best(local){return this.quota&&(!local||this.quota.at>local.at)?this.quota:local}
 async request(type,local,manual=false){
  if(!this.smart||!this.visible||this.work||!Object.hasOwn(methods,type))return false
  const now=this.now()
  if(now<this.retry||now<this.next[type])return false
  const snapshot=this.best(local)
  const reset=snapshot?.windows?.some(w=>w.reset&&w.reset>snapshot.at&&w.reset<=now)
  if(!manual&&(type!=='quota'||(!reset&&now-(snapshot?.at||0)<300000)))return false
  const ctl=new AbortController()
  this.work=ctl;this.busy=type;this.error='';this.notify()
  this.next[type]=now+60000
  try{
   const r=await this.call(type,ctl.signal)
   if(ctl!==this.work)return false
   if(type==='quota'){
    const q=ledger.normalize(r?.rateLimitsByLimitId?.codex||r?.rateLimits,this.now(),'官方查询')
    if(!q)throw new Error('账号未返回额度窗口')
    this.quota=q
   }else{
    const buckets=(Array.isArray(r?.dailyUsageBuckets)?r.dailyUsageBuckets:[]).filter(v=>/^\d{4}-\d\d-\d\d$/.test(v?.startDate)&&Number.isFinite(v?.tokens)).map(v=>({date:v.startDate,t:v.tokens}))
    this.history={at:this.now(),total:r?.summary?.lifetimeTokens??null,buckets}
    this.next.history=this.now()+1800000
   }
   this.fail=0;this.retry=0
   return true
  }catch(e){
   if(ctl!==this.work)return false
   this.error=e.message
   this.retry=this.now()+Math.min(3600000,300000*2**this.fail++)+Math.floor(Math.random()*20000)
   return false
  }finally{if(ctl===this.work){this.work=null;this.busy='';this.notify()}}
 }
}
function main(){
 fs.mkdirSync(profile,{recursive:true})
 let smart=false
 try{smart=JSON.parse(fs.readFileSync(settings,'utf8')).smart===true}catch{}
 let files=new Set(),map=new Map(),names=new Map(),key='',active,local=null,visible=true,ready=false,selectedView='',timer=null,fail=0,lastFull=0,seq=0,limit=null
 let rows=[],cacheChanged=true,dirty=true,other=[],observed=null,nextCheck=0,auxErrors=0,availability=false
 const desktopCache=new Map()
 const readNames=ledger.titleReader(home)
 function emit(obj){process.stdout.write(JSON.stringify(obj)+'\n')}
 const refresh=new Refresh(rpc,()=>send())
 function send(full=false){
  if(!ready||!visible)return
  const show=refresh.best(local)
  const packet={type:'sync',revision:++seq,hasHome:fs.existsSync(home),active:active||null,unknown:active===undefined,threshold:limit,smart,quota:show,history:refresh.history,error:refresh.error,busy:refresh.busy,next:refresh.next,retry:refresh.retry,cli:!!process.env.LENS_CODEX,fail}
  if(cacheChanged||full){packet.rows=rows;packet.observed=observed;packet.desktop=availability;cacheChanged=false}
  emit(packet)
 }
 function setPanel(){
  refresh.visible=visible&&selectedView==='quota'
 }
 function refreshData(){
  const current=[...map.values()].find(x=>x.log.id===active)?.log
  const owner=current?.owner||''
  const owners=new Set([...map.values()].map(v=>v.log.owner).filter(Boolean))
  key=owner||(owners.size===1?[...owners][0]:active||'')
  refresh.configure(smart,key)
  local=null
  if(current)for(const {log} of map.values()){
   if(log!==current&&(!owner||log.owner!==owner))continue
   if(log.quota&&(!local||log.quota.at>local.at))local=log.quota
  }
  if(!current){
   if(owners.size===1)for(const {log} of map.values()){
    if(log.owner&&log.quota&&(!local||log.quota.at>local.at))local={...log.quota,source:'最近日志 · 未定位会话'}
   }
  }
 }
 function scan(full=false){
  let modified=false
  if(full){
   const aux=auxiliary.desktop(desktopCache)
   if(aux.available!==availability||other.length!==aux.samples.length||other.some((v,i)=>v.key!==aux.samples[i].key))modified=true
   other=aux.samples;availability=aux.available;auxErrors=aux.errors
   if(Date.now()>=nextCheck||!selectedView){
    const updated=auxiliary.observations(home)
    if(JSON.stringify(updated)!==JSON.stringify(observed))modified=true
    observed=updated;nextCheck=Date.now()+120000
   }
   const found=ledger.discover(home)
   for(const f of map.keys())if(!found.has(f)){map.delete(f);modified=true}
   files=found;lastFull=Date.now()
   const th=ledger.threshold(home)
   if(th!==limit){limit=th;modified=true}
  }
  let errors=auxErrors
  for(const file of files){
   try{
    const old=map.get(file),next=ledger.readFile(file,old)
    if(old!==next){map.set(file,next);modified=true}
    errors+=next.log.errors
   }catch{errors++}
  }
  if(fail!==errors){fail=errors;modified=true}
  if(modified){
   rows=ledger.reconcile([...map.values()].map(v=>v.log),names,other)
   cacheChanged=true
  }
  return modified
 }
 function tick(force=false,syncAll=false){
  try{
   let change=force,seen=ledger.route(home)
   if(active!==seen){active=seen;change=true}
   const full=Date.now()-lastFull>15000||(change&&active&&!rows.some(t=>t.id===active))
   // Renames do not append to the transcript. Refresh just the labels in
   // published rows; leave the token ledger, order and session IDs alone.
   const fresh=readNames(full||syncAll)
   if(fresh!==names){
    names=fresh
    for(const row of rows){
     if(row.aux)continue
     const name=ledger.displayTitle(row,names.get(row.id))
     if(row.name!==name){row.name=name;cacheChanged=true;change=true}
    }
   }
   if(dirty||full||force){
    dirty=false
    if(scan(full||force))change=true
   }
   if(change)refreshData()
   if(change||syncAll)send(force||syncAll)
   if(refresh.visible&&smart&&process.env.LENS_CODEX)void refresh.request('quota',local)
  }catch{fail=1;if(ready)send(force||syncAll)}
 }
 function command(line){
  if(line==='quit'){refresh.clear();process.exit(0)}
  if(line==='ready'){const initial=!ready;ready=true;visible=true;setPanel();tick(initial,true);return}
  if(line==='hide'||line==='show'){
   visible=line==='show';setPanel()
   if(visible)tick(false,true)
   return
  }
  if(line==='quota'||line==='other'){
   selectedView=line;setPanel()
   if(refresh.visible)tick()
   return
  }
  if(line==='smart'||line==='local'){
   smart=line==='smart'
   refresh.configure(smart,key)
   try{fs.writeFileSync(settings,JSON.stringify({smart}),{mode:0o600})}catch{smart=false;refresh.configure(false,key);refresh.error='无法保存设置，已回到纯本地'}
   send();tick();return
  }
  if(line==='refresh'||line==='history')void refresh.request(line==='history'?'history':'quota',local,true)
  if(line==='rescan'){nextCheck=0;tick(true)}
 }
 process.stdout.on('error',()=>process.exit(0))
 process.stdin.on('end',()=>{refresh.clear();process.exit(0)})
 createInterface({input:process.stdin}).on('line',command)
 for(const name of ['sessions','archived_sessions']){
  const dir=path.join(home,name)
  if(fs.existsSync(dir))try{
   const watcher=fs.watch(dir,{recursive:true},(event,f)=>{
    if(event==='rename')lastFull=0
    if(!f||/\.jsonl(\.zst)?$/i.test(f)||event==='rename')dirty=true
   })
   watcher.on('error',()=>{dirty=true})
  }catch{}
 }
 tick(true)
 function poll(){tick();timer=setTimeout(poll,visible?380:3000)}
 poll()
 setInterval(()=>{dirty=true},3000)
 setInterval(()=>send(),30000)
}
module.exports={Refresh,rpc}
if(require.main===module)main()
