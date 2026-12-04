// Google address suggestions (Places API "New", called from the browser with a key that only works on our sites)
// and the round-trip miles helper (server function movers-maps). Owner request 2026-12-03.
// No app imports here, so the helpers can be tested directly.

export type Suggestion={placeId:string;main:string;secondary:string;full:string};
/** Plano area: suggestions near DFW come first, but any US address still works. */
export const LOCATION_BIAS={circle:{center:{latitude:33.0198,longitude:-96.6989},radius:50000}};

/** "123 Main St, Plano, TX 75074, USA" -> "123 Main St, Plano, TX 75074". */
export const cleanAddress=(s:string)=>s.trim().replace(/,\s*(USA|United States)$/i,'');

/** Places API (New) autocomplete answer -> suggestions. Unknown shapes give an empty list. */
export function parseSuggestions(json:unknown):Suggestion[]{
 const list=(json as {suggestions?:unknown[]})?.suggestions;if(!Array.isArray(list))return [];
 return list.flatMap(s=>{const p=(s as {placePrediction?:{placeId?:string;text?:{text?:string};structuredFormat?:{mainText?:{text?:string};secondaryText?:{text?:string}}}})?.placePrediction;
  if(!p?.placeId||!p.text?.text)return [];
  return [{placeId:p.placeId,full:cleanAddress(p.text.text),main:p.structuredFormat?.mainText?.text??p.text.text,secondary:cleanAddress(p.structuredFormat?.secondaryText?.text??'')}]}).slice(0,6);
}

/** Place details -> the address to save. Businesses (e.g. a storage facility) keep their name in front. */
export function addressFromPlace(json:unknown,fallback:string){
 const p=json as {formattedAddress?:string;displayName?:{text?:string};types?:string[]};
 const addr=cleanAddress(p?.formattedAddress??'');if(!addr)return fallback;
 const name=p?.displayName?.text?.trim()??'';
 const isPlace=(p?.types??[]).some(t=>['establishment','point_of_interest','storage','store'].includes(t))&&!(p?.types??[]).some(t=>['street_address','premise','subpremise'].includes(t));
 return isPlace&&name&&!addr.toLowerCase().startsWith(name.toLowerCase())?`${name}, ${addr}`:addr;
}

/** A Google "session" groups the typing and the final pick, so a whole lookup is billed once. */
export const newSessionToken=()=>typeof crypto!=='undefined'&&'randomUUID' in crypto?crypto.randomUUID():String(Date.now())+Math.random().toString(16).slice(2);

/** "58.5 mi round trip · about 1h 25m of driving". */
export function routeText(miles:number,minutes:number){
 const h=Math.floor(minutes/60),m=minutes%60;
 return `${miles} mi round trip · about ${h?`${h}h ${String(m).padStart(2,'0')}m`:`${m} min`} of driving`;
}
/** Same addresses = same route (spacing and capitals don't matter). */
export const routeKey=(stops:string[])=>stops.map(s=>s.trim().toLowerCase().replace(/\s+/g,' ')).join(' | ');
