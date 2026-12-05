import {createClient} from 'npm:@supabase/supabase-js@2.119.0';

// Round-trip driving miles for a job (owner request 2026-12-03): depot -> every stop in order -> depot, via the
// Google Routes API. Office staff only. The Google key stays on the server (secret GOOGLE_MAPS_SERVER_KEY, restricted
// to the Routes API). The depot is company_settings.depot_address (525 N Ave, Plano, where the trucks leave from).

const env=(name:string)=>Deno.env.get(name)??'';
function platformKey(kind:'public'|'secret'){
 const raw=env(kind==='public'?'SUPABASE_PUBLISHABLE_KEYS':'SUPABASE_SECRET_KEYS');
 if(raw){try{const keys=JSON.parse(raw);if(keys.default)return keys.default;}catch{}}
 return env(kind==='public'?'SUPABASE_ANON_KEY':'SUPABASE_SERVICE_ROLE_KEY');
}
function allowed(origin:string){return origin==='https://app.themoverz.com'||origin==='https://the-movers-login-dev.vercel.app'||/^https:\/\/the-movers-login-[a-z0-9]+-the-movers\.vercel\.app$/.test(origin)||/^https:\/\/the-movers-[a-z0-9]+-the-movers\.vercel\.app$/.test(origin)}
const uuid=(x:unknown)=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(x);
export const MAX_STOPS=10;
/** Plano area first (same as the app's suggestions used to use), any US address still works. */
const LOCATION_BIAS={circle:{center:{latitude:33.0198,longitude:-96.6989},radius:50000}};

/** The Routes API request: from the depot, through the stops in order, back to the depot. */
export function routeRequest(depot:string,stops:string[]){
 return {origin:{address:depot},destination:{address:depot},intermediates:stops.map(address=>({address})),
  travelMode:'DRIVE',routingPreference:'TRAFFIC_UNAWARE',units:'IMPERIAL',languageCode:'en-US',regionCode:'us'};
}
const secs=(d:unknown)=>{const m=/^(\d+(?:\.\d+)?)s$/.exec(String(d??''));return m?Number(m[1]):0};
/** Miles to one decimal, rounded UP (never under-charge), and driving minutes. */
export function summarize(route:{distanceMeters?:number;duration?:string;legs?:{distanceMeters?:number;duration?:string}[]}){
 const miles=(m:number)=>Math.ceil((m/1609.344)*10)/10;
 return {miles:miles(route.distanceMeters??0),minutes:Math.round(secs(route.duration)/60),
  legs:(route.legs??[]).map(l=>({miles:miles(l.distanceMeters??0),minutes:Math.round(secs(l.duration)/60)}))};
}

