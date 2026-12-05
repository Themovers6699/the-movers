// movers-maps handler tests. Supabase and Google are mocked; nothing is sent.
import {test,beforeEach} from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';
import ts from '../../app/node_modules/typescript/lib/typescript.js';
const env={SUPABASE_URL:'https://example.supabase.co',SUPABASE_PUBLISHABLE_KEYS:'{"default":"public"}',SUPABASE_SECRET_KEYS:'{"default":"secret"}',GOOGLE_MAPS_SERVER_KEY:'g-test-only'};
globalThis.Deno={env:{get:n=>env[n]},serve:()=>{}};
const co='00000000-0000-4000-8000-000000000001',SITE='https://the-movers-login-dev.vercel.app';
let s;
beforeEach(()=>{s={role:'owner',active:true,depot:'525 N Ave, Plano, TX 75074',google:[],googleStatus:200,googleBody:null};env.GOOGLE_MAPS_SERVER_KEY='g-test-only'});
globalThis.__mapsCreateClient=()=>({auth:{getUser:async t=>t==='bad'?{data:{user:null},error:{message:'bad'}}:{data:{user:{id:'u1'}},error:null}},
 from:t=>{const b={select(){return b},eq(){return b},single:async()=>t==='company_members'?{data:{role:s.role,active:s.active},error:null}:{data:{depot_address:s.depot},error:null}};return b}});
globalThis.fetch=async(url,opts)=>{s.google.push({url:String(url),headers:opts.headers,body:JSON.parse(opts.body)});
 return new Response(JSON.stringify(s.googleBody??{routes:[{distanceMeters:94000,duration:'5100s',legs:[{distanceMeters:20000,duration:'1500s'},{distanceMeters:40000,duration:'2000s'},{distanceMeters:34000,duration:'1600s'}]}]}),{status:s.googleStatus})};
let source=await readFile(new URL('../../supabase/functions/movers-maps/index.ts',import.meta.url),'utf8');
source=source.replace(/import \{createClient\} from '[^']+';/,"const createClient=(...args:any[])=>globalThis.__mapsCreateClient(...args);");
const fn=await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText).toString('base64'));
const call=(body={},headers={})=>fn.handler(new Request('https://example.supabase.co/functions/v1/movers-maps',{method:'POST',headers:{Authorization:'Bearer t',Origin:SITE,...headers},body:JSON.stringify({company_id:co,stops:['1 Elm St, Plano, TX','9 Oak Ave, Dallas, TX'],...body})}));
test('Round trip = depot -> every stop in order -> depot; miles rounded UP to 0.1; key stays on the server',async()=>{
 const r=await call();assert.equal(r.status,200);const out=await r.json();
 assert.deepEqual([out.miles,out.minutes,out.depot],[58.5,85,'525 N Ave, Plano, TX 75074'],'94,000 m = 58.41 mi -> 58.5');
 const g=s.google[0];assert.equal(g.url,'https://routes.googleapis.com/directions/v2:computeRoutes');assert.equal(g.headers['X-Goog-Api-Key'],'g-test-only');
 assert.deepEqual([g.body.origin.address,g.body.destination.address],[s.depot,s.depot]);assert.deepEqual(g.body.intermediates.map(x=>x.address),['1 Elm St, Plano, TX','9 Oak Ave, Dallas, TX']);
 assert.equal(g.body.travelMode,'DRIVE');assert.ok(!JSON.stringify(out).includes('g-test-only'),'the key is never sent back')});
test('Office only; other websites and expired logins are refused before Google is asked',async()=>{
 s.role='crew_leader';assert.equal((await call()).status,403);s.role='owner';
 assert.equal((await call({},{Origin:'https://evil.test'})).status,403);assert.equal((await call({},{Authorization:'Bearer bad'})).status,401);assert.equal((await call({},{Authorization:''})).status,401);
 assert.equal(s.google.length,0)});
