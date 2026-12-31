import http from 'node:http'
import {randomUUID} from 'node:crypto'
import {spawn} from 'node:child_process'
import {fileURLToPath} from 'node:url'

import profile from './profile.json' with {type:'json'}

const models=profile.provider.runpod.models
const requested=process.env.QWEN_CONTEXT?.toLowerCase().replace(/k$/, '')
const selected=!requested || requested==='64' ? 'heretic' : 'heretic-'+requested+'k'
if(!Object.hasOwn(models,selected)){
 console.error('Contexte inconnu. Tailles disponibles : '+Object.values(models).map(m=>m.limit.context/1024).sort((a,b)=>a-b).map(k=>k+'K').join(', '))
 process.exit(2)
}
const modelID='runpod/'+selected
const mock=process.argv[2]==='--mock'
const automatic=process.env.QWEN_AUTO_POD==='1'
const pod=automatic||process.env.QWEN_POD_IP
if(!mock&&!pod)throw Error('Use the opencode-qwen launcher')
const secret=randomUUID()
async function query(input,signal){
 if(mock){
  if(!input.tools?.some(t=>t.function.name==='read'))return {message:{content:'Test'}}
  const result=input.messages.find(m=>m.role==='tool')
  if(!result)return {message:{content:'',tool_calls:[{function:{name:'read',arguments:{filePath:fileURLToPath(new URL('./profile.json',import.meta.url))}}}]}}
  return {message:{content:result.tool_name==='read'&&result.content.includes('65536')?'TEST_LOCAL_OK':'TEST_FAILED'},eval_count:3,prompt_eval_count:10}
 }
 if(pod){
  const res=await fetch('http://127.0.0.1:18187/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...input,model:podModel}),signal,redirect:'error'})
  if(!res.ok)throw Error('Ollama Pod HTTP '+res.status)
  return res.json()
 }

}
function convert(messages){
 const names=new Map()
 return messages.map(m=>{
  let content=m.content??''
  if(Array.isArray(content)) content=content.map(p=>{if(p.type!=='text')throw Error('Texte uniquement');return p.text}).join('\n')
  const result={role:m.role,content}
  if(m.tool_calls)result.tool_calls=m.tool_calls.map(({id,function:f})=>{
   names.set(id,f.name)
   return {function:{name:f.name,arguments:JSON.parse(f.arguments||'{}')}}
  })
  if(m.role==='tool') result.tool_name=names.get(m.tool_call_id)
  return result
 })
}
const server=http.createServer(async(req,res)=>{
 if(req.headers.authorization!=='Bearer '+secret||req.url!=='/v1/chat/completions'||req.method!=='POST')return res.writeHead(403).end()
 const ac=new AbortController()
 res.on('close',()=>ac.abort())
 try{
  let raw='';req.setEncoding('utf8')
  for await(const part of req)raw+=part
  const p=JSON.parse(raw)
  if(!Object.hasOwn(models,p.model))throw new Error('Modèle inconnu')
  const input={messages:convert(p.messages),stream:false,tools:p.tools?.map(({type,function:f})=>({type,function:f})),options:{num_ctx:models[p.model].limit.context,num_predict:Math.min(p.max_tokens??p.max_completion_tokens??8192,8192),temperature:p.temperature??0.6}}
  const r=await query(input,AbortSignal.any([ac.signal,AbortSignal.timeout(620000)]))
  const calls=r.message.tool_calls?.map(({function:f},index)=>({index,id:'call_'+randomUUID(),type:'function',function:{name:f.name,arguments:typeof f.arguments==='string'?f.arguments:JSON.stringify(f.arguments)}}))
  const message={role:'assistant',content:r.message.content||'',tool_calls:calls}
  const finish_reason=calls?.length?'tool_calls':r.done_reason==='length'?'length':'stop'
  const meta={id:'chatcmpl-'+randomUUID(),created:Math.floor(Date.now()/1000),model:p.model}
  const usage={prompt_tokens:r.prompt_eval_count||0,completion_tokens:r.eval_count||0}
  usage.total_tokens=usage.prompt_tokens+usage.completion_tokens
  if(p.stream){
   res.writeHead(200,{'Content-Type':'text/event-stream'})
   const chunk=(delta,reason,stats)=>res.write('data: '+JSON.stringify({...meta,object:'chat.completion.chunk',choices:[{index:0,delta,finish_reason:reason}],usage:stats})+'\n\n')
   chunk(message,null);chunk({},finish_reason,usage);res.end('data: [DONE]\n\n')
  }else res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({...meta,object:'chat.completion',choices:[{index:0,message,finish_reason}],usage}))
 }catch(e){res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({error:{message:e.message}}))}
})
let podModel
const controller=new AbortController()
const {signal}=controller
async function launch(name,resume=false,opened=()=>{}){
 signal.throwIfAborted()
 podModel=name
 const env={...process.env,LOCAL_PROXY_KEY:secret,OPENCODE_CONFIG:fileURLToPath(new URL('./profile.json',import.meta.url))}
 for(const k of ['QWEN_AUTO_POD','QWEN_POD_IP','QWEN_POD_PORT'])delete env[k]
 const child=spawn('opencode',mock?['run','-m',modelID,'Test local']:[...(resume?['--continue']:[]),'-m',modelID],{env,stdio:'inherit'})
 child.once('spawn',opened)
 const cancel=()=>{
  child.kill('SIGTERM')
  setTimeout(()=>child.kill('SIGKILL'),4000).unref()
 }
 signal.addEventListener('abort',cancel,{once:true})
 try{
  process.exitCode=await new Promise((resolve,reject)=>{
   child.once('error',reject)
   child.once('exit',code=>resolve(code??130))
  })
  signal.throwIfAborted()
 }finally{signal.removeEventListener('abort',cancel)}
}
for(const sig of ['SIGINT','SIGTERM','SIGHUP'])process.on(sig,()=>controller.abort(Error('Interruption '+sig)))
try{
 await new Promise((resolve,reject)=>{
  server.once('error',reject)
  server.listen(18186,'127.0.0.1',resolve)
 })
 if(pod&&!mock){
  const {client,managed,connect}=await import('./pod.mjs')
  const session=(endpoint,resume,opened)=>connect(endpoint,automatic,controller,name=>launch(name,resume,opened))
  if(automatic)await managed(client(),session,signal)
  else await session({host:pod,port:Number(process.env.QWEN_POD_PORT)})
 }else await launch()
}catch(e){
 console.error(e.message)
 process.exitCode=1
}finally{
 server.close()
 server.closeAllConnections()
}
