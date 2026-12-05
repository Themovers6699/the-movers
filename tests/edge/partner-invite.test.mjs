// movers-partner-invite handler tests. Supabase Auth/DB are mocked; no network, no emails.
import {test,beforeEach} from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';
import ts from '../../app/node_modules/typescript/lib/typescript.js';
const env={SUPABASE_URL:'https://example.supabase.co',SUPABASE_PUBLISHABLE_KEYS:'{"default":"public"}',SUPABASE_SECRET_KEYS:'{"default":"secret"}'};
globalThis.Deno={env:{get:n=>env[n]},serve:()=>{}};
const co='00000000-0000-4000-8000-000000000001',pid='00000000-0000-4000-8000-000000000009';
let s;
beforeEach(()=>{s={role:'owner',active:true,partner:{id:pid,name:'Rita Realtor',email:'Rita@Realty.test',active:true},lookup:null,invites:[],deleted:[],unlinked:[],links:[],resets:[],linkError:null}});
globalThis.__pInvite=(url,key)=>({
 auth:{getUser:async()=>({data:{user:{id:'office-user',email:'owner@example.test'}},error:null}),resetPasswordForEmail:async(email,opts)=>{s.resets.push({email,opts});return {error:null}},
  admin:{deleteUser:async id=>{s.deleted.push(id);return {error:null}},inviteUserByEmail:async(email,opts)=>{s.invites.push({email,opts});return {data:{user:{id:'new-user'}},error:null}}}},
 from(t){const st={op:'select',f:{}};const b={select(){return b},update(r){st.op='update';st.row=r;return b},eq(k,v){st.f[k]=v;if(st.op==='update'){s.unlinked.push(v);return Promise.resolve({error:null})}return b},
  single:async()=>t==='company_members'?{data:{role:s.role,active:s.active},error:null}:t==='referral_partners'?{data:s.partner,error:s.partner?null:{message:'none'}}:{data:null,error:null}};return b},
 rpc:async(name,p)=>{if(name==='staff_invite_lookup')return {data:s.lookup?[s.lookup]:[],error:null};if(name==='link_partner_login'){s.links.push({...p,key});return {error:s.linkError?{message:s.linkError}:null}}return {error:{message:'unexpected '+name}}}});
let source=await readFile(new URL('../../supabase/functions/movers-partner-invite/index.ts',import.meta.url),'utf8');
source=source.replace(/import \{createClient\} from '[^']+';/,"const createClient=(...args:any[])=>globalThis.__pInvite(...args);");
const fn=await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText).toString('base64'));
const call=(body={},headers={})=>fn.handler(new Request('https://example.supabase.co/functions/v1/movers-partner-invite',{method:'POST',headers:{Authorization:'Bearer t',Origin:'https://app.themoverz.com',...headers},body:JSON.stringify({company_id:co,partner_id:pid,...body})}));
test('Office only; other websites and missing logins are refused before any email',async()=>{
 s.role='crew_leader';assert.equal((await call()).status,403);s.role='owner';
 assert.equal((await call({},{Origin:'https://attacker.test'})).status,403);assert.equal((await call({},{Authorization:''})).status,401);assert.equal(s.invites.length,0)});
test('New partner: invite email to the saved address (lower-case), link made with the office session',async()=>{
 const r=await call();assert.equal(r.status,200);assert.deepEqual(await r.json(),{ok:true,invited:true,note:'Invite email sent.'});
 assert.deepEqual([s.invites[0].email,s.invites[0].opts.redirectTo,s.invites[0].opts.data.display_name],['rita@realty.test','https://app.themoverz.com/','Rita Realtor']);
 assert.deepEqual([s.links[0].login_user,s.links[0].target_partner,s.links[0].key],['new-user',pid,'public'],'linked through the office user, not the service key')});
test('Staff emails, switched-off partners and unknown partners are refused',async()=>{
 s.lookup={user_id:'u1',confirmed:true,has_membership:true};assert.match((await (await call()).json()).error,/staff login/);s.lookup=null;
 s.partner={...s.partner,active:false};assert.match((await (await call()).json()).error,/switched off/);s.partner=null;assert.equal((await call()).status,404);assert.equal(s.invites.length,0)});
test('Existing login: no new invite; unfinished one: set-password email; pending invite: released and re-sent',async()=>{
 s.lookup={user_id:'u2',confirmed:true,has_membership:false,has_password:true};let r=await (await call()).json();assert.equal(r.invited,false);assert.equal(s.invites.length,0);
 s.lookup={user_id:'u2',confirmed:true,has_membership:false,has_password:false};r=await (await call()).json();assert.equal(r.password_email,true);assert.equal(s.resets[0].email,'rita@realty.test');
 s.lookup={user_id:'u3',confirmed:false,has_membership:false};r=await (await call()).json();assert.deepEqual([s.unlinked.at(-1),s.deleted.at(-1),r.invited],['u3','u3',true]);
 s.linkError='The login email does not match this partner';assert.match((await (await call()).json()).error,/does not match/)});
