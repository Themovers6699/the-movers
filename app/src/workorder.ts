// The Movers' Household Goods Contract (3-part carbonless form, 2021), as pages the customer signs on the crew
// leader's phone (owner request 2026-11-29). Wording is from the paper form; two typos fixed: "ad definitions" ->
// "and definitions", "carrier and shopper" -> "carrier and shipper". The exact text shown is saved with each signature.
export type PageKey='proposal'|'liability'|'limitation'|'order'|'delivery'|'movers';
export type Quote={pricing_model:string;crew_size:number;hourly_rate_cents:number|null;flat_rate_cents:number|null;service_charge_cents:number|null;minimum_minutes:number;billing_increment_minutes:number};

// Owner, 2026-11-28: always "The Movers" (no LLC) at the Windrose address. Same address in the customer emails
// (supabase/functions/movers-customer-email) and the proposal/problem page footers.
// textFrom: the Twilio number customer texts come from (owner, 2026-12-03), shown in the texting opt-in.
export const COMPANY={name:'The Movers',street:'7700 Windrose Ave #G300',city:'Plano, TX 75024',phone:'469-200-6699',textFrom:'(469) 336-6933',usdot:'2932527',txdmv:'007057020C'};
export const money=(c:number|null|undefined)=>c==null?'—':(Number(c)/100).toLocaleString('en-US',{style:'currency',currency:'USD'});
export const hhmm=(min:number)=>`${Math.floor(min/60)}h ${String(Math.round(min%60)).padStart(2,'0')}m`;
export const CARD_FEE_RATE=0.03;
export const cardFee=(cents:number)=>Math.round(cents*CARD_FEE_RATE);

/** "$120", or "$120.50" when there are cents. */
export const usd=(c:number|null|undefined)=>{const v=Number(c??0)/100;return '$'+v.toLocaleString('en-US',{minimumFractionDigits:v%1?2:0,maximumFractionDigits:2})};

/** The quote block at the top of the Proposal page, shown in bold (owner's format, 2026-11-28). */
export function quoteLine(q:Quote){
 if(q.pricing_model==='flat')return `Quote: ${q.crew_size}-men @ ${usd(q.flat_rate_cents)} flat rate\nService charge included`;
 const sc=Number(q.service_charge_cents??0);
 return [`Quote: ${q.crew_size}-men @ ${usd(q.hourly_rate_cents)}/hour`,...(sc>0?[`Service Charge: ${usd(sc)}`]:[]),`${q.minimum_minutes/60}-hour minimum required`].join('\n');
}
/** Splits a page's text into its bold quote block (first paragraph, when it is a quote) and the rest.
 *  Works for saved text too; older saved pages began with "Your quote:". */
export function splitQuote(text:string):[string,string]{
 if(!/^(Your quote|Quote):/.test(text))return ['',text];
 const i=text.indexOf('\n\n');return i<0?[text,'']:[text.slice(0,i),text.slice(i+2)];
}

// The full HOUSEHOLD GOOD CARRIER LIMITATION OF LIABILITY (page 2 of the paper form) is no longer shown on the phone
// (owner, 2026-11-28): it is emailed as app/public/docs/limitation-of-liability.pdf with the Written Proposal. The
// customer initials its receipt on the same page as Carrier's Liability (one set of initials, page key 'liability').
// Work orders signed before that change may also have a separate 'limitation' page, which the PDF still prints.
export const TERMS_TITLE='HOUSEHOLD GOOD CARRIER LIMITATION OF LIABILITY';
export const TERMS_RECEIPT=`TERMS & CONDITIONS: I have electronically received the "${TERMS_TITLE}" (Terms & Conditions) as a PDF file attached to my "Written Proposal" email, and I have read and understand it.`;
const LIABILITY=`CARRIER’S LIABILITY: A household goods carrier’s liability for loss or damages to any shipment is $.60 cents per pound per article unless the carrier and shipper agree, in writing, to a greater level of liability. This is not insurance.`;

const ORDER_START='ORDER FOR SERVICE: By my signature below, I certify the services set forth herein, subject to the terms and conditions and definitions of the Household Good Carrier Limitation of Liability (Terms & Conditions) I received by email, which I have read and understand, were duly ordered by me.';
const ORDER_END='I further agree to pay all charges to the driver of the van in charge by CASH, CREDIT/DEBIT CARD, or with an appropriate personal or corporate CHECK immediately upon completion of move. There will be a $35.00 charge for returned checks.';
/** Order for Service: hourly moves keep the paper form's wording; flat-rate moves get the owner's flat-rate clause
 *  (2026-11-28): the flat rate covers only the inventory quoted, and added items cost extra or switch the move to hourly. */
