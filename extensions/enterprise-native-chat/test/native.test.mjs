import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { LlmRuntime, attributionHeaders } from '@deepseek-ai/dsh-llm'
import { NativeChatAdapter } from '../adapter.js'

const ibm = {
  service:'watsonx', region:'us-south', account:'fixture-a', scope:'project',
  scopeId:'00000000-0000-0000-0000-000000000000', kind:'model', target:'fixture/model',
  alias:'sample', sessionId:'synthetic-session', stream:false,
}
const oci = {
  ...ibm, service:'oci', region:'us-chicago-1', scope:'compartment',
  scopeId:'ocid1.compartment.oc1..synthetic', target:'synthetic.model',
}
const text = value => ({type:'text',text:value})
const user = value => ({role:'user',content:[text(value)]})
const answer = value => ({choices:[{index:0, message:{role:'assistant',content:value},finish_reason:'stop'}]})
const generic = value => ({index:0, message:{role:'ASSISTANT',content:[{type:'TEXT',text:value}]}})
const frames = async function *(...items) { yield* items }
const collect = async stream => Array.fromAsync(stream)
const reason = chunks => chunks.at(-1).reason
const code = chunks => reason(chunks).failure?.code

// One explicitly armed synthetic approval per request. No credentials,
// external SDK, sockets, profiles, provider processes, or production traffic.
async function fixture(t, selected=ibm, overrides={}) {
  const ctx = new Context()
  t.after(()=>ctx.fiber.dispose())
  await ctx.plugin(LlmRuntime)
  const ac=new AbortController()
  const state = { approvals:0,leases:0,signs:0,requests:[],permits:0,reply:()=>answer('yes') }
  const grant = Object.freeze({
    selection:Object.freeze({...selected}),signal:ac.signal,expiresAtMs:Date.now()+600000,
    consume(request) {
      state.approvals++
      if (!state.permits) return false
      state.permits--
      state.approved=request
      return true
    },
    async iamClient() {
      state.leases++
      return Object.freeze({ expiresAtMs:Date.now()+60000,chat:send })
    },
    async signedOciChat(request,signal) { state.signs++; return send(request,signal) },
    ...overrides,
  })
  function send(request,signal) {
    assert.equal(request,state.approved)
    assert(Object.isFrozen(request.body))
    assert.equal(signal.aborted,false)
    state.requests.push(request)
    return state.reply(request,signal)
  }
  state.current=grant
  const adapter = new NativeChatAdapter(()=>state.current)
  const dispose=ctx.llm.registerAdapter([adapter.provider],adapter)
  const config={provider:adapter.provider,model:selected.alias}
  function prepare(controls={}) { return ctx.llm.prepareCall({...config,...controls}) }
  async function ask({ permit=true, controls={}, ...input }={}) {
    const call = await prepare(controls)
    if (permit) state.permits++
    return collect(call.stream({...call.config, sessionId:selected.sessionId, messages:[user('test')], ...input}))
  }
  return {state,grant,ac,ctx,config,prepare,adapter,dispose,ask}
}

test('registration and exact DSH preparation are inert; no catalog, no default model, no retried dispatch', async t=>{
  const {ctx,prepare,config,state,dispose}=await fixture(t)
  assert.deepEqual(await ctx.llm.listModels(config.provider),[])
  await assert.rejects(prepare({model:'other'}),{code:'UNKNOWN_MODEL'})
  const call=await prepare()
  assert.equal(call.retryPolicy.maxRetries,0)
  assert.equal(state.approvals+state.leases+state.signs,0)
  const input={...call.config,sessionId:ibm.sessionId,messages:[user('test')]}
  assert.equal(code(await collect(call.stream(input))),'AUTH')
  assert.throws(()=>call.stream(input),{code:'INVALID_PREPARED_CALL'})
  assert.equal(state.requests.length+state.leases,0)
  dispose()
  await assert.rejects(prepare(),{code:'NO_ADAPTER'})
})

test('project and space routes: exact native model selector, system and text; no metadata copied', async t=>{
  for (const scope of ['project','space']) {
    const {ask,state}=await fixture(t,{...ibm,scope})
    const chunks=await ask({system:'instruction',controls:{temperature:0,maxTokens:55}})
    const [request]=state.requests
    assert.equal(request.origin,'https://us-south.ml.cloud.ibm.com')
    assert.equal(request.path,'/ml/v1/text/chat?version=2024-03-14')
    assert.equal(request.method,'POST')
    assert.deepEqual(request.headers,{...attributionHeaders(),'content-type':'application/json',accept:'application/json'})
    assert.deepEqual(request.body,{[scope+'_id']:ibm.scopeId,model_id:ibm.target,max_tokens:55,temperature:0,
      messages:[{role:'system',content:'instruction'},{role:'user',content:'test'}]})
    assert.deepEqual(chunks.map(x=>x.type),['block-start','text-delta','block-end','finish'])
    assert.deepEqual(chunks[2].block,text('yes'))
    assert.equal(reason(chunks).kind,'stop')
    assert.equal(state.signs,0)
  }
})