test('Clear messages: missing addresses, too many stops, no key, no depot, address Google cannot find',async()=>{
 assert.match((await (await call({stops:['1 Elm St','']})).json()).error,/every address/);
 assert.match((await (await call({stops:Array(11).fill('1 Elm St, Plano')})).json()).error,/At most 10/);
 delete env.GOOGLE_MAPS_SERVER_KEY;let r=await call();assert.equal(r.status,503);assert.match((await r.json()).error,/not set up yet/);env.GOOGLE_MAPS_SERVER_KEY='g-test-only';
 s.depot='';assert.match((await (await call()).json()).error,/depot address/);s.depot='525 N Ave, Plano, TX 75074';
 s.googleStatus=400;s.googleBody={error:{message:'Address not found',status:'INVALID_ARGUMENT'}};r=await call();assert.equal(r.status,502);assert.match((await r.json()).error,/couldn’t find one of the addresses/)});
test('Rounding and time helpers',()=>{assert.deepEqual(fn.summarize({distanceMeters:1609.344,duration:'59s',legs:[]}),{miles:1,minutes:1,legs:[]});assert.equal(fn.summarize({distanceMeters:1610,duration:'0s'}).miles,1.1)});

// Address suggestions through the server (2026-12-05)
const googleBody=(b,status=200)=>{s.googleBody=b;s.googleStatus=status};
test('Suggestions: office only, Google key stays on the server, DFW first, at most 6',async()=>{
 googleBody({suggestions:Array.from({length:8},(_,i)=>({placePrediction:{placeId:'p'+i,text:{text:i+' Main St, Plano, TX, USA'}}}))});
 const r=await call({mode:'suggest',input:'525 N Ave Pla',session:'abcd1234-5678'});assert.equal(r.status,200);const out=await r.json();
 assert.equal(out.suggestions.length,6);assert.ok(!JSON.stringify(out).includes('g-test-only'));
 const g=s.google[0];assert.equal(g.url,'https://places.googleapis.com/v1/places:autocomplete');assert.equal(g.headers['X-Goog-Api-Key'],'g-test-only');
 assert.deepEqual([g.body.input,g.body.sessionToken,g.body.includedRegionCodes[0]],['525 N Ave Pla','abcd1234-5678','us']);assert.ok(g.body.locationBias.circle);
 s.role='mover';assert.equal((await call({mode:'suggest',input:'525 N Ave'})).status,403);
 assert.equal((await call({mode:'suggest',input:'525 N Ave'},{Authorization:''})).status,401);assert.equal(s.google.length,1,'no Google call without office login')});
test('Suggestions: too-short text asks Google nothing; Google errors give an empty list',async()=>{
 assert.deepEqual(await (await call({mode:'suggest',input:'52'})).json(),{suggestions:[]});assert.equal(s.google.length,0);
 googleBody({error:{message:'quota'}},429);assert.deepEqual(await (await call({mode:'suggest',input:'525 N Ave'})).json(),{suggestions:[]})});
test('Picked suggestion: full address, name and type come back; bad place ids are refused',async()=>{
 const fetchOrig=globalThis.fetch;globalThis.fetch=async(url,opts)=>{s.google.push({url:String(url),headers:opts.headers});return new Response(JSON.stringify({formattedAddress:'525 N Ave, Plano, TX 75074, USA',displayName:{text:'525 N Ave'},types:['premise']}),{status:200})};
 try{const r=await call({mode:'place',placeId:'ChIJabc123456',session:'abcd1234-5678'});assert.deepEqual(await r.json(),{formattedAddress:'525 N Ave, Plano, TX 75074, USA',displayName:{text:'525 N Ave'},types:['premise']});
  assert.match(s.google[0].url,/^https:\/\/places\.googleapis\.com\/v1\/places\/ChIJabc123456\?sessionToken=abcd1234-5678$/);assert.equal(s.google[0].headers['X-Goog-FieldMask'],'formattedAddress,displayName,types');
  assert.equal((await call({mode:'place',placeId:'../../evil'})).status,400)}finally{globalThis.fetch=fetchOrig}});
