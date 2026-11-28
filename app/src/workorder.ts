// The Movers' Household Goods Contract (3-part carbonless form, 2021), as pages the customer signs on the crew
// leader's phone (owner request 2026-11-29). Wording is from the paper form; two typos fixed: "ad definitions" ->
// "and definitions", "carrier and shopper" -> "carrier and shipper". The exact text shown is saved with each signature.
export type PageKey='proposal'|'liability'|'limitation'|'order'|'delivery'|'movers';
export type Quote={pricing_model:string;crew_size:number;hourly_rate_cents:number|null;flat_rate_cents:number|null;service_charge_cents:number|null;minimum_minutes:number;billing_increment_minutes:number};

export const COMPANY={name:'The Movers LLC',street:'3401 K Ave',city:'Plano, TX 75074',phone:'469-200-6699',usdot:'2932527',txdmv:'007057020C'};
export const money=(c:number|null|undefined)=>c==null?'—':(Number(c)/100).toLocaleString('en-US',{style:'currency',currency:'USD'});
export const hhmm=(min:number)=>`${Math.floor(min/60)}h ${String(Math.round(min%60)).padStart(2,'0')}m`;
export const CARD_FEE_RATE=0.03;
export const cardFee=(cents:number)=>Math.round(cents*CARD_FEE_RATE);

export function quoteLine(q:Quote){
 return q.pricing_model==='flat'
  ?`Your quote: ${q.crew_size} movers, flat rate ${money(q.flat_rate_cents)} (service charge included).`
  :`Your quote: ${q.crew_size} movers at ${money(q.hourly_rate_cents)} per hour plus a ${money(q.service_charge_cents)} service charge. ${q.minimum_minutes/60}-hour minimum, then billed in ${q.billing_increment_minutes}-minute increments.`;
}

// The full HOUSEHOLD GOOD CARRIER LIMITATION OF LIABILITY (page 2 of the paper form) is no longer shown on the phone
// (owner, 2026-11-28): it is emailed as app/public/docs/limitation-of-liability.pdf with the Written Proposal, and the
// customer initials this receipt page instead. The page key stays 'limitation' so saved signatures keep working.
export const TERMS_TITLE='HOUSEHOLD GOOD CARRIER LIMITATION OF LIABILITY';
const TERMS_RECEIPT=`TERMS & CONDITIONS: I have electronically received the "${TERMS_TITLE}" (Terms & Conditions) as a PDF file attached to my "Written Proposal" email, and I have read and understand it.`;

export type Page={key:PageKey;title:string;mark:'signature'|'initials';signer:'customer'|'movers';text:string};

/** The pages in signing order. Pages 1-4 + The Movers before the job starts; Delivery Receipt after Finish. */
export function contractPages(q:Quote):Page[]{
 return [
  {key:'proposal',title:'Proposal',mark:'signature',signer:'customer',text:`${quoteLine(q)}

THIS PROPOSAL IS FOR THE LISTED ITEMS AND SERVICES ONLY. ADDITIONAL ITEMS AND SERVICES MAY RESULT IN ADDITIONAL COST. Transportation charges are due upon unloading at the final destination. The maximum amount that customer is required to pay is $10,000.00. Payment shall be made with: Credit Card, Cash or Personal/Corporate Check.

I received the TX DMV “Rights and Responsibilities” pamphlet via a PDF file and the "Written Proposal" via email.

${q.pricing_model==='flat'?'I agree to accept this proposal with a flat rate quote.':'I agree to accept this proposal with an hourly rate quote and I do not require the estimated number of hours to complete this proposal.'}`},
  {key:'liability',title:'Carrier’s Liability',mark:'initials',signer:'customer',text:`CARRIER’S LIABILITY: A household goods carrier’s liability for loss or damages to any shipment is $.60 cents per pound per article unless the carrier and shipper agree, in writing, to a greater level of liability. This is not insurance.`},
  {key:'limitation',title:'Terms & Conditions',mark:'initials',signer:'customer',text:TERMS_RECEIPT},
  {key:'order',title:'Order for Service',mark:'signature',signer:'customer',text:`ORDER FOR SERVICE: By my signature below, I certify the services set forth herein, subject to the terms and conditions and definitions of the Household Good Carrier Limitation of Liability (Terms & Conditions) I received by email, which I have read and understand, were duly ordered by me. I further certify that I agree to pay all charges based upon the actual time the job takes, number of vans used, hours of labor, drive charges, packing materials used, storage vaults required. I further agree to pay all charges to the driver of the van in charge by CASH, CREDIT/DEBIT CARD, or with an appropriate personal or corporate CHECK immediately upon completion of move. There will be a $35.00 charge for returned checks.`},
  {key:'movers',title:'The Movers',mark:'signature',signer:'movers',text:`Signed for ${COMPANY.name} by the crew leader. This signature is used on The Movers lines of this contract (Proposal, Order for Service and Delivery Receipt).`},
 ];
}
export const DELIVERY:Page={key:'delivery',title:'Delivery Receipt',mark:'signature',signer:'customer',text:`DELIVERY RECEIPT: I certify that the above services were rendered and that I have personally inspected the van and all articles received by the company have been delivered to me at the destination in good and acceptable condition unless specifically noted in the special notes section.`};
export const PROPOSAL_TYPES:[string,string][]=[['binding','Binding'],['not_to_exceed','Not-to-exceed']];
/** Liability page text includes the proposal type chosen, so the saved copy shows what was signed. */
export const withProposalType=(text:string,type:string)=>`${text}

TYPE OF PROPOSAL PROVIDED: ${PROPOSAL_TYPES.find(p=>p[0]===type)?.[1]??'—'}`;
export const defaultProposalType=(q:Quote)=>q.pricing_model==='flat'?'binding':'not_to_exceed';