export function orderText(q:Quote){
 const pay=q.pricing_model==='flat'
  ?`I further certify that I agree to pay the FLAT RATE of ${money(q.flat_rate_cents)} quoted in my Written Proposal. The flat rate covers ONLY the items and services listed in my Written Proposal, based on the inventory I provided. If I add items or services, or my inventory is larger than I described, I agree to pay additional charges for them, or The Movers may change this move to The Movers' hourly rate for my crew size, plus the service charge. The crew leader will tell me about any change before the additional items are loaded.`
  :'I further certify that I agree to pay all charges based upon the actual time the job takes, number of vans used, hours of labor, drive charges, packing materials used, storage vaults required.';
 return `${ORDER_START} ${pay} ${ORDER_END}`;
}

export type Page={key:PageKey;title:string;mark:'signature'|'initials';signer:'customer'|'movers';text:string};

/** Proposal type and maximum price (Texas 43 TAC §218.56; owner 2026-12-09), set automatically by the database from the
 *  pricing: flat rate = Binding, max = flat rate + add-ons; hourly = Not-to-exceed, max = the Pricing page amount. */
export type Proposal={type:'binding'|'not_to_exceed';max_cents:number};
export const proposalLabel=(type:string|null|undefined)=>type==='binding'?'Binding':type==='not_to_exceed'?'Not-to-exceed':'—';
/** Older app data without a 'proposal' falls back to the type from the pricing and the paper form's $10,000. */
export const proposalOf=(q:Quote,p?:Proposal|null):Proposal=>p??{type:q.pricing_model==='flat'?'binding':'not_to_exceed',max_cents:1000000};
export function maximumSentence(q:Quote,p?:Proposal|null){const pr=proposalOf(q,p);
 return `TYPE OF PROPOSAL: ${proposalLabel(pr.type).toUpperCase()}. The maximum amount that customer is required to pay is ${money(pr.max_cents)}${pr.type==='binding'?' (the flat rate plus any additional items listed)':''}, not counting the ${CARD_FEE_RATE*100}% card fee when paying by card.`}

/** The pages in signing order. Pages 1-3 + The Movers before the job starts; Delivery Receipt after Finish. */
export function contractPages(q:Quote,p?:Proposal|null):Page[]{
 return [
  {key:'proposal',title:'Proposal',mark:'signature',signer:'customer',text:`${quoteLine(q)}

THIS PROPOSAL IS FOR THE LISTED ITEMS AND SERVICES ONLY. ADDITIONAL ITEMS AND SERVICES MAY RESULT IN ADDITIONAL COST. Transportation charges are due upon unloading at the final destination. ${maximumSentence(q,p)} Payment shall be made with: Credit Card, Cash or Personal/Corporate Check.

I received the TX DMV “Rights and Responsibilities” pamphlet via a PDF file and the "Written Proposal" via email.

${q.pricing_model==='flat'?'I agree to accept this proposal with a flat rate quote.':'I agree to accept this proposal with an hourly rate quote and I do not require the estimated number of hours to complete this proposal.'}`},
  {key:'liability',title:'Carrier’s Liability & Terms',mark:'initials',signer:'customer',text:`${LIABILITY}\n\n${TERMS_RECEIPT}`},
  {key:'order',title:'Order for Service',mark:'signature',signer:'customer',text:orderText(q)},
  {key:'movers',title:'The Movers',mark:'signature',signer:'movers',text:`Crew leader signature for ${COMPANY.name}.`},
 ];
}
export const DELIVERY:Page={key:'delivery',title:'Delivery Receipt',mark:'signature',signer:'customer',text:`DELIVERY RECEIPT: I certify that the above services were rendered and that I have personally inspected the van and all articles received by the company have been delivered to me at the destination in good and acceptable condition unless specifically noted in the special notes section.`};
/** Liability page text includes the proposal type chosen, so the saved copy shows what was signed. */
export const withProposalType=(text:string,type:string)=>`${text}

TYPE OF PROPOSAL PROVIDED: ${proposalLabel(type)}`;
