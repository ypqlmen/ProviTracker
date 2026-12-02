import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {workbookIdentity} from '../chrome_extension/identity.js';
import {traceStep,diagnosticReport,failureReason} from '../chrome_extension/diagnostics.js';
import {officeStep} from '../chrome_extension/office_ui.js';
import {validReceipt} from '../chrome_extension/receipt.js';
const url='https://5rmarketing-my.sharepoint.com/a?sourcedoc={00000000-0000-4000-8000-000000000001}';
const version=JSON.parse(fs.readFileSync('chrome_extension/manifest.json','utf8')).version;
const next=version.split('.');next[next.length-1]=Number(next.at(-1))+1;
const upgraded=next.join('.');
const registration={requestId:'request-a',registrationId:'sale-a',orderNumber:'BISS'};
const receipt={success:true,status:'registered',scriptVersion:4,worksheetName:'Salg ÆØÅ',worksheetId:'sheet-1',row:123,...registration};
assert(validReceipt(receipt,registration));
assert(validReceipt({...receipt,row:10},registration));
for(const [key,value] of [['requestId','stale'],['registrationId','sale-b'],['orderNumber','other'],['row',3],['row',1048577],['row',1.5],['scriptVersion',2],['scriptVersion',3],['worksheetName',''],['worksheetId',''],['success',1]]) assert(!validReceipt({...receipt,[key]:value},registration));
const source=fs.readFileSync('chrome_extension/background.js','utf8').replace(/^import .*;$/gm,'');
function fixture({existingDialog=false,reverts=0,wrongDialog=false,waiting=null,injectionError=false,hangAt=null}={}){
 const calls=[],phases=[],intervals=[],timeouts=[];let native,currentUrl=url,nextReceipt=receipt,frozen=false,discarded=false,updated,removed;const stored={};let dialog=existingDialog,remainingReverts=reverts;
 const event=()=>({addListener(){}});
 const port={postMessage:m=>calls.push(m),onDisconnect:event(),onMessage:{addListener:fn=>native=fn}};
 const frames=[{frameId:0,parentFrameId:-1,url},{frameId:1,parentFrameId:0,url:'https://euc-excel.officeapps.live.com/x'},
 {frameId:2,parentFrameId:1,url:'https://fa000000043.mro1cdnstorage.public.onecdn.static.microsoft/x/sdx/fa000000043/1/en-us_web/index.html#/edit'},
 {frameId:3,parentFrameId:1,url:'https://fa000000043.mro1cdnstorage.public.onecdn.static.microsoft/x/sdx/fa000000043/1/en-us_web/dialog.html'},
 {frameId:4,parentFrameId:0,url:'https://fa000000043.mro1cdnstorage.public.onecdn.static.microsoft/x/sdx/fa000000043/1/en-us_web/index.html'}];
 let clock=0;
 const installStep=()=>{};
 vm.runInNewContext(source,{workbookIdentity,traceStep,diagnosticReport,failureReason,officeStep,installStep,validReceipt,URL,crypto,TextEncoder,Date:{now:()=>clock},
 fetch:async()=>({ok:true,text:async()=>fs.readFileSync('chrome_extension/excel_online_sales_registration_v4.ts','utf8')}),
 setInterval:fn=>{intervals.push(fn);return fn},clearInterval(){},setTimeout:fn=>{timeouts.push(fn);return fn},clearTimeout(){},
 chrome:{runtime:{getManifest:()=>({version}),getURL:path=>path,reload:()=>calls.push('reload'),connectNative:()=>port,onMessage:event(),onStartup:event(),onInstalled:event()},
 storage:{local:{get:async key=>({[key]:typeof stored==='undefined'?undefined:stored[key]}),set:async data=>Object.assign(stored,data)},session:{get:async key=>({[key]:stored[key]}),set:async values=>Object.assign(stored,values),remove:async key=>delete stored[key]}},
 tabs:{onUpdated:{addListener:fn=>updated=fn},onRemoved:{addListener:fn=>removed=fn},query:async()=>[{id:7,url,autoDiscardable:true,frozen,discarded}],get:async()=>({id:7,url:currentUrl,active:false,frozen,discarded}),sendMessage:async()=>{},update:async(id,value)=>{assert.equal(id,7);assert.equal(Object.keys(value).join(','),'autoDiscardable','never activate, reload or navigate the workbook');calls.push({protection:value.autoDiscardable});}},
 webNavigation:{getAllFrames:async()=>frames.filter(f=>f.frameId!==3 || dialog)},scripting:{executeScript:async input=>{
 if(input.func?.name==='keepDocumentAwake')return [{result:{supported:true,held:true}}];
 if(input.files)return [{result:{sheet:'Salg ÆØÅ',origin:'https://euc-excel.officeapps.live.com'}}];
 if(input.func===installStep){
   const [phase,,script]=input.args;
   assert.match(script,/^ProviTrackerAutoV4_[0-9a-f]{10}$/);
   phases.push(phase);
   return [{result:{installed:true}}];
 }
 assert.equal(input.func,officeStep);assert(!input.target.frameIds.includes(4),'pane outside verified Excel parent excluded');
 const phase=input.args[0],request=JSON.parse(input.args[1]);
 if(phase===hangAt)return await new Promise(()=>{});
 if(injectionError && phase==='parameter')throw Error('Cannot access frame: https://private.example/?token=SECRET');assert.equal(request.worksheetName,'Salg ÆØÅ');phases.push(phase);
 if(input.target.frameIds.includes(3) && wrongDialog)return [{result:{error:'Wrong script'}}];
 if(phase==='open')return [{result:dialog?{parameters:true}:{ready:true}}];if(phase==='run'){dialog=true;return [{result:{started:true}}];}
 if(phase==='parameter')return [{result:waiting?{waiting,controls:{fields:1,matches:1,matched:false,defaultTest:true,payload:'SECRET',url:'SECRET'}}:{filled:true}}];if(phase==='submit'){if(remainingReverts-->0)return [{result:{refill:true}}];dialog=false;return [{result:{submitted:true}}];}
 return [{result:{receipt:request.isTest?{success:true,status:'checked',scriptVersion:4,worksheetName:request.worksheetName,worksheetId:'sheet-1',row:0,orderNumber:'',registrationId:'',requestId:request.requestId}:nextReceipt}}];
 }},alarms:{onAlarm:event(),create(){}}}});
 return {calls,phases,timeouts,native:m=>native(m),tick:async()=>{clock+=500;intervals.at(-1)();for(let i=0;i<20;i++)await Promise.resolve()},navigate:()=>currentUrl=url.replace('000000000001','000000000002'),receipt:r=>nextReceipt=r,
 freeze:()=>frozen=true,discard:()=>discarded=true,resume:()=>{frozen=false;discarded=false},
 close:()=>removed(7),leave:async()=>{currentUrl='https://example.com/';updated(7,{url:currentUrl},{id:7,url:currentUrl});for(let i=0;i<20;i++)await Promise.resolve()},stored};
}
let f=fixture();await f.native({type:'register',requestId:'request-a',workbookUrl:url,registration});
await f.native({type:'reload-extension',version:upgraded});assert(!f.calls.includes('reload'));
for(let i=0;i<5;i++)await f.tick();
assert.deepEqual(f.phases,['open','run','parameter','submit','receipt']);assert.equal(f.calls.at(-2).registrationId,'sale-a');assert.equal(f.calls.at(-2).background,true);assert.equal(f.calls.at(-1),'reload');
f=fixture();f.receipt({...receipt,registrationId:'wrong'});await f.native({type:'register',requestId:'request-a',workbookUrl:url,registration});for(let i=0;i<5;i++)await f.tick();assert(!f.calls.some(m=>m.type==='result'));f.timeouts.at(-1)();assert.equal(f.calls.at(-1).success,false);
f=fixture();await f.native({type:'setup',requestId:'setup-a',workbookUrl:url});for(let i=0;i<5;i++)await f.tick();assert.equal(f.calls.at(-1).status,'checked');
f=fixture();await f.native({type:'register',requestId:'request-a',workbookUrl:url,registration});f.navigate();await f.tick();assert.equal(f.calls.at(-1).success,false);assert.equal(f.phases.length,0);
f=fixture();f.freeze();await f.native({type:'register',requestId:'request-a',workbookUrl:url,registration});assert.equal(f.calls.at(-1).status,'chrome-sleeping');assert.equal(f.phases.length,0);assert.equal(f.calls.at(-1).success,false);
f.resume();await f.native({type:'register',requestId:'request-a',workbookUrl:url,registration});for(let i=0;i<5;i++)await f.tick();assert.equal(f.calls.at(-1).status,'registered');
f=fixture();await f.native({type:'register',requestId:'request-a',workbookUrl:url,registration});await f.tick();f.freeze();await f.tick();assert.equal(f.calls.at(-1).status,'chrome-sleeping');assert(!f.phases.includes('submit'));
f=fixture();f.discard();await f.native({type:'probe',requestId:'request-a',workbookUrl:url});assert.equal(f.calls.at(-1).status,'chrome-sleeping');assert.match(f.calls.at(-1).error,/dvale/);await f.leave();assert.equal(f.calls.at(-1).protection,true);assert.deepEqual(Object.keys(f.stored),['lastFailure']);
f=fixture({existingDialog:true});await f.native({type:'register',requestId:'request-a',workbookUrl:url,registration});for(let i=0;i<5;i++)await f.tick();assert.deepEqual(f.phases,['open','parameter','submit','receipt']);assert.equal(f.calls.at(-1).status,'registered');
f=fixture({reverts:1});await f.native({type:'register',requestId:'request-a',workbookUrl:url,registration});for(let i=0;i<7;i++)await f.tick();assert.deepEqual(f.phases,['open','run','parameter','submit','parameter','submit','receipt']);assert.equal(f.calls.at(-1).status,'registered');
f=fixture({reverts:6});await f.native({type:'register',requestId:'request-a',workbookUrl:url,registration});for(let i=0;i<17;i++)await f.tick();assert.equal(f.calls.at(-1).status,'registered','slow control initialization must survive more than three reverts');
f=fixture({reverts:100});await f.native({type:'register',requestId:'request-a',workbookUrl:url,registration});for(let i=0;i<40;i++)await f.tick();assert.equal(f.calls.at(-1).success,false);assert.match(f.calls.at(-1).error,/payloadJson/);assert(!f.phases.includes('receipt'));
for(const waiting of ['parameter-field','parameter-run']){f=fixture({waiting});await f.native({type:'setup',requestId:'setup-a',workbookUrl:url});for(let i=0;i<5;i++)await f.tick();f.timeouts.at(-1)();assert.match(f.calls.at(-1).error,waiting==='parameter-field'?/ikke klar/:/ikke aktiveret Kør/);assert.equal(f.calls.at(-1).extensionVersion,version);}
f=fixture({existingDialog:true,wrongDialog:true});await f.native({type:'register',requestId:'request-a',workbookUrl:url,registration});await f.tick();assert.equal(f.calls.at(-1).error,'Wrong script');assert.deepEqual(f.phases,['open']);
f=fixture();await f.native({type:'register',requestId:'request-a',workbookUrl:url,registration:{...registration,worksheetName:'Another'}});assert.equal(f.calls.at(-1).success,false);assert.equal(f.phases.length,0,'a saved sale cannot move to another sheet');
f=fixture({injectionError:true});await f.native({type:'register',requestId:'request-a',workbookUrl:url,registration});for(let i=0;i<5;i++)await f.tick();f.timeouts.at(-1)();
assert(f.stored.lastFailure.events.some(e=>e.event==='rejected' && e.reason==='permission'));
assert(!JSON.stringify(f.stored.lastFailure).includes('SECRET'));
f=fixture({hangAt:'parameter'});await f.native({type:'register',requestId:'request-a',workbookUrl:url,registration});for(let i=0;i<5;i++)await f.tick();f.timeouts.at(-1)();
assert(f.stored.lastFailure.events.some(e=>e.event==='injection' && e.phase==='parameter'));
assert(f.stored.lastFailure.events.some(e=>e.event==='finished' && e.locked && e.inflight===1));
assert(!f.phases.includes('submit'),'a hung injection must not trigger another run');
f=fixture({waiting:'parameter-field'});await f.native({type:'register',requestId:'request-a',workbookUrl:url,registration});for(let i=0;i<5;i++)await f.tick();f.timeouts.at(-1)();
assert(f.stored.lastFailure.events.some(e=>e.defaultTest===true && e.fields===1));
assert(!JSON.stringify(f.stored.lastFailure).includes('SECRET'));
const failedLog=JSON.stringify(f.stored.lastFailure);await f.native({type:'probe',requestId:'read-only',workbookUrl:url});assert.equal(JSON.stringify(f.stored.lastFailure),failedLog,'successful probes preserve failure evidence');
console.log('Chrome sale transport: setup, fresh receipt identity, background tab, changed workbook, permitted pane and deferred updates passed.');

f=fixture();
await f.native({type:'register',requestId:'request-a',workbookUrl:url,registration:{...registration,includeMail:true}});
for(let i=0;i<16&&!f.calls.some(m=>m.type==='result');i++)await f.tick();
assert(f.phases.includes('install-open'),'mail must use the current managed Office script even after manual setup');
assert.equal(f.calls.at(-1).status,'registered');
assert.equal(f.stored['masterScript.'+workbookIdentity(url)].name.startsWith('ProviTrackerAutoV4_'),true);

f=fixture();await f.native({type:'register',requestId:'request-a',workbookUrl:url,registration});f.close();assert.match(f.calls.at(-1).error,/lukket/,'Closed workbook releases the pending job');
