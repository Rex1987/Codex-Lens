'use strict'
const fs=require('node:fs'),path=require('node:path'),{DatabaseSync}=require('node:sqlite')
const {createHash}=require('node:crypto')
const features={ambient_suggestions:'环境建议',thread_title:'对话标题',thread_summary:'对话摘要',ambient_suggestion_safety:'建议安全检查'}
function parseDesktop(line){
 const m=line.match(/^(\S+) info \[ephemeral-generation\] ephemeral_generation_token_usage (.+)$/)
 if(!m)return
 const at=Date.parse(m[1]),args=Object.fromEntries([...m[2].matchAll(/(?:^| )(\w+)=([^ ]+)/g)].map(v=>[v[1],v[2]]))
 if(!Number.isFinite(at)||args.status!=='success'||args.event!=='ephemeral_generation_token_usage'||!/^[\w.-]{1,100}$/.test(args.model||''))return
 const t=+args.totalTokens,i=+args.inputTokens,o=+args.outputTokens,c=+args.cachedInputTokens,reason=+args.reasoningOutputTokens
 if(![t,i,o,c,reason].every(n=>Number.isSafeInteger(n)&&n>=0)||!t||i+o!==t||c>i||reason>o)return
 return {at,model:args.model,t,c,o,reason,r:1,source:'桌面辅助',label:Object.hasOwn(features,args.feature)?features[args.feature]:'其他桌面辅助',
  key:createHash('sha256').update(line).digest('hex')}
}
function roots(){
 const base=process.env.LOCALAPPDATA
 if(!base||process.env.CODEX_HOME&&path.resolve(process.env.CODEX_HOME)!==path.join(require('os').homedir(),'.codex'))return []
 return [path.join(base,'Codex','Logs'),path.join(base,'Packages','OpenAI.Codex_2p2nqsd0c76g0','LocalCache','Local','Codex','Logs')]
}
function desktop(cache,dirs=roots()){
 const keep=new Set(),used=new Map()
 let errors=0,available=false
 for(const dir of dirs){
  if(!fs.existsSync(dir))continue
  try{
   available=true
   for(const rel of fs.readdirSync(dir,{recursive:true})){
    if(!/^codex-desktop-.*\.log$/i.test(path.basename(rel)))continue
    const file=path.join(dir,rel)
    try{
     const st=fs.lstatSync(file)
     if(!st.isFile()||st.isSymbolicLink()||!fs.realpathSync(file).startsWith(fs.realpathSync(dir)+path.sep))continue
     keep.add(file)
     if(st.size>64*1024*1024){errors++;continue}
     if(cache.get(file)?.signature!==st.size+':'+st.mtimeMs){
      const rows=[]
      for(const line of fs.readFileSync(file,'utf8').split(/\r?\n/)){
       if(!line.includes('ephemeral_generation_token_usage'))continue
       const v=parseDesktop(line)
       if(v)rows.push(v)
      }
      cache.set(file,{signature:st.size+':'+st.mtimeMs,rows})
     }
     for(const v of cache.get(file).rows)used.set(v.key,v)
    }catch{errors++}
   }
  }catch{errors++}
 }
 for(const f of cache.keys())if(!keep.has(f))cache.delete(f)
 return {samples:[...used.values()],errors,available}
}
// These diagnostics report active context length, NOT a billable token delta.
// Surface distinct observations, never feed their counts into the token ledger.
function observations(home){
 if(!fs.existsSync(home))return null
 const file=fs.readdirSync(home).filter(n=>/^logs_\d+\.sqlite$/.test(n)).sort((a,b)=>b.localeCompare(a,'en',{numeric:true}))[0]
 if(!file)return null
 let db
 try{
  db=new DatabaseSync(path.join(home,file),{readOnly:true,timeout:120})
  const turns=new Map()
  for(const row of db.prepare("SELECT ts,thread_id,feedback_log_body AS body FROM logs WHERE target='codex_core::session::turn' AND feedback_log_body LIKE '%post sampling token usage%' ORDER BY id").iterate()){
   const model=row.body.match(/\bmodel=["']?([\w.-]{1,100})["']?(?:\s|})/)?.[1]
   const turn=row.body.match(/\bturn\.id=["']?([a-f0-9-]{36})/i)?.[1]
   if(!model||!turn||!row.thread_id)continue
   const key=row.thread_id+':'+turn+':'+model
   if(!turns.has(key))turns.set(key,{model,at:row.ts*1000})
  }
  return [...turns.values()]
 }catch{return null}finally{db?.close()}
}
module.exports={desktop,observations,parseDesktop}
