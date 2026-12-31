import {saved,remember} from './grace.mjs'
import {execFileSync,spawn} from 'node:child_process'
import {isIPv4} from 'node:net'
import {setTimeout as delay} from 'node:timers/promises'
import {homedir,tmpdir} from 'node:os'
import {mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {once} from 'node:events'

const pause=(ms,signal)=>delay(ms,null,{signal})
export function apiError(status,action,problem,key){
 const detail=[problem?.detail,problem?.message,problem?.error,problem?.title]
  .find(x=>typeof x==='string'&&x.trim())||''
 const safe=detail.replaceAll(key,'[masqué]')
  .replace(/(?:bearer\s+|rpa_|rp_|(?:secret|key|token|password)\s*[:=]\s*)\S+/gi,'[masqué]')
  .replace(/[\x00-\x1f\x7f-\x9f]/g,' ').trim().slice(0,350)
 let hint=''
 if(action==='catalog'&&status===403)hint='Ajoute catalog:read à la clé Pod (pods:read, pods:write), puis --setup-pod si nouvelle clé.'
 else if([401,403].includes(status))hint='Vérifie pods:read et pods:write avec --setup-pod.'
 else if(['start','create'].includes(action)&&/no longer available|insufficient gpu|not enough .*gpu|no .*machines? .*available|capacity|insufficient resources|not enough (?:free |available )?(?:gpus?|resources)|no (?:available |free )?gpus?|gpu.*(?:unavailable|not available)/i.test(safe))
  hint='Capacité GPU indisponible sur cet hôte. Réessaie plus tard.'
 return Object.assign(Error(['RunPod '+(action||'lecture')+' HTTP '+status,safe,hint].filter(Boolean).join(' — ')),{status,capacity:hint.startsWith('Capacité')})
}
export function client(){
 let key
 try{
  key=execFileSync('/usr/bin/security',['find-generic-password','-s','OpenCode-Qwen-Pod','-a','runpod','-w'],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim()
 }catch{throw Error('Clé Pod inaccessible. Lance opencode-qwen --setup-pod.')}
 async function request(path,action,method='GET',body,headers={}){
  const r=await fetch('https://api.runpod.io/v2/'+path,{
   method,headers:{Authorization:'Bearer '+key,'Content-Type':'application/json',...headers},
   body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(15000)
  })
  if(!r.ok){
   const problem=await r.json().catch(()=>null)
   throw apiError(r.status,action,problem,key)
  }
  return r.status===204?null:r.json()
 }
 const api=(action,target)=>request('pods/'+target+(action?'/action':''),action,
  action?'POST':'GET',action?{action}:undefined)
 api.list=async()=> (await request('pods')).pods.filter(p=>/^qwen4-auto-[a-f0-9]{8}$/.test(p.name)&&!off(p))
 api.catalog=()=>request('catalog/gpus?include=AVAILABILITY&product=POD&cloud=SECURE','catalog')
 api.create=(body,token)=>request('pods','create','POST',body,{'Idempotency-Key':token})
 api.schedule=(target,stopAt)=>request('pods/'+target,'schedule','PATCH',{stopAt})
 api.saved=saved
 api.remember=remember
 api.remove=target=>request('pods/'+target,'delete','DELETE')
 return api
}

// 150 GB at $0.10/GB/month, rounded up even for a 28-day month.
const diskRate=0.023
const affordable=rate=>Number.isFinite(rate)&&rate>0&&rate<1.20-diskRate
export function candidates({gpus}){
 return gpus.filter(g=>g.manufacturer==='NVIDIA'&&g.secure&&g.memory>=48&&
  ['LOW','MEDIUM','HIGH'].includes(g.availability)&&affordable(g.price?.secure))
  .sort((a,b)=>a.price.secure-b.price.secure)
}
export const describe=g=>g.id+' · '+g.memory+' Go · ~'+(g.price.secure+diskRate).toFixed(3)+' $/h disque compris'
export function podConfig(){
 const key=readFileSync(homedir()+'/.ssh/id_ed25519.pub','utf8').trim().split(/\s+/)
 if(key[0]!=='ssh-ed25519'||!key[1])throw Error('Clé publique SSH invalide.')
 return {
  image:'ghcr.io/rzdrojewski/worker-ollama:083329a90978bac1b5678e13592afaff9f691308',
  args:JSON.stringify({cmd:['/bin/bash','-c','sed -i "s/realpath(hf_hub_download/abspath(hf_hub_download/;s/os.link(path, temp)/os.link(os.path.realpath(path), temp)/" /handler.py && exec /bin/bash /pod.sh']}),
  env:{PUBLIC_KEY:key.slice(0,2).join(' ')}
 }
}
async function fallback(api,base,signal){
 console.error('Recherche sur Secure Cloud…')
 const options=candidates(await api.catalog())
 for(const g of options){
  signal.throwIfAborted()
  const token=crypto.randomUUID()
  const body={name:'qwen4-auto-'+token.slice(0,8),image:base.image,args:base.args,
   env:{PUBLIC_KEY:base.env.PUBLIC_KEY},ports:['22/tcp'],disk:150,cloud:'SECURE',gpu:{id:g.id,count:1}}
  console.error('Essai de '+describe(g)+' · '+body.name)
  try{return await api.create(body,token)}
  catch(e){
   if(e.capacity&&[400,409].includes(e.status))continue
   if(e.status>=400&&e.status<500&&e.status!==408)throw e
   // Replay only this exact request if the creation response was lost.
   try{return await api.create(body,token)}
   catch{throw Error('Création non confirmée. Vérifie immédiatement '+body.name+' sur https://console.runpod.io/pods')}
  }
 }
 throw Error('Aucun GPU NVIDIA disponible avec au moins 48 Go sous 1,20 $/h disque compris.')
}
async function removeTemporary(api,target,sleep){
 for(let i=0;i<3;i++){
  try{await api.remove(target);console.error('Pod temporaire supprimé.');return}
  catch(e){if(e.status===404)return}
  await sleep(1500)
 }
 console.error('Suppression impossible, tentative d’arrêt. Vérifie https://console.runpod.io/pods?id='+target)
 await stop(action=>api(action,target),sleep,target)
}
export function address(state){
 const port=state.runtime?.ports?.find(p=>p.private===22&&p.type==='tcp')
 const host=state.ssh?.direct?.host??port?.ip
 const number=Number(state.ssh?.direct?.port??port?.public)
 if(isIPv4(host)&&Number.isInteger(number)&&number>0&&number<=65535)return {host,port:number}
}
const off=s=>['EXITED','ERROR'].includes(s.status)
async function stop(api,sleep,target){
 console.error('Arrêt du Pod…')
 for(let n=0;n<10;n++){
  try{
   const state=await api()
   if(off(state)){console.error('Pod arrêté.');return}
   if(state.actions?.includes('stop')??['STARTING','PROVISIONING','RUNNING'].includes(state.status)){
    if(off(await api('stop'))){console.error('Pod arrêté.');return}
   }
  }catch(e){console.error(e.message)}
  await sleep(3000)
 }
 throw Error('Arrêt non confirmé, vérifie immédiatement https://console.runpod.io/pods?id='+target)
}
function temporaryId(state){
 if(!/^[a-zA-Z0-9_-]+$/.test(state.id||''))throw Error('Identifiant temporaire invalide, vérifie la console Runpod.')
 console.error('Pod temporaire '+state.id)
 return state.id
}
export async function managed(api,session,signal,sleep=pause){
 let state,resuming=false,opened=false
 {
  const running=await api.list()
  const record=api.saved?.()
  if(running.length===1&&record?.id===running[0].id&&record.until>Date.now()){
   const p=await api(undefined,record.id)
   if(p.status==='RUNNING'&&p.name===record.name&&Date.parse(p.stopAt)===record.until&&affordable(p.cost)){
    signal.throwIfAborted()
    state=await api.schedule(p.id,null)
    if(state.id!==p.id||state.status!=='RUNNING'||state.stopAt!=null)throw Error('Reprise non confirmée. Vérifie le Pod '+p.id)
    resuming=record.cwd===process.cwd()
    console.error('Arrêt annulé, reprise du Pod '+p.id)
   }
  }
  if(running.length&&!state)throw Error('Pod Qwen déjà actif : '+running.map(p=>p.id).join(', ')+'. Vérifie la session en cours avant de relancer.')
 }
 let temporary
 try{
  if(!state){
   state=await fallback(api,(api.config??podConfig)(),signal)
  }
  temporary=temporaryId(state)
  for(let n=0;n<120;n++){
   signal.throwIfAborted()
   if(temporary&&(!affordable(state.cost)||state.gpu?.count!==1||state.disk!==150))
    throw Error('Tarif ou configuration du Pod temporaire non conforme.')
   const endpoint=address(state)
   if(state.status==='RUNNING'&&endpoint)return await session(endpoint,resuming,()=>{opened=true})
   if(off(state))throw Error('Échec du démarrage : '+state.status)
   await sleep(3000,signal)
   state=await api(undefined,temporary)
  }
  throw Error('Délai de connexion SSH dépassé.')
 }finally{
  if(temporary&&opened&&api.schedule){
   try{
    const scheduled=await api.schedule(temporary,new Date(Date.now()+300000).toISOString())
    const until=Date.parse(scheduled.stopAt)
    if(!Number.isFinite(until)||until<=Date.now()||until>Date.now()+301000)throw Error('Délai non confirmé')
    api.remember({id:temporary,name:state.name,until,cwd:process.cwd()})
    console.error('Pod maintenu 5 min. Relance opencode-qwen pour reprendre avant '+new Date(until).toLocaleTimeString()+'.')
   }catch(e){
    console.error('Délai impossible, suppression immédiate.',e.message)
    await removeTemporary(api,temporary,sleep)
   }
  }else if(temporary)await removeTemporary(api,temporary,sleep)

 }
}
export async function connect({host,port},auto,controller,session){
 if(!isIPv4(host)||!Number.isInteger(port)||port<1||port>65535)throw Error('Adresse SSH invalide')
 const dir=mkdtempSync(tmpdir()+'/opencode-qwen-')
 const {signal}=controller
 let ssh
 try{
  console.error('Connexion SSH à '+host+':'+port+'…')
  for(let n=0;n<40;n++){
   signal.throwIfAborted()
   ssh=spawn('/usr/bin/ssh',['-T','-o','ExitOnForwardFailure=yes','-o','ConnectTimeout=7',
    '-o','ServerAliveInterval=15','-o','ServerAliveCountMax=3',
    ...(auto?['-o','BatchMode=yes','-o','StrictHostKeyChecking=accept-new','-o','UserKnownHostsFile='+dir+'/hosts','-i',homedir()+'/.ssh/id_ed25519']:[]),
    '-L','127.0.0.1:18187:127.0.0.1:11434','-p',String(port),'root@'+host,'echo ready && exec sleep infinity'],
    {stdio:['ignore','pipe','inherit']})
   const ready=await new Promise((resolve,reject)=>{
    ssh.once('error',reject)
    ssh.once('exit',()=>resolve(false))
    ssh.stdout.once('data',()=>resolve(true))
    const cancel=()=>ssh.kill()
    signal.addEventListener('abort',cancel,{once:true})
    ssh.once('close',()=>signal.removeEventListener('abort',cancel))
   })
   if(ready)break
   if(!auto||n===39)throw Error('Connexion SSH impossible.')
   await pause(3000,signal)
  }
  ssh.once('exit',()=>controller.abort(Error('Tunnel SSH fermé.')))
  console.error('Attente du chargement de Qwen4 en mémoire GPU…')
  const deadline=Date.now()+20*60_000
  while(Date.now()<deadline){
   signal.throwIfAborted()
   const ps=await fetch('http://127.0.0.1:18187/api/ps',{redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(5000)])}).then(r=>r.json()).catch(()=>null)
   const m=ps?.models?.find(m=>m.size_vram>0&&m.name.startsWith('hf/os-software-qwen4-35b-a3b-uncensored-heretic-v3-gguf:')&&m.name.includes('ud-q4_k_xl'))
   if(m){console.error('Qwen4 prêt.');return await session(m.name)}
   await pause(3000,signal)
  }
  throw Error('Modèle non chargé après 20 minutes.')
 }finally{
  if(ssh?.pid&&ssh.exitCode===null&&!ssh.signalCode){
   const closed=once(ssh,'close')
   ssh.kill()
   await closed
  }
  rmSync(dir,{recursive:true,force:true})
 }
}
