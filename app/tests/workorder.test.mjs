import {test} from 'node:test';import assert from 'node:assert/strict';import {contractPages,DELIVERY,withProposalType,defaultProposalType,cardFee,hhmm,quoteLine} from '../src/workorder.ts';
const hourly={pricing_model:'hourly',crew_size:2,hourly_rate_cents:11000,flat_rate_cents:null,service_charge_cents:12000,minimum_minutes:120,billing_increment_minutes:15};
const flat={...hourly,pricing_model:'flat',flat_rate_cents:65000,hourly_rate_cents:null};
test('Contract pages in signing order with the right mark: signatures where the paper form has them, initials on the liability pages',()=>{
 assert.deepEqual(contractPages(hourly).map(p=>[p.key,p.mark,p.signer]),[['proposal','signature','customer'],['liability','initials','customer'],['limitation','initials','customer'],['order','signature','customer'],['movers','signature','movers']]);
 assert.equal(DELIVERY.mark,'signature');assert.match(DELIVERY.text,/^DELIVERY RECEIPT: I certify that the above services were rendered/)});
test('Wording comes from the paper form (with the two typos fixed)',()=>{const [p,l,lim,o]=contractPages(hourly);
 assert.match(p.text,/maximum amount that customer is required to pay is \$10,000\.00/);assert.match(p.text,/I do not require the estimated number of hours/);
 assert.match(l.text,/\$\.60 cents per pound per article unless the carrier and shipper agree/);
 assert.equal(lim.title,'Terms & Conditions');assert.match(lim.text,/^TERMS & CONDITIONS: I have electronically received the "HOUSEHOLD GOOD CARRIER LIMITATION OF LIABILITY" \(Terms & Conditions\) as a PDF file/);
 assert.ok(!/Walls, floors|Section 5/.test(lim.text),'the full Limitation text is emailed as a PDF, not shown on the phone');
 assert.match(o.text,/Household Good Carrier Limitation of Liability \(Terms & Conditions\) I received by email/);assert.match(o.text,/terms and conditions and definitions/);assert.match(o.text,/\$35\.00 charge for returned checks/)});
test('The proposal page shows the quote; flat-rate jobs get flat-rate wording and default to Binding',()=>{
 assert.match(contractPages(hourly)[0].text,/^Your quote: 2 movers at \$110\.00 per hour plus a \$120\.00 service charge\. 2-hour minimum/);
 assert.match(quoteLine(flat),/flat rate \$650\.00/);assert.match(contractPages(flat)[0].text,/accept this proposal with a flat rate quote\./);
 assert.equal(defaultProposalType(flat),'binding');assert.equal(defaultProposalType(hourly),'not_to_exceed');
 assert.match(withProposalType('X','not_to_exceed'),/TYPE OF PROPOSAL PROVIDED: Not-to-exceed$/)});
test('3% card fee and time display',()=>{assert.equal(cardFee(42000),1260);assert.equal(cardFee(3333),100);assert.equal(hhmm(185),'3h 05m');assert.equal(hhmm(0),'0h 00m')});
