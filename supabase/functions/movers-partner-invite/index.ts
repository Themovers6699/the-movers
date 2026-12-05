import {createClient} from 'npm:@supabase/supabase-js@2.119.0';

// Office invites a referral partner (apartment manager, realtor) to their portal (owner request 2026-12-05).
// The partner gets their own email (sent here through Resend, not Supabase's staff-worded invite template) with a
// secure link to choose a password. The login is linked to the partner by link_partner_login() using the OFFICE USER'S session, so the
// database checks permissions (office only, matching email, never a staff login) and the audit log records it.

const env=(name:string)=>Deno.env.get(name)??'';
function platformKey(kind:'public'|'secret'){
 const raw=env(kind==='public'?'SUPABASE_PUBLISHABLE_KEYS':'SUPABASE_SECRET_KEYS');
 if(raw){try{const keys=JSON.parse(raw);if(keys.default)return keys.default;}catch{}}
 return env(kind==='public'?'SUPABASE_ANON_KEY':'SUPABASE_SERVICE_ROLE_KEY');
}
const MAIN_SITE='https://the-movers-login-dev.vercel.app';
function allowed(origin:string){return origin==='https://app.themoverz.com'||origin===MAIN_SITE||/^https:\/\/the-movers-login-[a-z0-9]+-the-movers\.vercel\.app$/.test(origin)}
const siteFor=(origin:string)=>origin==='https://app.themoverz.com'?origin+'/':(env('APP_SITE_URL')||MAIN_SITE+'/');
const uuid=(x:unknown)=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(x);

// ---- The partner email (owner request 2026-12-05): Supabase has one invite template, written for staff, so partners get
// their own email through Resend with the same secure set-password link (generated here, not emailed by Supabase).
const esc=(s:unknown)=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
const ADDRESS='7700 Windrose Ave #G300, Plano, TX 75024';
type Deal={commission_type:string;commission_flat_cents:number;commission_percent:number};
export const dealText=(d:Deal)=>d.commission_type==='flat'
 ?`${(Number(d.commission_flat_cents)/100).toLocaleString('en-US',{style:'currency',currency:'USD',minimumFractionDigits:Number(d.commission_flat_cents)%100?2:0})} for every completed move you refer`
 :`${Number(d.commission_percent)}% of the total of every completed move you refer`;