test('IBM deployment has a distinct URL, no guessed scope fields; streamed text and a usage-only tail',async t=>{
  const deployment='00000000-0000-0000-0000-000000000001'
  const {ask,state}=await fixture(t,{...ibm,scope:'space',kind:'deployment',target:deployment,stream:true,region:'jp-tok'})
  state.reply=()=>frames(
    {choices:[{delta:{role:'assistant'}}]}, {choices:[{delta:{content:'a'}}]},
    {choices:[{delta:{content:'b'},finish_reason:'length'}]},
    {choices:[],usage:{prompt_tokens:4,completion_tokens:2}},
  )
  const chunks=await ask()
  const [r]=state.requests
  assert.equal(r.origin,'https://jp-tok.ml.cloud.ibm.com')
  assert.equal(r.path,'/ml/v1/deployments/'+deployment+'/text/chat_stream?version=2024-03-14')
  assert.equal(r.headers.accept,'text/event-stream')
  assert.deepEqual(Object.keys(r.body).sort(),['max_tokens','messages'])
  assert.equal(chunks.at(-3).block.text,'ab')
  assert.deepEqual(chunks.at(-2).usage,{inputTokens:4,outputTokens:2})
  assert.equal(reason(chunks).kind,'max-tokens')
})

test('IAM client reused only for the same generation, refreshed before expiry, invalidated after 401',async t=>{
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  const a=await fixture(t)
  const b=await fixture(t,{...ibm,account:'fixture-b',region:'eu-de'})
  await a.ask(); await a.ask(); await b.ask()
  assert.deepEqual([a.state.leases,b.state.leases],[1,1])
  now+=31000
  await a.ask()
  assert.equal(a.state.leases,2)
  a.state.reply=()=>{throw {statusCode:401}}
  assert.equal(code(await a.ask()),'AUTH')
  assert.equal(a.state.requests.length,4)
  a.state.reply=()=>answer('new')
  await a.ask()
  assert.deepEqual([a.state.leases,b.state.leases],[3,1])
  assert.equal(b.state.requests[0].origin,'https://eu-de.ml.cloud.ibm.com')
})

test('OCI on-demand: native GENERIC body, conversation roles, provider usage and one signer call per approval',async t=>{
  const {ask,state,config}=await fixture(t,oci)
  state.reply=()=>({modelId:oci.target,chatResponse:{apiFormat:'GENERIC',
    choices:[{...generic('yes'),finishReason:'stop'}],usage:{promptTokens:9,completionTokens:1}}})
  const chunks=await ask({messages:[user('q'),{role:'assistant',content:[text('r')],source:{...config,kind:'model'}},user('new')]})
  const r=state.requests[0]
  assert.equal(r.origin,'https://inference.generativeai.us-chicago-1.oci.oraclecloud.com')
  assert.equal(r.path,'/20231130/actions/chat')
  assert.equal(r.headers['user-agent'],attributionHeaders()['user-agent'])
  assert.deepEqual(r.body,{compartmentId:oci.scopeId,servingMode:{servingType:'ON_DEMAND',modelId:oci.target},
    chatRequest:{apiFormat:'GENERIC',messages:['USER','ASSISTANT','USER'].map((role,i)=>({
      role,content:[{type:'TEXT',text:['q','r','new'][i]}]})),isStream:false,maxTokens:1024}})
  assert.equal(chunks.at(-3).block.text,'yes')
  assert.deepEqual(chunks.at(-2).usage,{inputTokens:9,outputTokens:1})
  await ask()
  assert.deepEqual([state.signs,state.leases],[2,0])
  assert.equal(code(await ask({permit:false})),'AUTH')
  assert.equal(state.signs,2)
})

