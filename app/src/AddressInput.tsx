import {useEffect,useId,useRef,useState} from 'react';
import {supabase} from './supabase';
import {addressFromPlace,newSessionToken,parseSuggestions,type Suggestion} from './maps';

/** Address box with Google suggestions as you type (owner request 2026-12-03). The lookups go through our server
 *  function movers-maps (2026-12-05): no Google key in the website, office staff only. Needs a company (companyId);
 *  without one, or if Google is unreachable, it is a plain text box: typing an address by hand always works. */
export default function AddressInput({value,onChange,companyId,disabled,required,placeholder,maxLength=300,ariaLabel}:{value:string;onChange:(v:string)=>void;companyId?:string;disabled?:boolean;required?:boolean;placeholder?:string;maxLength?:number;ariaLabel?:string}){
 const [items,setItems]=useState<Suggestion[]>([]),[open,setOpen]=useState(false),[active,setActive]=useState(-1);
 const session=useRef(newSessionToken()),typed=useRef(false),seq=useRef(0),off=useRef(false),listId=useId();
 useEffect(()=>{
  if(!companyId||off.current||!typed.current||value.trim().length<4){setItems([]);return}
  const n=++seq.current,t=setTimeout(async()=>{
   try{const r=await supabase.functions.invoke('movers-maps',{body:{mode:'suggest',company_id:companyId,input:value,session:session.current}});
    if(n!==seq.current)return;
    if(r.error){if((r.error as {context?:{status?:number}}).context?.status===503)off.current=true;setItems([]);return}
    const list=parseSuggestions(r.data);setItems(list);setOpen(list.length>0);setActive(-1)}
   catch{if(n===seq.current)setItems([])}},300);
  return()=>clearTimeout(t)},[value,companyId]);
 async function pick(s:Suggestion){setOpen(false);setItems([]);typed.current=false;onChange(s.full);
  try{const r=await supabase.functions.invoke('movers-maps',{body:{mode:'place',company_id:companyId,placeId:s.placeId,session:session.current}});
   if(!r.error)onChange(addressFromPlace(r.data,s.full))}catch{/* keep the suggestion text */}
  session.current=newSessionToken()}
 function key(e:React.KeyboardEvent){if(!open||!items.length)return;
  if(e.key==='ArrowDown'){e.preventDefault();setActive(i=>(i+1)%items.length)}
  else if(e.key==='ArrowUp'){e.preventDefault();setActive(i=>(i<=0?items.length:i)-1)}
  else if(e.key==='Enter'&&active>=0){e.preventDefault();pick(items[active])}
  else if(e.key==='Escape')setOpen(false)}
 return <div className="addressinput">
  <input value={value} disabled={disabled} required={required} maxLength={maxLength} placeholder={placeholder} aria-label={ariaLabel} autoComplete="off"
   role="combobox" aria-expanded={open} aria-controls={listId} aria-autocomplete="list" aria-activedescendant={active>=0?`${listId}-${active}`:undefined}
   onChange={e=>{typed.current=true;onChange(e.target.value)}} onKeyDown={key} onBlur={()=>setTimeout(()=>setOpen(false),150)} onFocus={()=>{if(items.length)setOpen(true)}}/>
  {open&&<ul className="addresslist" id={listId} role="listbox">
   {items.map((s,i)=><li key={s.placeId} id={`${listId}-${i}`} role="option" aria-selected={i===active} className={i===active?'active':''} onMouseDown={e=>{e.preventDefault();pick(s)}}>
    <b>{s.main}</b>{s.secondary&&<small>{s.secondary}</small>}</li>)}
   <li className="poweredby" aria-hidden="true">powered by Google</li>
  </ul>}
 </div>;
}