/** kind: 'invite' (new login), 'password' (login exists, password not chosen yet), 'ready' (login already works). */
export function partnerEmail(kind:'invite'|'password'|'ready',name:string,deal:Deal,link:string,site:string){
 const first=name.trim().split(/\s+/)[0]||'there';
 const subject=kind==='ready'?'Your Partner Portal at The Movers is ready':'You’re invited to The Movers Partner Portal';
 const cta=kind==='ready'?'Open my Partner Portal':kind==='password'?'Choose my password':'Set up my partner login';
 const P=(h:string,x='')=>`<p style="margin:0 0 16px 0;font-size:15px;line-height:1.55;${x}">${h}</p>`;
 const li=(h:string)=>`<li style="margin:0 0 8px 0;">${h}</li>`;
 const html=`<!DOCTYPE html><html lang="en"><body style="margin:0;padding:0;background:#ffffff;font-family:Arial,Helvetica,sans-serif;color:#1a1a1a;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:20px 12px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:640px;"><tr><td>
<img src="${esc(site)}brand/logo-email.png" alt="The Movers" width="130" style="display:block;width:130px;height:auto;border:0;margin:0 0 20px 0;">
${P(`Hi ${esc(first)},`)}
${P(kind==='ready'?'Your <b>Partner Portal</b> at <b>THE MOVERS</b> is ready. You can sign in with your existing login:':'Thank you for partnering with <b>THE MOVERS</b>! We’ve set up your <b>Partner Portal</b>, where you can:')}
<ul style="margin:0 0 16px 0;padding-left:22px;font-size:15px;line-height:1.5;">${li('<b>Refer a client</b> in under a minute')}${li('<b>Follow each referral’s progress</b>, from estimate to completed move')}${li('<b>See what you’ve earned</b> and every payment we’ve sent you')}</ul>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 18px 0;"><tr><td style="background:#fff6e0;border-left:4px solid #dba931;border-radius:6px;padding:14px 16px;font-size:15px;"><b>Your reward:</b> ${esc(dealText(deal))}.</td></tr></table>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 14px 0;"><tr><td style="background:#1a3041;border-radius:8px;"><a href="${esc(link)}" style="display:inline-block;min-width:240px;padding:13px 24px;font-size:15px;font-weight:bold;color:#ffffff;text-decoration:none;text-align:center;">${cta}</a></td></tr></table>
${kind==='ready'?'':P('This secure link works for a limited time. If it has expired, just ask us to send a new one.','font-size:13px;color:#666666;')}
${P('Questions? Call us at <b>469-200-6699</b> or simply reply to this email.')}
<table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:20px;border-top:1px solid #dddddd;padding-top:16px;width:100%;"><tr><td style="font-size:13px;line-height:1.6;color:#333333;"><b style="font-size:15px;color:#1a1a1a;">The Movers</b><br>Our Faith Can Move Mountains<br>${ADDRESS}<br>469-200-6699 · <a href="https://www.themoverz.com" style="color:#1a3041;">www.themoverz.com</a></td></tr></table>
</td></tr></table></td></tr></table></body></html>`;
 const text=[`Hi ${first},`,'',kind==='ready'?'Your Partner Portal at THE MOVERS is ready. Sign in with your existing login.':'Thank you for partnering with THE MOVERS! We’ve set up your Partner Portal, where you can:',
  '- Refer a client in under a minute','- Follow each referral’s progress, from estimate to completed move','- See what you’ve earned and every payment we’ve sent you','',
  `Your reward: ${dealText(deal)}.`,'',`${cta}: ${link}`,'','Questions? Call us at 469-200-6699 or reply to this email.','','The Movers · '+ADDRESS,'469-200-6699 · www.themoverz.com'].join('\n');
 return {subject,html,text};
}

