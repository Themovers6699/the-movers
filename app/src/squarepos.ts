// Opening the Square Point of Sale app with the amount filled in, and reading its answer (owner request 2026-12-06).
// Square's "Point of Sale API" for websites: iPhone uses a square-commerce-v1:// link, Android an intent: link.
// The `state` (charge id + one-time code) comes back unchanged with Square's answer. Both phones return by themselves
// after the payment (iPhone: auto_return; Android: AUTO_RETURN_TIMEOUT_MS, 4 seconds; otherwise only after New Sale).

export type Start={state:string;total_cents:number;app_id:string;callback_url:string;note:string};
export type Platform='ios'|'android'|'other';

export function platform(ua:string):Platform{
 if(/android/i.test(ua))return 'android';
 if(/iphone|ipad|ipod/i.test(ua)||/Macintosh/.test(ua)&&/Mobile/.test(ua))return 'ios';
 return 'other';
}

/** The link that opens the Square app (null on a computer: Square's app runs on phones and tablets). */
export function squareAppLink(p:Platform,s:Start):string|null{
 if(p==='ios'){
  const data={amount_money:{amount:s.total_cents,currency_code:'USD'},callback_url:s.callback_url,client_id:s.app_id,version:'1.3',notes:s.note,state:s.state,
   options:{supported_tender_types:['CREDIT_CARD','CARD_ON_FILE','SQUARE_GIFT_CARD'],auto_return:true}};
  return 'square-commerce-v1://payment/create?data='+encodeURIComponent(JSON.stringify(data));
 }
 if(p==='android'){
  const extra=(t:string,k:string,v:string|number)=>`${t}.${k}=${typeof v==='number'?v:encodeURIComponent(v)}`;
  return 'intent:#Intent;'+['action=com.squareup.pos.action.CHARGE','package=com.squareup',
   extra('S','com.squareup.pos.WEB_CALLBACK_URI',s.callback_url),extra('S','com.squareup.pos.CLIENT_ID',s.app_id),extra('S','com.squareup.pos.API_VERSION','v2.0'),
   extra('i','com.squareup.pos.TOTAL_AMOUNT',s.total_cents),extra('S','com.squareup.pos.CURRENCY_CODE','USD'),
   extra('S','com.squareup.pos.TENDER_TYPES','com.squareup.pos.TENDER_CARD,com.squareup.pos.TENDER_CARD_ON_FILE'),
   extra('S','com.squareup.pos.NOTE',s.note),extra('l','com.squareup.pos.AUTO_RETURN_TIMEOUT_MS',4000),extra('S','com.squareup.pos.REQUEST_METADATA',s.state),
   extra('S','browser_fallback_url','https://play.google.com/store/apps/details?id=com.squareup')].join(';')+';end';
 }
 return null;
}

export type Back={charge_id:string;token:string;order_id:string;error:string};
const ERRORS:Record<string,string>={payment_canceled:'The payment was canceled in the Square app.','com.squareup.pos.ERROR_TRANSACTION_CANCELED':'The payment was canceled in the Square app.',
 not_logged_in:'Sign in to the Square app first, then try again.','com.squareup.pos.ERROR_NO_EMPLOYEE_LOGGED_IN':'Sign in to the Square app first, then try again.',
 'com.squareup.pos.ERROR_USER_NOT_LOGGED_IN':'Sign in to the Square app first, then try again.',amount_too_small:'The amount is too small for a card payment.'};

/** Square's answer on /square-return/ (forwarded to /?pos=1&...): iPhone sends ?data={json}, Android sends com.squareup.pos.* fields. */
export function readSquareReturn(search:string):Back{
 const q=new URLSearchParams(search);let state='',order='',err='';
 const raw=q.get('data');
 if(raw){try{const d=JSON.parse(raw);state=String(d.state??'');order=String(d.transaction_id??'');if(d.status&&d.status!=='ok')err=String(d.error_code??'error')}catch{err='unreadable'}}
 else{state=q.get('com.squareup.pos.REQUEST_METADATA')??'';order=q.get('com.squareup.pos.SERVER_TRANSACTION_ID')??'';err=q.get('com.squareup.pos.ERROR_CODE')??''}
 const m=/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([a-f0-9]{64})$/i.exec(state);
 return {charge_id:m?.[1]??'',token:m?.[2]??'',order_id:/^[A-Za-z0-9_-]{8,64}$/.test(order)?order:'',error:err?(ERRORS[err]??`The Square app reported: ${err}.`):''};
}
