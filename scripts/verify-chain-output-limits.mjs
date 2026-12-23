import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import {buildStepRequest} from '@tripsync/chain-runtime';

const source=readFileSync('packages/chain-runtime/index.js','utf8');
const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
async function run(responses,{schema,validate,thinkingLevel,timeout}={}) {
  const calls=[],outputs=[];
  class GoogleGenAI {
    models={generateContent:async request=>{
      calls.push(structuredClone(request));
      const next=responses.shift();
      if(next instanceof Error)throw next;
      assert.ok(next,'Unexpected additional provider request');
      return next;
    }};
  }
  const loaded={exports:{}};
  vm.runInNewContext(code,{module:loaded,exports:loaded.exports,performance,console,require:name=>{
    if(name==='@google/genai')return {GoogleGenAI};
    if(name==='./prompt.js')return {buildStepRequest};
    throw Error(name);
  }});
  const result=loaded.exports.executeChain({steps:[{id:'step',name:'Plan',prompt:'Use {{input}}'}],input:'Fourteen days and booked transport',apiKey:'fixture',model:'fixture',schema,validate,thinkingLevel,timeout,onStep:async output=>outputs.push(output)});
  return {result,calls,outputs};
}
const response=(finishReason,text)=>({candidates:[{finishReason}],text,modelVersion:'fixture',usageMetadata:{thoughtsTokenCount:4000,candidatesTokenCount:0}});
const normal=await run([response('STOP','Complete summary')]);
await normal.result;assert.equal(normal.calls.length,1);assert.equal(normal.outputs.length,1);
const recovered=await run([response('MAX_TOKENS','DO NOT SAVE partial'),response('STOP','Complete summary')]);
await recovered.result;assert.deepEqual(recovered.calls.map(c=>c.config.maxOutputTokens),[4000,16000]);
assert.equal(recovered.calls[0].contents[0].parts[0].text,recovered.calls[1].contents[0].parts[0].text);
assert.equal(recovered.outputs.length,1);assert.equal(recovered.outputs[0].text,'Complete summary');
const longTrip=await run([response('MAX_TOKENS','partial'),response('STOP','Complete summary')],{thinkingLevel:'LOW',timeout:90000});
await longTrip.result;
assert.ok(longTrip.calls.every(c=>c.config.thinkingConfig.thinkingLevel==='LOW'&&c.config.httpOptions.timeout===90000));
assert.equal(normal.calls[0].config.thinkingConfig,undefined);
let validations=0;
const final=await run([response('MAX_TOKENS','partial JSON'),response('STOP','{"activities":[]}')],{schema:{type:'object'},validate:()=>{validations++;}});
await final.result;assert.deepEqual(final.calls.map(c=>c.config.maxOutputTokens),[16000,32000]);assert.equal(validations,1);
assert.deepEqual(final.calls[0].config.httpOptions,final.calls[1].config.httpOptions);
for(const reason of ['SAFETY','RECITATION','STOP']) {
  const failed=await run([response(reason,'')]);
  await assert.rejects(failed.result,error=>error.code==='INCOMPLETE_CHAIN_STEP'&&error.details.finishReason===reason);
  assert.equal(failed.calls.length,1);assert.equal(failed.outputs.length,0);
}
const exhausted=await run([response('MAX_TOKENS','private partial'),response('MAX_TOKENS','private partial again')]);
await assert.rejects(exhausted.result,error=>error.details.finishReason==='MAX_TOKENS'&&!JSON.stringify(error.details).includes('private'));
assert.equal(exhausted.calls.length,2);assert.equal(exhausted.outputs.length,0);
const unavailable=await run([Error('Provider unavailable')]);
await assert.rejects(unavailable.result,/Provider unavailable/);assert.equal(unavailable.calls.length,1);
const invalid=await run([response('STOP','invalid JSON')],{schema:{type:'object'},validate:()=>{throw Error('Invalid itinerary');}});
await assert.rejects(invalid.result,/Invalid itinerary/);assert.equal(invalid.outputs.length,0);
console.log('PASS: bounded truncation recovery, unchanged prompts/schema, no partial persistence, one final validation, no safety/HTTP retries, and content-free incomplete-response diagnostics.');
