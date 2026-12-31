import {readFileSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {spawn} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'

const file=tmpdir()+'/opencode-qwen-grace-'+process.getuid()+'.json'
export function saved(){
 try{return JSON.parse(readFileSync(file,'utf8'))}catch{return null}
}
export function remember(record){
 writeFileSync(file,JSON.stringify(record),{mode:0o600})
 const worker=spawn(process.execPath,[fileURLToPath(import.meta.url),record.id,String(record.until)],
  {detached:true,stdio:'ignore'})
 worker.on('error',()=>console.error('Nettoyage local indisponible. Arrêt programmé sur Runpod.'))
 worker.unref()
}
export async function collect(api,id,until,read=saved,sleep=delay){
 for(let n=0;n<12;n++){
  const r=read()
  if(r?.id!==id||r.until!==until)return
  const p=await api(undefined,id)
  if(p.name!==r.name)return
  if(p.status==='EXITED'){await api.remove(id);return}
  if(p.status==='RUNNING'&&Date.parse(p.stopAt)!==until)return
  await sleep(5000)
 }
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
 const [, ,id,time]=process.argv
 await delay(Math.max(0,Number(time)-Date.now()+3000))
 if(saved()?.until===Number(time)&&saved()?.id===id){
  const {client}=await import('./pod.mjs')
  await collect(client(),id,Number(time))
 }
}