export async function handler(req:Request){
 const origin=req.headers.get('origin')??'';
 const headers:Record<string,string>={'Content-Type':'application/json','Cache-Control':'no-store','Vary':'Origin','Access-Control-Allow-Headers':'authorization, x-client-info, apikey, content-type','Access-Control-Allow-Methods':'POST, OPTIONS'};
 if(origin&&allowed(origin))headers['Access-Control-Allow-Origin']=origin;
 const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers});
 if(origin&&!allowed(origin))return reply({error:'Origin not allowed'},403);
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers});
 if(req.method!=='POST')return reply({error:'POST required'},405);
 const auth=req.headers.get('authorization')??'';
 if(!auth.startsWith('Bearer '))return reply({error:'Sign in first'},401);
 try{
  const url=env('SUPABASE_URL'),publicKey=platformKey('public'),secretKey=platformKey('secret');
  if(!url||!publicKey||!secretKey)return reply({error:'Server environment is incomplete'},503);
  const raw=await req.text();if(raw.length>2048)return reply({error:'Request too large'},413);
  let data;try{data=JSON.parse(raw)}catch{return reply({error:'Invalid request'},400)}
  if(!uuid(data.company_id)||!uuid(data.partner_id))return reply({error:'Invalid partner'},400);
  const userClient=createClient(url,publicKey,{global:{headers:{Authorization:auth}},auth:{persistSession:false,autoRefreshToken:false}});
  const verified=await userClient.auth.getUser(auth.slice(7));
  if(verified.error||!verified.data.user)return reply({error:'Your login expired. Sign in again.'},401);
  const membership=await userClient.from('company_members').select('role,active').eq('company_id',data.company_id).eq('user_id',verified.data.user.id).single();
  if(membership.error||!membership.data?.active||!['owner','office_admin'].includes(membership.data.role))return reply({error:'Office access required'},403);
  const resendKey=env('RESEND_API_KEY');
  if(!resendKey)return reply({error:'Emails are not set up yet (RESEND_API_KEY missing in Edge Function Secrets).'},503);
  const partner=await userClient.from('referral_partners').select('id,name,email,active,commission_type,commission_flat_cents,commission_percent').eq('company_id',data.company_id).eq('id',data.partner_id).single();
  if(partner.error||!partner.data)return reply({error:'Partner not found'},404);
  if(!partner.data.active)return reply({error:'This partner is switched off. Turn them back on first.'},400);
  const email=String(partner.data.email).trim().toLowerCase();
  if(verified.data.user.email?.toLowerCase()===email)return reply({error:'You cannot invite yourself'},400);

  const admin=createClient(url,secretKey,{auth:{persistSession:false,autoRefreshToken:false}});
  const lookup=await admin.rpc('staff_invite_lookup',{member_email:email});
  if(lookup.error)return reply({error:'Could not check this email. Try again.'},503);
  const existing=(lookup.data??[])[0] as {user_id:string;confirmed:boolean;has_membership:boolean;has_password?:boolean}|undefined;
  if(existing?.has_membership)return reply({error:'This email is a staff login. Use a different email for the partner.'},400);

  const site=siteFor(origin);
  let userId:string,kind:'invite'|'password'|'ready',link=site;
  if(existing?.confirmed){
   userId=existing.user_id;kind=existing.has_password===false?'password':'ready';
   if(kind==='password'){
    const g=await admin.auth.admin.generateLink({type:'recovery',email,options:{redirectTo:site}});
    if(g.error||!g.data?.properties?.action_link)return reply({error:'Could not create the set-password link. Try again.'},502);
    link=g.data.properties.action_link;
   }
  }else{
   if(existing){
    // A pending (never finished) invite or sign-up: release it and create a fresh invite.
    await admin.from('referral_partners').update({user_id:null}).eq('user_id',existing.user_id);
    const removed=await admin.auth.admin.deleteUser(existing.user_id);
    if(removed.error)return reply({error:'Could not clear an unfinished sign-up for this email. Try again.'},502);
   }
   const g=await admin.auth.admin.generateLink({type:'invite',email,options:{redirectTo:site,data:{display_name:partner.data.name}}});
   if(g.error||!g.data?.user?.id||!g.data?.properties?.action_link)return reply({error:'Could not create the invite: '+(g.error?.message??'unknown error')},502);
   userId=g.data.user.id;kind='invite';link=g.data.properties.action_link;
  }
  const linked=await userClient.rpc('link_partner_login',{target_company:data.company_id,target_partner:data.partner_id,login_user:userId});
  if(linked.error)return reply({error:linked.error.message},400);
  const mail=partnerEmail(kind,partner.data.name,partner.data as Deal,link,site);
  const sent=await fetch('https://api.resend.com/emails',{method:'POST',signal:AbortSignal.timeout(20000),headers:{Authorization:'Bearer '+resendKey,'Content-Type':'application/json'},
   body:JSON.stringify({from:env('CUSTOMER_EMAIL_FROM')||'The Movers <move@themoverz.com>',to:[email],reply_to:env('CUSTOMER_REPLY_TO')||'move@themoverz.com',subject:mail.subject,html:mail.html,text:mail.text})});
  if(!sent.ok){const b=await sent.json().catch(()=>({}));return reply({error:'The partner is set up, but the email could not be sent: '+(b?.message??sent.status)+'. Try “Resend invite”.'},502)}
  return reply({ok:true,invited:kind==='invite',password_email:kind==='password',note:kind==='invite'?'Invite email sent.':kind==='password'?'Set-password email sent.':'Their portal is ready; we emailed them a sign-in link.'});
 }catch{return reply({error:'Could not complete the invite. Check Edge Function logs.'},500)}
}
Deno.serve(handler);
