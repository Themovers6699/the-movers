import {test} from 'node:test';import assert from 'node:assert/strict';import {platform,squareAppLink,readSquareReturn} from '../src/squarepos.ts';
const start={state:'00000000-0000-4000-8000-0000000000cc.'+'a'.repeat(64),total_cents:10300,app_id:'sq0idp-abc',callback_url:'https://app.themoverz.com/square-return/',note:'MV-00000000-0000-4000-8000-0000000000cc Job ABCD1234'};
test('Phones: iPhone, Android, or a computer (no Square app)',()=>{
 assert.equal(platform('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148'),'ios');
 assert.equal(platform('Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari'),'android');
 assert.equal(platform('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130'),'other');assert.equal(squareAppLink('other',start),null)});
test('iPhone link opens the Square app with the exact amount, our callback and the charge code',()=>{
 const l=squareAppLink('ios',start);assert.ok(l.startsWith('square-commerce-v1://payment/create?data='));
 const d=JSON.parse(decodeURIComponent(l.split('data=')[1]));
 assert.deepEqual(d.amount_money,{amount:10300,currency_code:'USD'});assert.equal(d.client_id,'sq0idp-abc');assert.equal(d.callback_url,start.callback_url);
 assert.equal(d.state,start.state);assert.equal(d.version,'1.3');assert.equal(d.notes,start.note);assert.deepEqual(d.options.supported_tender_types,['CREDIT_CARD','CARD_ON_FILE','SQUARE_GIFT_CARD'])});
test('Android link: Square intent with amount in cents, callback, code, and a Play Store fallback',()=>{
 const l=squareAppLink('android',start);assert.ok(l.startsWith('intent:#Intent;action=com.squareup.pos.action.CHARGE;package=com.squareup;'));assert.ok(l.endsWith(';end'));assert.ok(l.includes(';l.com.squareup.pos.AUTO_RETURN_TIMEOUT_MS=4000;'),'Android comes back by itself');
 for(const p of ['i.com.squareup.pos.TOTAL_AMOUNT=10300','S.com.squareup.pos.CLIENT_ID=sq0idp-abc','S.com.squareup.pos.CURRENCY_CODE=USD','S.com.squareup.pos.API_VERSION=v2.0',
  'S.com.squareup.pos.WEB_CALLBACK_URI='+encodeURIComponent(start.callback_url),'S.com.squareup.pos.REQUEST_METADATA='+encodeURIComponent(start.state)])assert.ok(l.includes(p),p)});
test('Square\'s answer is read on both phones; cancel and sign-in problems are explained; junk is ignored',()=>{
 const ios=readSquareReturn('?pos=1&data='+encodeURIComponent(JSON.stringify({status:'ok',transaction_id:'ORD9ABCDEF',state:start.state})));
 assert.deepEqual(ios,{charge_id:'00000000-0000-4000-8000-0000000000cc',token:'a'.repeat(64),order_id:'ORD9ABCDEF',error:''});
 const and=readSquareReturn('?pos=1&com.squareup.pos.SERVER_TRANSACTION_ID=ORD9ABCDEF&com.squareup.pos.REQUEST_METADATA='+encodeURIComponent(start.state));assert.equal(and.order_id,'ORD9ABCDEF');assert.equal(and.charge_id,ios.charge_id);
 assert.match(readSquareReturn('?data='+encodeURIComponent(JSON.stringify({status:'error',error_code:'payment_canceled',state:start.state}))).error,/canceled/);
 assert.match(readSquareReturn('?com.squareup.pos.ERROR_CODE=com.squareup.pos.ERROR_NO_EMPLOYEE_LOGGED_IN&com.squareup.pos.REQUEST_METADATA=x').error,/Sign in to the Square app/);
 const junk=readSquareReturn('?data='+encodeURIComponent(JSON.stringify({status:'ok',transaction_id:'<script>',state:'nope'})));assert.deepEqual([junk.charge_id,junk.order_id],['',''])});