export async function handler(req:Request){
 const origin=req.headers.get('origin')??'';
 const headers:Record<string,string>={'Content-Type':'application/json','Cache-Control':'no-store','Vary':'Origin','Access-Control-Allow-Headers':'authorization, x-client-info, apikey, content-type','Access-Control-Allow-Methods':'POST, OPTIONS'};
 if(origin&&allowed(origin))headers['Access-Control-Allow-Origin']=origin;
 const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers});
 if(origin&&!allowed(origin))return reply({error:'Origin not allowed'},403);
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers});
 if(req.method!=='POST')return reply({error:'POST required'},405);
 try{
  const url=env('SUPABASE_URL'),publicKey=platformKey('public'),secretKey=platformKey('secret'),key=env('GOOGLE_MAPS_SERVER_KEY');
  if(!url||!publicKey||!secretKey)return reply({error:'Server environment is incomplete'},503);
  const raw=await req.text();if(raw.length>8000)return reply({error:'Request too large'},413);
  let data;try{data=JSON.parse(raw)}catch{return reply({error:'Invalid request'},400)}
  const auth=req.headers.get('authorization')??'';
  if(!auth.startsWith('Bearer '))return reply({error:'Sign in first'},401);
  if(!uuid(data?.company_id))return reply({error:'Invalid company'},400);
  const userClient=createClient(url,publicKey,{global:{headers:{Authorization:auth}},auth:{persistSession:false,autoRefreshToken:false}});
  const who=await userClient.auth.getUser(auth.slice(7));
  if(who.error||!who.data.user)return reply({error:'Your login expired. Sign in again.'},401);
  const me=await userClient.from('company_members').select('role,active').eq('company_id',data.company_id).eq('user_id',who.data.user.id).single();
  if(me.error||!me.data?.active||!['owner','office_admin'].includes(me.data.role))return reply({error:'Office access required'},403);
  // Address suggestions through the server (owner decision 2026-12-05): no Google key in the website, and only
  // signed-in office staff can trigger lookups. The key needs Places API (New) as well as Routes API.
  if(data.mode==='suggest'||data.mode==='place'){
   if(!key)return reply({error:'Google Maps is not set up yet.'},503);
   const session=typeof data.session==='string'&&/^[A-Za-z0-9-]{8,64}$/.test(data.session)?data.session:undefined;
   if(data.mode==='suggest'){
    const input=String(data.input??'').trim();if(input.length<3||input.length>200)return reply({suggestions:[]});
    const r=await fetch('https://places.googleapis.com/v1/places:autocomplete',{method:'POST',signal:AbortSignal.timeout(8000),headers:{'Content-Type':'application/json','X-Goog-Api-Key':key},
     body:JSON.stringify({input,...(session?{sessionToken:session}:{}),includedRegionCodes:['us'],locationBias:LOCATION_BIAS})});
    const body=await r.json().catch(()=>({}));
    return reply({suggestions:r.ok&&Array.isArray(body?.suggestions)?body.suggestions.slice(0,6):[]});
   }
   const id=String(data.placeId??'');if(!/^[A-Za-z0-9_-]{10,300}$/.test(id))return reply({error:'Invalid place'},400);
   const r=await fetch(`https://places.googleapis.com/v1/places/${encodeURIComponent(id)}${session?`?sessionToken=${encodeURIComponent(session)}`:''}`,{signal:AbortSignal.timeout(8000),
    headers:{'X-Goog-Api-Key':key,'X-Goog-FieldMask':'formattedAddress,displayName,types'}});
   const body=await r.json().catch(()=>({}));
   return r.ok?reply({formattedAddress:body.formattedAddress??'',displayName:body.displayName??null,types:Array.isArray(body.types)?body.types:[]}):reply({error:'Could not load that address'},502);
  }
  const stops=Array.isArray(data.stops)?data.stops.map((s:unknown)=>String(s??'').trim()):[];
  if(!stops.length||stops.some((s:string)=>s.length<5||s.length>300))return reply({error:'Enter every address first.'},400);
  if(stops.length>MAX_STOPS)return reply({error:`At most ${MAX_STOPS} addresses.`},400);
  if(!key)return reply({error:'Google Maps is not set up yet (GOOGLE_MAPS_SERVER_KEY missing in Edge Function Secrets). Enter the miles by hand.'},503);
  const admin=createClient(url,secretKey,{auth:{persistSession:false,autoRefreshToken:false}});
  const st=await admin.from('company_settings').select('depot_address').eq('company_id',data.company_id).single();
  const depot=String(st.data?.depot_address??'').trim();
  if(!depot)return reply({error:'Add your depot address (where the trucks leave from) under Pricing first.'},400);
  const r=await fetch('https://routes.googleapis.com/directions/v2:computeRoutes',{method:'POST',signal:AbortSignal.timeout(15000),
   headers:{'Content-Type':'application/json','X-Goog-Api-Key':key,'X-Goog-FieldMask':'routes.distanceMeters,routes.duration,routes.legs.distanceMeters,routes.legs.duration'},
   body:JSON.stringify(routeRequest(depot,stops))});
  const body=await r.json().catch(()=>({}));
  if(!r.ok){const msg=String(body?.error?.message??'');
   return reply({error:/address|location|geocod|not found/i.test(msg)?'Google Maps couldn’t find one of the addresses. Check the spelling or pick a suggestion, or enter the miles by hand.':'Google Maps couldn’t work out the route right now. Enter the miles by hand.',detail:body?.error?.status??r.status},502)}
  const route=body?.routes?.[0];
  if(!route?.distanceMeters)return reply({error:'Google Maps found no driving route between these addresses. Enter the miles by hand.'},502);
  return reply({...summarize(route),depot,stops:stops.length});
 }catch{return reply({error:'Could not reach Google Maps. Enter the miles by hand.'},502)}
}
Deno.serve(handler);
