import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { createRouterServer } from '../src/server.mjs';

async function listen(server, t) {
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => server.close());
  return 'http://127.0.0.1:' + server.address().port;
}
const tools = [{name:'probe', input_schema:{type:'object',properties:{}}}];
for (const stream of [true,false]) {
  test('Gateway external only, failover, tools & stop, stream=' + stream, async t => {
    const hits = [];
    const upstream = http.createServer(async(req,res) => {
      let raw='';
      for await (const chunk of req) raw+=chunk;
      const key=req.headers['x-api-key'];
      hits.push({key, auth:req.headers.authorization, body:JSON.parse(raw)});
      if (key !== 'ok') {
        res.writeHead(429);
        return res.end('quota');
      }
      const block={type:'tool_use',id:'t1',name:'probe',input:{x:1}};
      if (!stream) res.setHeader('content-type','application/json');
      if (!stream) return res.end(JSON.stringify({content:[block],stop_reason:'tool_use'}));
      res.writeHead(200,{'content-type':'text/event-stream'});
      for (const event of [
        {type:'message_start',message:{model:'mock',usage:{input_tokens:12}}},
        {type:'content_block_start',index:0,content_block:{...block,input:{}}},
        {type:'content_block_delta',index:0,delta:{type:'input_json_delta',partial_json:'{"x":1}'}},
        {type:'content_block_stop',index:0},
        {type:'message_delta',delta:{stop_reason:'tool_use'},usage:{output_tokens:3}},
        {type:'message_stop'},
      ]) res.write('event: '+ event.type +'\ndata: '+JSON.stringify(event)+'\n\n');
      res.end();
    });
    const baseUrl=await listen(upstream,t);
    const configPath=path.join(fs.mkdtempSync(path.join(os.tmpdir(),'qr-gateway-')),'config.json');
    const providers=['main','limit','ok'].map((key,i)=>({
      id:key,name:key,type:'anthropic-api',isMainFallback:i===0, model:'mock',
      priority:i+1,baseUrl,apiKeys:[{key,id:key}],
    }));
    fs.writeFileSync(configPath,JSON.stringify({routing:{mode:'claude_main',blockMainFallback:false},providers}));
    const {server,configStore,state}=createRouterServer({configPath});
    const url=await listen(server,t);
    const send=(extra={})=>fetch(url+'/v1/messages?beta=true',{method:'POST',
      headers:{authorization:'Bearer client-only',...extra},
      body:JSON.stringify({stream,model:'claude',tools,messages:[{role:'user',content:'probe'}]})});
    assert.equal((await (await fetch(url+'/api/ping')).json()).gatewayExternalOnly,true);
    assert.equal((await send({origin:'https://example.org'})).status,403);
    const res=await send();
    assert.equal(res.status,200);
    const body=await res.text();
    assert.match(body,/tool_use/);
    assert.match(body,/probe/);
    if (stream) assert.match(body,/"input_tokens":12/);
    assert.deepEqual(hits.map(h=>h.key),['limit','ok']);
    assert.ok(hits.every(h=>!h.auth && h.body.tools[0].name==='probe'));
    assert.equal(state.history[0].activeProviderName,'ok');
    configStore.get().providers.find(p=>p.id==='ok').enabled=false;
    const fail=await send();
    assert.equal(fail.status,503);
    assert.match((await fail.json()).error.message,/Gateway/);
    assert.equal(hits.length,2);
    assert.equal(state.history[0].status,'failed');
    assert.equal(state.stats.mainFallbackHandled,0);
  });
}