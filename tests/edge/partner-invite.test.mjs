// movers-partner-invite handler tests. Supabase Auth/DB and Resend are mocked; no network, no emails.
import {test,beforeEach} from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';
import ts from '../../app/node_modules/typescript/lib/typescript.js';
const env={SUPABASE_URL:'https://example.supabase.co',SUPABASE_PUBLISHABLE_KEYS:'{"default":"public"}',SUPABASE_SECRET_KEYS:'{"default":"secret"}',RESEND_API_KEY:'re_test'};
globalThis.Deno={env:{get:n=>env[n]},serve:()=>{}};
const co='00000000-0000-4000-8000-000000000001',pid='00000000-0000-4000-8000-000000000009';
let s;
beforeEach(()=>{env.RESEND_API_KEY='re_test';s={role:'owner',active:true,partner:{id:pid,name:'Rita Realtor',email:'Rita@Realty.test',active:true,commission_type:'flat',commission_flat_cents:5000,commission_percent:0},
 lookup:null,links:[],deleted:[],unlinked:[],linksMade:[],emails:[],resendOk:true,linkError:null}});
globalThis.__pInvite=(url,key)=>({
 auth:{getUser:async()=>({data:{user:{id:'office-user',email:'owner@example.test'}},error:null}),
  admin:{deleteUser:async id=>{s.deleted.push(id);return {error:null}},
   generateLink:async p=>{s.links.push(p);return {data:{user:{id:'new-user'},properties:{action_link:`https://example.supabase.co/auth/v1/verify?token=abc&type=${p.type}`}},error:null}}}},
 from(t){const st={op:'select'};const b={select(){return b},update(r){st.op='update';return b},eq(k,v){if(st.op==='update'){s.unlinked.push(v);return Promise.resolve({error:null})}return b},
  single:async()=>t==='company_members'?{data:{role:s.role,active:s.active},error:null}:t==='referral_partners'?{data:s.partner,error:s.partner?null:{message:'none'}}:{data:null,error:null}};return b},
 rpc:async(name,p)=>{if(name==='staff_invite_lookup')return {data:s.lookup?[s.lookup]:[],error:null};if(name==='link_partner_login'){s.linksMade.push({...p,key});return {error:s.linkError?{message:s.linkError}:null}}return {error:{message:'unexpected '+name}}}});
globalThis.fetch=async(url,opts)=>{s.emails.push({url:String(url),body:JSON.parse(opts.body)});return new Response(JSON.stringify(s.resendOk?{id:'e1'}:{message:'Domain not verified'}),{status:s.resendOk?200:403})};
let source=await readFile(new URL('../../supabase/functions/movers-partner-invite/index.ts',import.meta.url),'utf8');
source=source.replace(/import \{createClient\} from '[^']+';/,"const createClient=(...args:any[])=>globalThis.__pInvite(...args);");
const fn=await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText).toString('base64'));
const call=(body={},headers={})=>fn.handler(new Request('https://example.supabase.co/functions/v1/movers-partner-invite',{method:'POST',headers:{Authorization:'Bearer t',Origin:'https://app.themoverz.com',...headers},body:JSON.stringify({company_id:co,partner_id:pid,...body})}));
test('Office only; other websites and missing logins are refused before any email',async()=>{
 s.role='crew_leader';assert.equal((await call()).status,403);s.role='owner';
 assert.equal((await call({},{Origin:'https://attacker.test'})).status,403);assert.equal((await call({},{Authorization:''})).status,401);assert.equal(s.emails.length,0)});
test('New partner: a PARTNER email (not the staff wording) with the secure set-up link and their reward',async()=>{
 const r=await call();assert.equal(r.status,200);assert.deepEqual(await r.json(),{ok:true,invited:true,password_email:false,note:'Invite email sent.'});
 assert.deepEqual([s.links[0].type,s.links[0].email,s.links[0].options.redirectTo],['invite','rita@realty.test','https://app.themoverz.com/']);
 assert.deepEqual([s.linksMade[0].login_user,s.linksMade[0].key],['new-user','public'],'linked with the office session');
 const m=s.emails[0];assert.equal(m.url,'https://api.resend.com/emails');assert.deepEqual(m.body.to,['rita@realty.test']);assert.equal(m.body.subject,'You’re invited to The Movers Partner Portal');
 for(const t of ['Hi Rita,','Partner Portal','Refer a client','Follow each referral’s progress','See what you’ve earned','$50 for every completed move you refer','Set up my partner login','verify?token=abc&amp;type=invite','7700 Windrose Ave #G300'])assert.ok(m.body.html.includes(t),t);
 assert.ok(!/assigned moves|arrival times|company workspace/i.test(m.body.html),'no staff wording');assert.match(m.body.text,/Set up my partner login: https:\/\/example\.supabase\.co/)});
test('Percent deals read correctly; existing login: "portal is ready"; unfinished: set-password link',async()=>{
 assert.equal(fn.dealText({commission_type:'percent',commission_flat_cents:0,commission_percent:10}),'10% of the total of every completed move you refer');
 s.lookup={user_id:'u2',confirmed:true,has_membership:false,has_password:true};let r=await (await call()).json();assert.equal(r.invited,false);assert.equal(s.links.length,0);assert.equal(s.emails[0].body.subject,'Your Partner Portal at The Movers is ready');
 s.lookup={user_id:'u2',confirmed:true,has_membership:false,has_password:false};r=await (await call()).json();assert.equal(r.password_email,true);assert.equal(s.links.at(-1).type,'recovery');assert.ok(s.emails.at(-1).body.html.includes('Choose my password'))});
test('Staff emails, switched-off and unknown partners are refused; pending invites are re-issued; email failures are reported',async()=>{
 s.lookup={user_id:'u1',confirmed:true,has_membership:true};assert.match((await (await call()).json()).error,/staff login/);
 s.lookup={user_id:'u3',confirmed:false,has_membership:false};let r=await (await call()).json();assert.deepEqual([s.unlinked.at(-1),s.deleted.at(-1),r.invited],['u3','u3',true]);s.lookup=null;
 s.resendOk=false;r=await call();assert.equal(r.status,502);assert.match((await r.json()).error,/could not be sent.*Resend invite/);s.resendOk=true;
 s.partner={...s.partner,active:false};assert.match((await (await call()).json()).error,/switched off/);s.partner=null;assert.equal((await call()).status,404);
 delete env.RESEND_API_KEY;s.partner={id:pid,name:'R',email:'r@r.test',active:true,commission_type:'flat',commission_flat_cents:100,commission_percent:0};assert.equal((await call()).status,503)});
