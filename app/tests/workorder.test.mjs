import {test} from 'node:test';import assert from 'node:assert/strict';import {contractPages,DELIVERY,withProposalType,proposalOf,proposalLabel,maximumSentence,cardFee,hhmm,quoteLine,splitQuote} from '../src/workorder.ts';
const hourly={pricing_model:'hourly',crew_size:2,hourly_rate_cents:11000,flat_rate_cents:null,service_charge_cents:12000,minimum_minutes:120,billing_increment_minutes:15};
const flat={...hourly,pricing_model:'flat',flat_rate_cents:65000,hourly_rate_cents:null};
test('Contract pages in signing order with the right mark: signatures where the paper form has them, initials on the liability pages',()=>{
 assert.deepEqual(contractPages(hourly).map(p=>[p.key,p.mark,p.signer]),[['proposal','signature','customer'],['liability','initials','customer'],['order','signature','customer'],['movers','signature','movers']]);
 assert.equal(DELIVERY.mark,'signature');assert.match(DELIVERY.text,/^DELIVERY RECEIPT: I certify that the above services were rendered/)});
test('Wording comes from the paper form (with the two typos fixed)',()=>{const [p,l,o]=contractPages(hourly);
 assert.match(p.text,/TYPE OF PROPOSAL: NOT-TO-EXCEED\. The maximum amount that customer is required to pay is \$10,000\.00, not counting the 3% card fee/);assert.match(p.text,/I do not require the estimated number of hours/);
 assert.equal(l.title,'Carrier’s Liability & Terms');assert.match(l.text,/^CARRIER’S LIABILITY: .*\$\.60 cents per pound per article unless the carrier and shipper agree/);
 assert.match(l.text,/\n\nTERMS & CONDITIONS: I have electronically received the "HOUSEHOLD GOOD CARRIER LIMITATION OF LIABILITY" \(Terms & Conditions\) as a PDF file/,'one page, one set of initials for both');
 assert.ok(!/Walls, floors|Section 5/.test(l.text),'the full Limitation text is emailed as a PDF, not shown on the phone');
 assert.match(o.text,/Household Good Carrier Limitation of Liability \(Terms & Conditions\) I received by email/);assert.match(o.text,/terms and conditions and definitions/);assert.match(o.text,/\$35\.00 charge for returned checks/)});
test('Order for Service: hourly moves pay for actual time; flat-rate moves get the flat-rate and added-items clause',()=>{
 const h=contractPages(hourly)[2].text,f=contractPages(flat)[2].text;
 assert.match(h,/pay all charges based upon the actual time the job takes/);assert.ok(!/FLAT RATE/.test(h));
 assert.match(f,/I agree to pay the FLAT RATE of \$650\.00 quoted in my Written Proposal\. The flat rate covers ONLY the items and services listed/);
 assert.match(f,/If I add items or services, or my inventory is larger than I described, I agree to pay additional charges for them, or The Movers may change this move to The Movers' hourly rate for my crew size/);
 assert.match(f,/before the additional items are loaded/);assert.ok(!/actual time the job takes/.test(f));
 for(const t of [h,f]){assert.match(t,/^ORDER FOR SERVICE: By my signature below/);assert.match(t,/\$35\.00 charge for returned checks\.$/)}});
test('The proposal page shows the quote; flat-rate jobs get flat-rate wording and default to Binding',()=>{
 assert.equal(quoteLine(hourly),'Quote: 2-men @ $110/hour\nService Charge: $120\n2-hour minimum required');
 assert.equal(quoteLine({...hourly,hourly_rate_cents:12550,service_charge_cents:0,minimum_minutes:180}),'Quote: 2-men @ $125.50/hour\n3-hour minimum required','no service charge line when there is none');
 assert.equal(quoteLine(flat),'Quote: 2-men @ $650 flat rate\nService charge included');
 const [q,rest]=splitQuote(contractPages(hourly)[0].text);assert.equal(q,quoteLine(hourly),'the quote block is shown in bold');assert.match(rest,/^THIS PROPOSAL IS FOR THE LISTED ITEMS/);
 assert.equal(splitQuote('Your quote: 2 movers at $110.00 per hour.\n\nTHIS PROPOSAL')[0],'Your quote: 2 movers at $110.00 per hour.','older saved pages are bolded too');
 assert.deepEqual(splitQuote('CARRIER’S LIABILITY: x'),['','CARRIER’S LIABILITY: x']);assert.match(contractPages(flat)[0].text,/accept this proposal with a flat rate quote\./);
 assert.equal(proposalOf(flat).type,'binding');assert.equal(proposalOf(hourly).type,'not_to_exceed');
 assert.match(withProposalType('X','not_to_exceed'),/TYPE OF PROPOSAL PROVIDED: Not-to-exceed$/)});
test('Company is "The Movers" (no LLC) at the Windrose address; the crew signature page is one short line',async()=>{
 const {COMPANY}=await import('../src/workorder.ts');assert.equal(COMPANY.name,'The Movers');assert.equal(`${COMPANY.street}, ${COMPANY.city}`,'7700 Windrose Ave #G300, Plano, TX 75024');
 const m=contractPages(hourly).find(p=>p.key==='movers');assert.equal(m.text,'Crew leader signature for The Movers.');
 assert.ok(!contractPages(flat).some(p=>/LLC/.test(p.text)))});
test('Proposal type and maximum are automatic: flat = Binding at flat rate + add-ons, hourly = Not-to-exceed at the company maximum',()=>{
 const f=contractPages(flat,{type:'binding',max_cents:90000})[0].text;
 assert.match(f,/TYPE OF PROPOSAL: BINDING\. The maximum amount that customer is required to pay is \$900\.00 \(the flat rate plus any additional items listed\), not counting the 3% card fee when paying by card\./);
 assert.ok(!/10,000/.test(f),'flat-rate jobs no longer say $10,000');
 const h=contractPages(hourly,{type:'not_to_exceed',max_cents:750000})[0].text;
 assert.match(h,/TYPE OF PROPOSAL: NOT-TO-EXCEED\. The maximum amount that customer is required to pay is \$7,500\.00, not counting/);
 assert.match(maximumSentence(flat),/BINDING/,'older data without a proposal falls back to the pricing');
 assert.deepEqual(proposalOf(hourly),{type:'not_to_exceed',max_cents:1000000});
 assert.equal(proposalLabel('binding'),'Binding');assert.equal(proposalLabel('not_to_exceed'),'Not-to-exceed');assert.equal(proposalLabel(null),'—')});
test('3% card fee and time display',()=>{assert.equal(cardFee(42000),1260);assert.equal(cardFee(3333),100);assert.equal(hhmm(185),'3h 05m');assert.equal(hhmm(0),'0h 00m')});
