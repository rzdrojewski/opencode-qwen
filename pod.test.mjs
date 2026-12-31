import test from 'node:test'
import assert from 'node:assert/strict'
import {managed,address} from './pod.mjs'
const stopped={status:'EXITED'}
const active={status:'RUNNING',ssh:{direct:{host:'192.0.2.1',port:12345}}}
const sleep=async()=>{}
const endpoint={host:'192.0.2.1',port:12345}
test('port TCP de secours',()=>assert.deepEqual(address({runtime:{ports:[{private:22,public:12345,type:'tcp',ip:endpoint.host}]}}),endpoint))
const config=()=>({image:'test',args:'test',env:{PUBLIC_KEY:'test'}})
import {apiError} from './pod.mjs'
test('400 affiche le motif RunPod et masque les secrets',()=>{
 const err=apiError(400,'start',{detail:'Not enough free GPUs on machine. test-secret rpa_hidden'},'test-secret')
 assert.equal(err.status,400)
 assert.match(err.message,/Not enough free GPUs/)
 assert.match(err.message,/Capacité GPU/)
 assert.doesNotMatch(err.message,/test-secret|rpa_hidden/)
})
test('400 sans détail ne suppose pas de panne GPU',()=>{
 assert.equal(apiError(400,'start',null,'secret').message,'RunPod start HTTP 400')
 assert.match(apiError(400,'start',{title:'Bad Request',detail:'Insufficient balance'},'secret').message,/Insufficient balance/)
})
test('Pod supprimé : création autonome puis suppression du seul Pod temporaire',async()=>{
 const api=async()=>{throw apiError(404,'',{detail:'pod not found'},'dummy')}
 api.list=async()=>[]
 api.config=config
 api.catalog=async()=>({gpus:[{id:'A40',manufacturer:'NVIDIA',secure:true,memory:48,availability:'LOW',price:{secure:.59}}]})
 api.create=async b=>{
  assert.ok(b.image&&b.args&&b.env.PUBLIC_KEY)
  return {...active,id:'temp',disk:150,cost:.59,gpu:b.gpu}
 }
 const removed=[]
 api.remove=async id=>removed.push(id)
 assert.deepEqual(await managed(api,x=>x,new AbortController().signal,sleep),endpoint)
 assert.deepEqual(removed,['temp'])
})

import {collect} from './grace.mjs'
test('arrêt après cinq minutes, reprise et nouveau délai',async()=>{
 let record,removed=0,created=0
 const pod={...active,name:'qwen4-auto-12345678',id:'tmp',disk:150,cost:.59,gpu:{count:1}}
 const api=Object.assign(async()=>pod,{
  config,list:async()=>created?[pod]:[],
  saved:()=>record,remember:r=>{record=r},
  catalog:async()=>({gpus:[{id:'A40',manufacturer:'NVIDIA',secure:true,memory:48,availability:'LOW',price:{secure:.59}}]}),
  create:async()=>{created++;return pod},
  schedule:async(id,t)=>{assert.equal(id,pod.id);pod.stopAt=t;return pod},
  remove:async()=>removed++
 })
 const run=resume=>managed(api,async(addr,continued,opened)=>{
  assert.equal(continued,resume)
  assert.equal(pod.stopAt??null,null)
  opened()
  if(resume)await collect(api,pod.id,record.until,api.saved,sleep)
 },new AbortController().signal,sleep)
 await run(false)
 assert.ok(Math.abs(record.until-Date.now()-300000)<2000)
 await run(true)
 assert.equal(created,1)
 assert.equal(removed,0)
 assert.ok(pod.stopAt)
 pod.status='EXITED'
 await collect(api,pod.id,record.until,api.saved,sleep)
 assert.equal(removed,1)
})

import {candidates} from './pod.mjs'
test('filters capacity, memory and price including disk before sorting',()=>{
 const gpu={manufacturer:'NVIDIA',secure:true,memory:48,availability:'LOW',price:{secure:.59}}
 const gpus=[{...gpu,price:{secure:1.10}},gpu,{...gpu,memory:24},{...gpu,availability:'NONE'},{...gpu,price:{secure:1.18}}]
 assert.deepEqual(candidates({gpus}).map(g=>g.price.secure),[.59,1.10])
})