test('OCI dedicated endpoint: final summary is not emitted twice',async t=>{
  const target='ocid1.generativeaiendpoint.oc1.us-chicago-1.synthetic'
  const {ask,state}=await fixture(t,{...oci,stream:true,kind:'endpoint',target})
  state.reply=()=>frames(generic('A'),generic('B'),{...generic('AB'),finishReason:'stop'})
  const chunks=await ask()
  assert.deepEqual(state.requests[0].body.servingMode,{servingType:'DEDICATED',endpointId:target})
  assert.equal(state.requests[0].body.chatRequest.isStream,true)
  assert.deepEqual(chunks.filter(c=>c.type==='text-delta').map(c=>c.text),['A','B'])
  assert.equal(chunks.at(-2).block.text,'AB')
  assert.equal(reason(chunks).kind,'stop')
})

test('invalid region, extra configuration, cross-region endpoint and ambiguous placement are rejected before registration',async t=>{
  for (const bad of [{...ibm,region:'not-enabled'},{...ibm,baseURL:'not-a-destination'},
    {...ibm,scope:'compartment'},{...ibm,kind:'deployment',target:ibm.scopeId},
    {...oci,kind:'endpoint',target:'ocid1.generativeaiendpoint.oc1.eu-frankfurt-1.synthetic'},
    {...oci,target:'other/path'},{...ibm,account:'account:secret'}]) {
    const region = bad.region==='not-enabled' || bad.kind==='endpoint'
    const expected = region ? 'NATIVE_REGION_NOT_ENABLED' : 'INVALID_CONFIG'
    await assert.rejects(fixture(t,bad),error=>error.code===expected &&
      !/not-enabled|not-a-destination|secret|synthetic/.test(error.message))
  }
})

test('wrong session, auxiliary requests, tool declarations and nontext do not reach the approval callback', async t=>{
  const {ask,state}=await fixture(t)
  for(const input of [{sessionId:'different'},{purpose:'other'},
    {tools:[{name:'unused',parameters:{},description:'test'}]},{messages:[{role:'user',content:[{type:'reasoning',text:'ignored'}]}]}]) {
    const chunks=await ask(input)
    assert.equal(reason(chunks).kind,'error')
  }
  assert.equal(state.approvals+state.leases+state.requests.length,0)
})

test('selection replacement before dispatch or while obtaining IAM client prevents any invocation',async t=>{
  const a=await fixture(t)
  const prepared=await a.prepare()
  a.state.current=Object.freeze({...a.grant})
  const chunks=await collect(prepared.stream({...a.config,sessionId:ibm.sessionId,messages:[user('x')]}))
  assert.equal(code(chunks),'AUTH')
  assert.equal(a.state.approvals,0)
  const b=await fixture(t,ibm,{iamClient:async()=>{b.state.current=undefined;return Object.freeze({
    expiresAtMs:Date.now()+600000,chat:()=>assert.fail()})}})
  assert.equal(code(await b.ask()),'AUTH')
  assert.equal(b.state.requests.length,0)
})

test('quota is not a general rate limit; authorization, ambiguous 404 and network timeout remain distinct and redacted',async t=>{
  for (const [route,metadata,expected] of [
    [ibm,{status:403,result:{errors:[{code:'token_quota_reached'}]}},'QUOTA'],
    [oci,{statusCode:400,serviceCode:'QuotaExceeded'},'QUOTA'],
    [ibm,{statusCode:429},'RATE_LIMIT'],[oci,{statusCode:429,serviceCode:'TooManyRequests'},'RATE_LIMIT'],
    [oci,{statusCode:401,serviceCode:'NotAuthenticated'},'AUTH'],[ibm,{status:403},'AUTH'],
    [oci,{statusCode:404,serviceCode:'NotAuthorizedOrNotFound'},'HTTP_404'],
    [oci,{statusCode:504},'TIMEOUT'],[ibm,{code:'ETIMEDOUT'},'TIMEOUT'],
  ]) {
    const {state,ask}=await fixture(t,route)
    state.reply=()=>{throw Object.assign(new Error('NEVER_RETURN_THIS'),metadata,{headers:'NEVER_RETURN_THIS'})}
    const result=await ask()
    assert.equal(code(result),expected)
    assert.equal(result.length,1)
    assert.doesNotMatch(JSON.stringify(result),/NEVER_RETURN_THIS|fixture|compartment|test/)
    assert.equal(state.requests.length,1)
  }
})

