// Builds the signed work order PDF (laid out like the paper Household Goods Contract) from the crew job data.
import type {Detail,Signature} from './CrewJob';
import {COMPANY,contractPages,DELIVERY,PROPOSAL_TYPES,money,hhmm,splitQuote} from './workorder';
import {formatPhone} from './phone';
import {formatWindow} from './windows';

/** Standard PDF fonts only cover basic Latin: swap curly quotes and dashes for plain ones. */
export const pdfSafe=(s:string)=>s.replace(/[‘’]/g,"'").replace(/[“”]/g,'"').replace(/[–—]/g,'-').replace(/…/g,'...').replace(/[^\x20-\x7E\n -ÿ]/g,'');
const dt=(iso:string|null|undefined)=>iso?new Date(iso).toLocaleString('en-US',{month:'2-digit',day:'2-digit',year:'numeric',hour:'numeric',minute:'2-digit'}):'';
const tm=(iso:string|null|undefined)=>iso?new Date(iso).toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'}):'';

export async function buildWorkOrderPdf(d:Detail):Promise<Blob>{
 const {jsPDF}=await import('jspdf');
 const doc=new jsPDF({unit:'pt',format:'letter'});const W=612,M=40,R=W-M;let y=40;
 const sig=(k:string)=>d.signatures?.find(s=>s.page===k) as Signature|undefined;
 const ensure=(h:number)=>{if(y+h>752){doc.addPage();y=44}};
 const text=(s:string,x:number,size=9,bold=false,maxW=R-x)=>{doc.setFont('helvetica',bold?'bold':'normal');doc.setFontSize(size);const lines=doc.splitTextToSize(pdfSafe(s),maxW) as string[];
  for(const l of lines){ensure(size+3);doc.text(l,x,y);y+=size+3}};
 const rule=()=>{ensure(8);doc.setDrawColor(150);doc.line(M,y,R,y);y+=10};
 const sigRow=(label:string,s:Signature|undefined,who:string)=>{ensure(58);const top=y;doc.setFont('helvetica','normal');doc.setFontSize(8);
  if(s){try{doc.addImage(s.image,'PNG',M,top,150,s.mark==='initials'?30:42)}catch{/* unreadable image */}}
  doc.line(M,top+46,M+200,top+46);doc.text(pdfSafe(`${label}: ${s?s.signer_name:'(not signed)'}`),M,top+56);
  doc.text(pdfSafe(`${who} · ${s?dt(s.signed_at):''}`),M+210,top+56);y=top+66};

 // Header
 doc.setFont('helvetica','bold');doc.setFontSize(13);doc.text('HOUSEHOLD GOODS CONTRACT FOR MOVING SERVICES',W/2,y,{align:'center'});y+=18;
 doc.setFontSize(9);doc.setFont('helvetica','normal');
 doc.text(`Invoice # ${d.invoice_number}`,M,y);doc.text(`${COMPANY.name} · ${COMPANY.street}, ${COMPANY.city} · ${COMPANY.phone}`,W/2,y,{align:'center'});y+=12;
 doc.text(`US DOT #: ${COMPANY.usdot}   TXDMV # ${COMPANY.txdmv}`,M,y);if(d.truck)doc.text(pdfSafe(`Truck: ${d.truck}`),R,y,{align:'right'});y+=8;rule();

 // Customer and addresses
 const c=d.customer;
 text(`Name: ${c?.name??d.customer_name}`,M,10,true);
 text(`PH #1: ${formatPhone(c?.phone)||'-'}    PH #2: ${formatPhone(c?.phone2)||'-'}    Email: ${c?.email||'-'}`,M);
 const pick=d.stops.filter(s=>s.kind==='pickup'),drop=d.stops.filter(s=>s.kind==='dropoff');
 pick.forEach((s,i)=>text(`${i?`${i+1}${i===1?'nd':i===2?'rd':'th'} P/U`:'Pick-up'}: ${s.address}${s.unit?`, Unit ${s.unit}`:''}`,M));
 drop.forEach((s,i)=>text(`Delivery${drop.length>1?` ${i+1}`:''}: ${s.address}${s.unit?`, Unit ${s.unit}`:''}`,M));
 const day=new Date(d.move_date+'T12:00:00Z');
 text(`Date: ${day.toLocaleDateString('en-US',{timeZone:'UTC',month:'2-digit',day:'2-digit',year:'numeric'})}   Day: ${day.toLocaleDateString('en-US',{timeZone:'UTC',weekday:'long'})}   Time: ${formatWindow(d.arrival_time,d.arrival_window_end)}`,M);
 const b=d.bill;
 text(`Start Time: ${tm(d.actual_start_at)}   Finish Time: ${tm(d.actual_end_at)}   Total Time: ${b?hhmm(b.worked_minutes):''}${d.break_minutes?`   (breaks ${d.break_minutes} min)`:''}`,M);
 rule();

 // Charges
 if(b&&d.pricing){const q=d.pricing;const rows:[string,string][]=[];
  if(q.pricing_model==='hourly'){rows.push([`Labor: ${q.crew_size} men @ ${money(q.hourly_rate_cents)} HR x ${hhmm(b.billed_minutes)}`,money(b.labor_cents)]);rows.push(['Service Charge',money(b.service_charge_cents)])}
  else rows.push([`Flat rate (${q.crew_size} men, service charge included)`,money(b.flat_rate_cents)]);
  for(const a of d.add_ons??[])rows.push([`${Number(a.quantity)} ${a.name} @ ${money(a.unit_price_cents)}`,money(a.total_cents)]);
  if(Number(b.discount_cents)>0)rows.push([`Discount${d.discount_reason?` (${d.discount_reason})`:''}`,'-'+money(b.discount_cents)]);
  if(Number(b.card_fee_cents)>0)rows.push(['Card Fee',money(b.card_fee_cents)]);
  rows.push(['Sub-Total',money(Number(b.subtotal_cents)+Number(b.card_fee_cents))]);rows.push(['Deposit Paid',money(b.deposit_paid_cents)]);
  rows.push(['Owed',money(Number(b.owed_cents)+Number(b.card_fee_cents))]);rows.push(['Tip',money(b.tip_cents)]);rows.push(['Balance Due',money(b.balance_cents)]);
  text('CHARGES',M,10,true);
  for(const [l,v] of rows){ensure(13);doc.setFont('helvetica',['Sub-Total','Balance Due'].includes(l)?'bold':'normal');doc.setFontSize(9);doc.text(pdfSafe(l),M,y);doc.text(v,R,y,{align:'right'});y+=13}
  for(const p of d.payments??[])text(`Paid ${dt(p.recorded_at)} by ${p.method==='card'?'credit/debit card':p.method}: ${money(p.amount_cents)}${p.card_fee_cents?` + ${money(p.card_fee_cents)} card fee`:''}${p.tip_cents?` + ${money(p.tip_cents)} tip`:''}${p.reference?` (#${p.reference})`:''}`,M,8);
  rule()}

 // Signed sections, with the exact text each signature was given
 const pages=d.pricing?contractPages(d.pricing):[];const movers=sig('movers');
 const storedText=(key:string)=>sig(key)?.page_text;
 const section=(key:string,title:string,fallback:string,customerLabel:string,withMovers:boolean)=>{const s=sig(key);
  text(title,M,10,true);const [quote,rest]=splitQuote(storedText(key)??fallback);
  if(quote){text(quote,M,9.5,true);y+=6}if(rest)text(rest,M,8.5);y+=4;
  sigRow(customerLabel,s,key==='liability'||key==='limitation'?'Customer initials':'Customer');if(withMovers)sigRow('The Movers',movers,'Crew leader');rule()};
 const pg=(k:string)=>pages.find(p=>p.key===k)?.text??'';
 section('proposal','PROPOSAL',pg('proposal'),'Customer',true);
 section('liability',"CARRIER'S LIABILITY & TERMS",`${pg('liability')}\n\nTYPE OF PROPOSAL PROVIDED: ${PROPOSAL_TYPES.find(p=>p[0]===d.proposal_type)?.[1]??'-'}`,'Customer',false);
 // Work orders signed before 2026-11-28 have a separate Limitation of Liability page: print it as it was signed.
 // Newer ones include the Terms & Conditions receipt in the Carrier's Liability initials above.
 if(sig('limitation'))section('limitation','LIMITATION OF LIABILITY',storedText('limitation')??'','Customer',false);
 section('order','ORDER FOR SERVICE (at origin)',pg('order'),'Customer - At Origin',true);
 section('delivery','DELIVERY RECEIPT (at destination)',DELIVERY.text,'Customer - At Destination',true);
 text(`SPECIAL NOTES: ${d.special_notes||'None'}`,M,9,true);rule();

 text(`Generated ${dt(new Date().toISOString())} by The Movers app. Signatures were captured on the crew leader's device.`,M,7);
 return doc.output('blob');
}
