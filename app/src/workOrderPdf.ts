// The receipt: the signed work order PDF (the paper Household Goods Contract's content), laid out to read like a
// receipt (owner request 2026-12-07: "more legible"). Used by the crew phone after payment and by the office.
import type {Detail,Signature} from './CrewJob';
import {COMPANY,contractPages,DELIVERY,PROPOSAL_TYPES,money,hhmm,splitQuote} from './workorder';
import {formatPhone} from './phone';
import {formatWindow} from './windows';

/** Standard PDF fonts only cover basic Latin: swap curly quotes and dashes for plain ones. */
export const pdfSafe=(s:string)=>s.replace(/[‘’]/g,"'").replace(/[“”]/g,'"').replace(/[–—]/g,'-').replace(/…/g,'...').replace(/[^\x20-\x7E\n -ÿ]/g,'');
const when=(iso:string|null|undefined)=>iso?new Date(iso).toLocaleString('en-US',{month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit'}):'';
const tm=(iso:string|null|undefined)=>iso?new Date(iso).toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'}):'';
const METHOD:Record<string,string>={card:'Card',square:'Card (paid online)',cash:'Cash',zelle:'Zelle',check:'Check'};

const NAVY:[number,number,number]=[26,48,65],GRAY:[number,number,number]=[95,110,122],LINE:[number,number,number]=[214,222,229],SOFT:[number,number,number]=[244,247,249],GREEN:[number,number,number]=[46,125,79],AMBER:[number,number,number]=[176,112,0];

/** Logo for the header (the app's email logo); skipped quietly if it cannot be loaded. */
async function loadLogo():Promise<string|undefined>{
 try{if(typeof fetch!=='function'||typeof location==='undefined')return undefined;const r=await fetch('/brand/logo-email.png');if(!r.ok)return undefined;const b=await r.blob();
  return await new Promise<string>((ok,no)=>{const f=new FileReader();f.onload=()=>ok(String(f.result));f.onerror=no;f.readAsDataURL(b)})}catch{return undefined}
}

export async function buildWorkOrderPdf(d:Detail,opts:{logo?:string}={}):Promise<Blob>{
 const {jsPDF}=await import('jspdf');
 const doc=new jsPDF({unit:'pt',format:'letter'});const W=612,M=40,R=W-M,CW=R-M,BOTTOM=752;let y=36;
 const logo=opts.logo??await loadLogo();
 const sig=(k:string)=>d.signatures?.find(s=>s.page===k) as Signature|undefined;
 const font=(size:number,bold=false,color:[number,number,number]=[30,30,30])=>{doc.setFont('helvetica',bold?'bold':'normal');doc.setFontSize(size);doc.setTextColor(...color)};
 const wrap=(s:string,size:number,maxW:number,bold=false)=>{font(size,bold);return doc.splitTextToSize(pdfSafe(s),maxW) as string[]};
 const ensure=(h:number)=>{if(y+h>BOTTOM){doc.addPage();y=44}};
 const b=d.bill,c=d.customer,q=d.pricing;
 const paidAtJob=Number(b?.paid_cents??0),dep=Number(b?.deposit_paid_cents??0),fees=Number(b?.card_fee_cents??0),tips=Number(b?.tip_cents??0),due=Number(b?.balance_cents??0);
 const totalPaid=dep+paidAtJob+fees+tips;

 // ---- Header: logo + company (left), RECEIPT + invoice + status (right)
 if(logo){try{const p=doc.getImageProperties(logo);const h=46,w=Math.min(120,p.width*h/p.height);doc.addImage(logo,'PNG',M,y,w,h)}catch{/* unreadable logo */}}
 font(8.5,false,GRAY);
 doc.text(pdfSafe(`${COMPANY.name} · ${COMPANY.street}, ${COMPANY.city}`),M,y+60);
 doc.text(pdfSafe(`${COMPANY.phone} · www.themoverz.com · US DOT ${COMPANY.usdot} · TXDMV ${COMPANY.txdmv}`),M,y+71);
 font(22,true,NAVY);doc.text('RECEIPT',R,y+16,{align:'right'});
 font(9,false,GRAY);doc.text(`Invoice # ${d.invoice_number}`,R,y+31,{align:'right'});
 const day=new Date(d.move_date+'T12:00:00Z');
 doc.text(`Move date: ${day.toLocaleDateString('en-US',{timeZone:'UTC',weekday:'short',month:'short',day:'numeric',year:'numeric'})}`,R,y+43,{align:'right'});
 if(b){const label=due===0&&totalPaid>0?'PAID IN FULL':`BALANCE DUE ${money(due)}`;font(10,true,[255,255,255]);const w=doc.getTextWidth(label)+20;
  doc.setFillColor(...(due===0&&totalPaid>0?GREEN:AMBER));doc.roundedRect(R-w,y+52,w,20,4,4,'F');doc.text(label,R-w/2,y+65.5,{align:'center'})}
 y+=82;doc.setDrawColor(...NAVY);doc.setLineWidth(2);doc.line(M,y,R,y);doc.setLineWidth(0.6);y+=14;
 font(8.5,true,GRAY);doc.text('HOUSEHOLD GOODS CONTRACT FOR MOVING SERVICES · SIGNED WORK ORDER',M,y);y+=12;

 // ---- Boxes: Customer | Move, then Addresses
 const box=(x:number,top:number,w:number,title:string,rows:{t:string;bold?:boolean}[])=>{const lines=rows.flatMap(r=>wrap(r.t,9.5,w-16,r.bold).map(l=>({l,bold:r.bold})));
  const h=22+lines.length*13+6;doc.setDrawColor(...LINE);doc.setFillColor(...SOFT);doc.roundedRect(x,top,w,h,4,4,'FD');
  font(7.5,true,GRAY);doc.text(title,x+8,top+13);let yy=top+28;for(const r of lines){font(9.5,!!r.bold);doc.text(r.l,x+8,yy);yy+=13}return h};
 const half=(CW-12)/2;
 const custRows=[{t:c?.name??d.customer_name,bold:true},{t:`Phone: ${formatPhone(c?.phone)||'-'}${c?.phone2?` · ${formatPhone(c.phone2)}`:''}`},{t:`Email: ${c?.email||'-'}`}];
 const crew=q?`${q.crew_size} movers`:'';
 const moveRows=[{t:`${day.toLocaleDateString('en-US',{timeZone:'UTC',weekday:'long',month:'long',day:'numeric',year:'numeric'})}`,bold:true},
  {t:`Arrival window: ${formatWindow(d.arrival_time,d.arrival_window_end)}`},{t:[crew,d.truck?`Truck: ${d.truck}`:''].filter(Boolean).join(' · ')||' '},
  ...(d.actual_start_at?[{t:`On the job: ${tm(d.actual_start_at)} - ${tm(d.actual_end_at)}${d.break_minutes?` (${d.break_minutes} min breaks)`:''}`}]:[]),
  ...(b&&q?.pricing_model==='hourly'?[{t:`Time worked ${hhmm(b.worked_minutes)} · billed ${hhmm(b.billed_minutes)}`}]:[])];
 const est=(rows:{t:string;bold?:boolean}[])=>22+rows.flatMap(r=>wrap(r.t,9.5,half-16,r.bold)).length*13+6;
 const top=y,hh=Math.max(est(custRows),est(moveRows));ensure(hh);
 box(M,top,half,'CUSTOMER',custRows);box(M+half+12,top,half,'MOVE',moveRows);
 // equalize heights visually
 y=top+hh+8;
 const stops=d.stops.map((s,i)=>({t:`${s.kind==='pickup'?'Pick-up':'Drop-off'}${d.stops.filter(x=>x.kind===s.kind).length>1?` ${d.stops.filter(x=>x.kind===s.kind).indexOf(s)+1}`:''}: ${s.address}${s.unit?`, Unit ${s.unit}`:''}`,bold:i===-1}));
 ensure(22+stops.length*13+6);y+=box(M,y,CW,'ADDRESSES',stops)+12;

 // ---- Charges and payments
 const tableHead=(title:string)=>{ensure(40);doc.setFillColor(...NAVY);doc.rect(M,y,CW,18,'F');font(8.5,true,[255,255,255]);doc.text(title,M+8,y+12.5);doc.text('AMOUNT',R-8,y+12.5,{align:'right'});y+=18};
 const row=(label:string,amount:string,o:{bold?:boolean;fill?:boolean;color?:[number,number,number];size?:number}={})=>{const size=o.size??9.5;const ls=wrap(label,size,CW-120,o.bold);const h=Math.max(18,ls.length*12+6);ensure(h);
  if(o.fill){doc.setFillColor(...SOFT);doc.rect(M,y,CW,h,'F')}font(size,!!o.bold,o.color);ls.forEach((l,i)=>doc.text(l,M+8,y+12.5+i*12));doc.text(amount,R-8,y+12.5,{align:'right'});
  doc.setDrawColor(...LINE);doc.line(M,y+h,R,y+h);y+=h};
 if(b&&q){
  tableHead('MOVING CHARGES');
  if(q.pricing_model==='hourly'){row(`Labor: ${q.crew_size} movers @ ${money(q.hourly_rate_cents)}/hour x ${hhmm(b.billed_minutes)} billed`,money(b.labor_cents));row('Service charge',money(b.service_charge_cents))}
  else row(`Flat rate: ${q.crew_size} movers (service charge included)`,money(b.flat_rate_cents));
  for(const a of d.add_ons??[])row(`${a.name} (${Number(a.quantity)} x ${money(a.unit_price_cents)})`,money(a.total_cents));
  if(Number(b.discount_cents)>0)row(`Discount${d.discount_reason?`: ${d.discount_reason}`:''}`,'-'+money(b.discount_cents));
  row('Moving charges total',money(b.subtotal_cents),{bold:true,fill:true});
  if(dep>0)row('Deposit paid before the move','-'+money(dep));
  row('Due at the move',money(Number(b.owed_cents)),{bold:true});
  y+=8;tableHead('PAYMENTS');
  if(dep>0)row('Deposit',money(dep));
  for(const p of d.payments??[]){const extra=[p.card_fee_cents?`${money(p.card_fee_cents)} card fee (3%)`:'',p.tip_cents?`${money(p.tip_cents)} tip`:''].filter(Boolean).join(' + ');
   row(`${METHOD[p.method]??p.method} · ${when(p.recorded_at)}${p.reference&&p.method==='check'?` · Check #${p.reference}`:''}${extra?`\n${money(p.amount_cents)} toward the move + ${extra}`:''}`,money(Number(p.amount_cents)+Number(p.card_fee_cents)+Number(p.tip_cents)))}
  if(!(d.payments??[]).length&&dep===0)row('No payments recorded','$0.00',{color:GRAY});
  row('TOTAL PAID',money(totalPaid),{bold:true,fill:true,size:11});
  row('BALANCE DUE',money(due),{bold:true,fill:true,size:11,color:due===0?GREEN:AMBER});
  if(tips>0||fees>0){font(8,false,GRAY);ensure(14);y+=11;doc.text(pdfSafe(`Total paid includes ${[fees?`${money(fees)} card fee`:'',tips?`${money(tips)} tip for the crew`:''].filter(Boolean).join(' and ')}.`),M,y)}
  y+=12}

 // ---- Special notes (from the delivery receipt)
 const notes=(d.special_notes??'').trim();
 {const ls=wrap(notes||'None. All items delivered in good condition.',9.5,CW-24);const h=24+ls.length*13;ensure(h+10);
  doc.setFillColor(...(notes?[255,248,230] as [number,number,number]:SOFT));doc.setDrawColor(...(notes?[240,200,120] as [number,number,number]:LINE));doc.roundedRect(M,y,CW,h,4,4,'FD');
  font(7.5,true,GRAY);doc.text('SPECIAL NOTES (DAMAGE OR ITEMS NOT IN GOOD CONDITION)',M+10,y+13);font(9.5,!!notes);ls.forEach((l,i)=>doc.text(l,M+10,y+27+i*13));y+=h+10}

 // ---- Signed sections: each box kept on one page together with its signature(s)
 const pages=q?contractPages(q):[];const pg=(k:string)=>pages.find(p=>p.key===k)?.text??'';
 type Signer={s:Signature|undefined;who:string};
 const section=(title:string,body:string,signers:Signer[])=>{const [quote,rest]=splitQuote(body);
  const ql=quote?wrap(quote,9.5,CW-20,true):[],rl=rest?wrap(rest,8.5,CW-20):[];const sigH=Math.max(...signers.map(x=>x.s?(x.s.mark==='initials'?26:32):20));
  // 30 = title band; 4 = gap before the signature; 25 = name + date lines and padding under the signature line.
  const h=30+ql.length*12+(ql.length?6:0)+rl.length*11+4+sigH+25;ensure(h+8);const top=y;
  doc.setDrawColor(...LINE);doc.roundedRect(M,top,CW,h,4,4,'S');font(10,true,NAVY);doc.text(pdfSafe(title),M+10,top+15);let yy=top+30;
  for(const l of ql){font(9.5,true);doc.text(l,M+10,yy);yy+=12}if(ql.length)yy+=6;for(const l of rl){font(8.5,false,[50,50,50]);doc.text(l,M+10,yy);yy+=11}yy+=4;
  signers.forEach(({s,who},i)=>{const x=M+10+i*(CW/2);
   if(s){try{doc.addImage(s.image,'PNG',x,yy,s.mark==='initials'?80:135,sigH-4)}catch{/* unreadable image */}}
   doc.setDrawColor(...GRAY);doc.line(x,yy+sigH,x+220,yy+sigH);font(8,false,GRAY);
   doc.text(pdfSafe(s?`${s.mark==='initials'?'Initialed':'Signed'} by ${s.signer_name} (${who})`:`${who.charAt(0).toUpperCase()+who.slice(1)}: not signed`),x,yy+sigH+10);
   if(s)doc.text(when(s.signed_at),x,yy+sigH+19)});
  y=top+h+7};
 const stored=(k:string)=>sig(k)?.page_text;
 const customer=(k:string):Signer=>({s:sig(k),who:'customer'});
 doc.addPage();y=44;
 font(12,true,NAVY);doc.text('SIGNED AGREEMENTS',M,y);font(8.5,false,GRAY);doc.text(pdfSafe(`${c?.name??d.customer_name} · Invoice # ${d.invoice_number}`),R,y,{align:'right'});
 y+=6;doc.setDrawColor(...NAVY);doc.setLineWidth(1);doc.line(M,y,R,y);doc.setLineWidth(0.6);y+=12;
 section('1. Proposal',stored('proposal')??pg('proposal'),[customer('proposal')]);
 section("2. Carrier's Liability & Terms",stored('liability')??`${pg('liability')}\n\nTYPE OF PROPOSAL PROVIDED: ${PROPOSAL_TYPES.find(p=>p[0]===d.proposal_type)?.[1]??'-'}`,[customer('liability')]);
 // Work orders signed before 2026-11-28 have a separate Limitation of Liability page: printed as it was signed.
 if(sig('limitation'))section('Limitation of Liability',stored('limitation')??'',[customer('limitation')]);
 // The crew leader signs once for The Movers; shown beside the customer's Order for Service signature, as on the paper form.
 section('3. Order for Service (at pick-up)',stored('order')??pg('order'),[customer('order'),{s:sig('movers'),who:`crew leader, for ${COMPANY.name}`}]);
 section('4. Delivery Receipt (at drop-off)',stored('delivery')?.split('\n\nSPECIAL NOTES:')[0]??DELIVERY.text,[customer('delivery')]);

 // ---- Footer on every page
 const n=doc.getNumberOfPages();for(let i=1;i<=n;i++){doc.setPage(i);font(7.5,false,GRAY);doc.setDrawColor(...LINE);doc.line(M,760,R,760);
  doc.text(pdfSafe(`${COMPANY.name} · ${COMPANY.phone} · www.themoverz.com · Invoice # ${d.invoice_number}`),M,772);doc.text(`Page ${i} of ${n}`,R,772,{align:'right'});
  if(i===n)doc.text(pdfSafe(`Created ${when(new Date().toISOString())}. Signatures were captured on the crew leader's device. Thank you for moving with ${COMPANY.name}!`),M,782)}
 return doc.output('blob');
}
