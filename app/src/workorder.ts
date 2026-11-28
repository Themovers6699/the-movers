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

const LIMITATION=`HOUSEHOLD GOOD CARRIER LIMITATION OF LIABILITY

(1) Section 1 General Provisions
(A) For the purposes of this subsection, the following terms will mean:
(i) Household goods carrier-the motor carrier/mover contracted to transport a shipment of household goods.
(ii) Shipper-the owner of the household goods shipment or his representative.
(B) Changes to the moving service contract are not valid unless agreed to in writing by the household goods carrier and the shipper.
(C) Household goods carriers will transport shipments with reasonable dispatch. Reasonable dispatch requires the transportation of a shipment within the agreed period of time shown on the moving services contract, except when circumstances beyond the carrier’s control, force majeure, prevent or delay transportation.
(D) Moving services contracts must comply with all other applicable laws of the State of Texas.

(2) Section 2 Cargo Liability Provisions
(A) The household goods carrier is liable for any loss or damage to the shipment, except as listed in Subparagraphs (B), and (C).
(B) The household goods carrier is not responsible for loss, damage, or delay due to acts of God, acts of civil authorities; defects in the shipment, a riot, a strike, or an act or default of the shipper.
(C) The household goods carrier is not liable for loss or damage caused by dangerous or explosive goods unless the shipper notifies the carrier, in writing, of the nature of the goods and the carrier agrees, in writing, to the transportation of these goods.

(3) Section 3—Claims Provisions
(A) Not responsible for washer or refrigerator assembly or disassembly with faulty water valves. We assume NO responsibility for items that have electrical adaptors or require the replacement of electrical cords on dryers.
(B) A household goods carrier is not liable for any claim that is not filed within 90 days of the delivery of the shipment to the final destination. A household goods carrier is not liable for any claim that is not filed within 90 days after a reasonable time for delivery has elapsed for shipments that were not delivered.
(C) Walls, floors, and ceiling damages are limited to a maximum reimbursement of $50.00.
(D) Not responsible for items previously repaired or items that are cracked, bent or damaged before our arrival.
(E) Not responsible for water damage caused by refrigerators, washers, water coolers or other items that may contain water.
(F) Not responsible for valuables such as jewelry, guns or collectables.

(4) Section 4 Payment Provisions
The shipper must pay the freight charges upon delivery unless the shipper and household goods carrier agree otherwise.

(5) Section 5 Provisions for Shipments Not Delivered
(A) A household goods carrier may place a shipment of household goods into storage if the shipper is not available for delivery of the goods as scheduled.
(B) The cost of such storage is the responsibility of the shipper of the household goods.
(C) A shipment of household goods placed in storage is subject to liens for storage, freight, and other lawful charges.
(D) A household goods carrier must issue written notice of the storage of the household goods to the shipper at each address shown on the moving services contract within three days of placing the goods in storage.
(E) If the shipper refuses to accept or does not claim the household goods within 15 days of the written notice of storage, the household goods carrier may begin the process of selling the goods at public sale, as prescribed in Transportation Code, Chapter 6.
(F) A household goods carrier must give written notice of the public sale to the shipper at each address shown on the moving services contract.
(G) The moving services contract does not prohibit the sale of the goods under any other lawful manner if the method set out in the contract cannot be reasonably accomplished.`;

export type Page={key:PageKey;title:string;mark:'signature'|'initials';signer:'customer'|'movers';text:string};

/** The pages in signing order. Pages 1-4 + The Movers before the job starts; Delivery Receipt after Finish. */
export function contractPages(q:Quote):Page[]{
 return [
  {key:'proposal',title:'Proposal',mark:'signature',signer:'customer',text:`${quoteLine(q)}

THIS PROPOSAL IS FOR THE LISTED ITEMS AND SERVICES ONLY. ADDITIONAL ITEMS AND SERVICES MAY RESULT IN ADDITIONAL COST. Transportation charges are due upon unloading at the final destination. The maximum amount that customer is required to pay is $10,000.00. Payment shall be made with: Credit Card, Cash or Personal/Corporate Check.

I received the TX DMV “Rights and Responsibilities” pamphlet via a PDF file and the "Written Proposal" via email.

${q.pricing_model==='flat'?'I agree to accept this proposal with a flat rate quote.':'I agree to accept this proposal with an hourly rate quote and I do not require the estimated number of hours to complete this proposal.'}`},
  {key:'liability',title:'Carrier’s Liability',mark:'initials',signer:'customer',text:`CARRIER’S LIABILITY: A household goods carrier’s liability for loss or damages to any shipment is $.60 cents per pound per article unless the carrier and shipper agree, in writing, to a greater level of liability. This is not insurance.`},
  {key:'limitation',title:'Limitation of Liability',mark:'initials',signer:'customer',text:LIMITATION},
  {key:'order',title:'Order for Service',mark:'signature',signer:'customer',text:`ORDER FOR SERVICE: By my signature below, I certify the services set forth herein, subject to the terms and conditions and definitions of the Limitation of Liability, which I have read and understand, were duly ordered by me. I further certify that I agree to pay all charges based upon the actual time the job takes, number of vans used, hours of labor, drive charges, packing materials used, storage vaults required. I further agree to pay all charges to the driver of the van in charge by CASH, CREDIT/DEBIT CARD, or with an appropriate personal or corporate CHECK immediately upon completion of move. There will be a $35.00 charge for returned checks.`},
  {key:'movers',title:'The Movers',mark:'signature',signer:'movers',text:`Signed for ${COMPANY.name} by the crew leader. This signature is used on The Movers lines of this contract (Proposal, Order for Service and Delivery Receipt).`},
 ];
}
export const DELIVERY:Page={key:'delivery',title:'Delivery Receipt',mark:'signature',signer:'customer',text:`DELIVERY RECEIPT: I certify that the above services were rendered and that I have personally inspected the van and all articles received by the company have been delivered to me at the destination in good and acceptable condition unless specifically noted in the special notes section.`};
export const PROPOSAL_TYPES:[string,string][]=[['binding','Binding'],['not_to_exceed','Not-to-exceed']];
/** Liability page text includes the proposal type chosen, so the saved copy shows what was signed. */
export const withProposalType=(text:string,type:string)=>`${text}

TYPE OF PROPOSAL PROVIDED: ${PROPOSAL_TYPES.find(p=>p[0]===type)?.[1]??'—'}`;
export const defaultProposalType=(q:Quote)=>q.pricing_model==='flat'?'binding':'not_to_exceed';