test('incomplete, wrong-model, tool, refusal, extra choice and post-terminal output cannot be success',async t=>{
  const {state,ask}=await fixture(t,{...ibm,stream:true})
  const textFrame={choices:[{index:0,delta:{content:'partial'}}]}
  const last={choices:[{finish_reason:'stop'}]}
  for(const items of [
    [textFrame],[last],[{...textFrame,model_id:'other'},last],
    [textFrame,{choices:[{delta:{tool_calls:[{}]},finish_reason:'stop'}]}],
    [textFrame,{choices:[{delta:{refusal:'HIDDEN'},finish_reason:'stop'}]}],
    [textFrame,{choices:[{finish_reason:'stop'},{finish_reason:'stop'}]}],
    [textFrame,last,textFrame],[textFrame,{errors:[{message:'HIDDEN'}]}],
  ]){
    state.reply=()=>frames(...items)
    const chunks=await ask()
    assert.equal(code(chunks),'INVALID_RESPONSE')
    assert.equal(chunks.filter(c=>c.type==='finish').length,1)
    assert.doesNotMatch(JSON.stringify(chunks),/HIDDEN/)
  }
})

test('aborting while waiting on a stalled SDK response ends the call without a retry',async t=>{
  const {state,ask}=await fixture(t,oci)
  const ac=new AbortController()
  const hit=Promise.withResolvers()
  state.reply=(_,signal)=>{hit.resolve(signal);return new Promise(()=>{})}
  const result=ask({signal:ac.signal})
  const sdkSignal=await hit.promise
  ac.abort()
  const chunks=await result
  assert.equal(sdkSignal.aborted,true)
  assert.equal(reason(chunks).kind,'aborted')
  assert.equal(state.signs,1)
})

test('revoked grant interrupts a stalled iterator and suppresses a late response',async t=>{
  const {state,ask,ac}=await fixture(t,{...oci,stream:true})
  const hit=Promise.withResolvers()
  const stale=Promise.withResolvers()
  let cleaned=false
  state.reply=()=>({[Symbol.asyncIterator](){return {
    next(){hit.resolve();return stale.promise},
    return(){cleaned=true;return {done:true}},
  }}})
  const result=ask()
  await hit.promise
  ac.abort()
  const chunks=await result
  stale.resolve({value:generic('late'),done:false})
  assert.equal(code(chunks),'AUTH')
  assert.equal(chunks.length,1)
  assert.equal(cleaned,true)
  await assert.rejects(ask(),{code:'AUTH'})
  assert.equal(state.signs,1)
})

test('an expired or missing IAM lease cannot submit; unknown response shapes are rejected',async t=>{
  const stale=await fixture(t,ibm,{iamClient:async()=>Object.freeze({
    expiresAtMs:Date.now()-1,chat:()=>assert.fail()})})
  assert.equal(code(await stale.ask()),'AUTH')
  const bad=await fixture(t,oci)
  bad.state.reply=()=>({chatResponse:{apiFormat:'COHERE',text:'HIDDEN'}})
  assert.equal(code(await bad.ask()),'INVALID_RESPONSE')
})

test('a different OCI closing echo, even if plausible text, cannot silently replace or extend the stream',async t=>{
  const {state,ask}=await fixture(t,{...oci,stream:true})
  state.reply=()=>frames(generic('partial'),{...generic('NOT_A_REPEAT'),finishReason:'stop'})
  const chunks=await ask()
  assert.equal(code(chunks),'INVALID_RESPONSE')
  assert.doesNotMatch(JSON.stringify(chunks),/NOT_A_REPEAT/)
})

test('no send if a permission was for different text; only the exact approved projection is immutable',async t=>{
  let available=true
  const x=await fixture(t,ibm,{consume:request=>{
    if (!available || request.body.messages.at(-1).content !== 'expected') return false
    available=false
    x.state.approved=request
    return true
  }})
  assert.equal(code(await x.ask()),'AUTH')
  assert.equal(x.state.leases,0)
  const plain={messages:[user('expected')]}
  const sent=await x.ask(plain)
  assert.equal(reason(sent).kind,'stop')
  const projected=x.state.requests[0]
  assert(Object.isFrozen(projected.body.messages[0]))
  assert.throws(()=>{projected.body.messages[0].content='other'},TypeError)
  assert.equal(code(await x.ask(plain)),'AUTH')
  assert.equal(x.state.requests.length,1)
  assert.equal(JSON.stringify(x.adapter),'{}')
})

test('a retired authorization cannot be resurrected by reusing its old object',async t=>{
  const x=await fixture(t)
  assert.equal(reason(await x.ask()).kind,'stop')
  x.state.current=undefined
  await assert.rejects(x.prepare(),{code:'AUTH'})
  x.state.current=x.grant
  await assert.rejects(x.prepare(),{code:'AUTH'})
  assert.equal(x.state.requests.length,1)
})
