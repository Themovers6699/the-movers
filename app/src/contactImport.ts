/** Contact import (owner, 2026-12-11): read an Excel (.xlsx) or CSV file in the browser, guess which column is which,
 *  and turn the rows into contacts for public.import_contacts (which decides new vs. already a customer). */

export type Field='first_name'|'last_name'|'full_name'|'phone'|'phone2'|'email'|'notes'|'ignore';
export const FIELDS:[Field,string][]=[['first_name','First name'],['last_name','Last name'],['full_name','Full name'],['phone','Phone'],
 ['phone2','Second phone'],['email','Email'],['notes','Add to office notes'],['ignore','Don\'t import']];
export type Sheet={headers:string[];rows:string[][]};
export type Contact={first_name?:string;last_name?:string;phone?:string;phone2?:string;email?:string;notes?:string;tags?:string[];
 referral_source?:string;square_customer_id?:string;email_opt_out?:boolean;square_history?:Record<string,unknown>};

// ---------- CSV ----------
export function parseCsv(text:string):string[][]{
 const s=text.replace(/^﻿/,'');const rows:string[][]=[];let row:string[]=[],cell='',quoted=false;
 for(let i=0;i<s.length;i++){const ch=s[i];
  if(quoted){if(ch==='"'){if(s[i+1]==='"'){cell+='"';i++}else quoted=false}else cell+=ch;continue}
  if(ch==='"')quoted=true;else if(ch===',' ){row.push(cell);cell=''}
  else if(ch==='\n'||ch==='\r'){if(ch==='\r'&&s[i+1]==='\n')i++;row.push(cell);rows.push(row);row=[];cell=''}
  else cell+=ch}
 if(cell!==''||row.length){row.push(cell);rows.push(row)}
 return rows;
}

// ---------- XLSX (a zip of XML files) ----------
async function inflate(data:Uint8Array):Promise<Uint8Array>{
 const stream=new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
 return new Uint8Array(await new Response(stream).arrayBuffer());
}
/** The files inside a zip, by name (only the ones `want` accepts are unpacked). */
export async function unzip(buf:ArrayBuffer,want:(name:string)=>boolean):Promise<Record<string,string>>{
 const b=new Uint8Array(buf),v=new DataView(buf);let end=-1;
 for(let i=b.length-22;i>=Math.max(0,b.length-65557);i--)if(v.getUint32(i,true)===0x06054b50){end=i;break}
 if(end<0)throw new Error('This is not an Excel (.xlsx) file.');
 const count=v.getUint16(end+10,true);let p=v.getUint32(end+16,true);const out:Record<string,string>={};const dec=new TextDecoder();
 for(let n=0;n<count;n++){
  if(v.getUint32(p,true)!==0x02014b50)throw new Error('This Excel file could not be read.');
  const method=v.getUint16(p+10,true),size=v.getUint32(p+20,true),nameLen=v.getUint16(p+28,true),extra=v.getUint16(p+30,true),comment=v.getUint16(p+32,true),local=v.getUint32(p+42,true);
  const name=dec.decode(b.subarray(p+46,p+46+nameLen));p+=46+nameLen+extra+comment;
  if(!want(name))continue;
  const start=local+30+v.getUint16(local+26,true)+v.getUint16(local+28,true);const raw=b.subarray(start,start+size);
  if(method===0)out[name]=dec.decode(raw);else if(method===8)out[name]=dec.decode(await inflate(raw));else throw new Error('This Excel file uses an unsupported format.');
 }
 return out;
}
const unxml=(s:string)=>s.replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&#(\d+);/g,(_,d)=>String.fromCharCode(Number(d))).replace(/&#x([0-9a-f]+);/gi,(_,h)=>String.fromCharCode(parseInt(h,16))).replace(/&amp;/g,'&');
const textOf=(xml:string)=>unxml([...xml.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(m=>m[1]).join(''));
const colIndex=(ref:string)=>{let n=0;for(const ch of ref)n=n*26+ch.charCodeAt(0)-64;return n-1};
/** The first worksheet as rows of text. */
export async function readXlsx(buf:ArrayBuffer):Promise<string[][]>{
 const f=await unzip(buf,n=>n==='xl/sharedStrings.xml'||n==='xl/workbook.xml'||n==='xl/_rels/workbook.xml.rels'||/^xl\/worksheets\/sheet\d+\.xml$/.test(n));
 const shared=f['xl/sharedStrings.xml']?[...f['xl/sharedStrings.xml'].matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m=>textOf(m[1])):[];
 // First sheet in the workbook's order (falls back to the lowest-numbered sheet file).
 let sheet='';const first=/<sheet\b[^>]*r:id="([^"]+)"/.exec(f['xl/workbook.xml']??'')?.[1];
 if(first){const target=new RegExp(`<Relationship\\b[^>]*Id="${first}"[^>]*Target="([^"]+)"`).exec(f['xl/_rels/workbook.xml.rels']??'')?.[1]
  ??new RegExp(`<Relationship\\b[^>]*Target="([^"]+)"[^>]*Id="${first}"`).exec(f['xl/_rels/workbook.xml.rels']??'')?.[1];
  if(target)sheet='xl/'+target.replace(/^\/?xl\//,'').replace(/^\//,'')}
 if(!f[sheet])sheet=Object.keys(f).filter(k=>/^xl\/worksheets\/sheet\d+\.xml$/.test(k)).sort((a,b)=>Number(a.match(/\d+/)![0])-Number(b.match(/\d+/)![0]))[0]??'';
 if(!f[sheet])throw new Error('No worksheet found in this Excel file.');
 const rows:string[][]=[];
 for(const rm of f[sheet].matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)){const row:string[]=[];
  for(const cm of rm[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)){const attrs=cm[1],body=cm[2]??'';const ref=/r="([A-Z]+)\d+"/.exec(attrs)?.[1];
   const at=ref?colIndex(ref):row.length;const type=/t="([^"]+)"/.exec(attrs)?.[1];const val=/<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
   row[at]=type==='s'?shared[Number(val)]??'':type==='inlineStr'?textOf(body):val!==undefined?unxml(val):''}
  rows.push(Array.from(row,x=>x??''))}
 return rows;
}

/** Any supported file → header row + data rows (blank rows dropped). */
export async function readSheet(name:string,buf:ArrayBuffer):Promise<Sheet>{
 const lower=name.toLowerCase();let grid:string[][];
 if(lower.endsWith('.csv')||lower.endsWith('.txt'))grid=parseCsv(new TextDecoder().decode(buf));
 else if(lower.endsWith('.xlsx'))grid=await readXlsx(buf);
 else if(lower.endsWith('.xls'))throw new Error('Old Excel (.xls) files can\'t be read. Open it in Excel and choose File → Save As → Excel Workbook (.xlsx), or CSV.');
 else throw new Error('Choose an Excel (.xlsx) or CSV file.');
 const filled=grid.map(r=>r.map(c=>String(c??'').trim())).filter(r=>r.some(c=>c!==''));
 if(filled.length<2)throw new Error('This file has no rows under the column headings.');
 const width=Math.max(...filled.map(r=>r.length));const [head,...rows]=filled;
 const headers=Array.from({length:width},(_,i)=>head[i]||`Column ${i+1}`);
 return {headers,rows:rows.map(r=>Array.from({length:width},(_,i)=>r[i]??''))};
}

// ---------- Which column is which ----------
const SQUARE_HEADERS=['Square Customer ID','First Name','Last Name','Phone Number','Email Address'];
export const isSquareExport=(headers:string[])=>SQUARE_HEADERS.every(h=>headers.includes(h));
export function guessField(header:string):Field{
 const h=header.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
 if(/^(first|first name|firstname|given name|fname)$/.test(h))return 'first_name';
 if(/^(last|last name|lastname|surname|family name|lname)$/.test(h))return 'last_name';
 if(/^(name|full name|customer|customer name|client|client name|contact|contact name)$/.test(h))return 'full_name';
 if(/(second|2nd|alt|alternate|other|work|home) ?(phone|number|tel|mobile|cell)|phone ?2/.test(h))return 'phone2';
 if(/phone|mobile|cell|tel/.test(h))return 'phone';
 if(/e ?mail/.test(h))return 'email';
 if(/note|memo|comment|address|street|city|state|zip|postal|company|message|details/.test(h))return 'notes';
 return 'ignore';
}
export function guessMapping(headers:string[]):Field[]{
 const used=new Set<Field>();
 return headers.map(h=>{let f=guessField(h);if(f==='phone'&&used.has('phone'))f='phone2';
  if(f!=='notes'&&f!=='ignore'){if(used.has(f))f='ignore';else used.add(f)}return f});
}

// ---------- Rows → contacts ----------
const phonesIn=(s:string)=>[...s.matchAll(/\+?1?[\s.(-]*\d{3}[\s.)-]*\d{3}[\s.-]*\d{4}/g)].map(m=>m[0].trim());
const cents=(s:string)=>{const n=Number(String(s??'').replace(/[$,\s]/g,''));return Number.isFinite(n)?Math.round(n*100):0};
export function splitFullName(s:string):[string,string]{
 const n=s.trim().replace(/\s+/g,' ');if(!n)return ['',''];const i=n.lastIndexOf(' ');return i<0?[n,'']:[n.slice(0,i),n.slice(i+1)];
}
export function buildContacts(sheet:Sheet,mapping:Field[],opts:{tags?:string[];referral_source?:string}={}):Contact[]{
 const square=isSquareExport(sheet.headers);const at=(r:string[],h:string)=>{const i=sheet.headers.indexOf(h);return i<0?'':r[i]??''};
 return sheet.rows.map(r=>{
  const c:Contact={};const notes:string[]=[];const phones:string[]=[];
  mapping.forEach((f,i)=>{const v=(r[i]??'').trim();if(!v)return;
   if(f==='first_name')c.first_name=v;else if(f==='last_name')c.last_name=v;
   else if(f==='full_name'){const [a,b]=splitFullName(v);c.first_name??=a;if(b)c.last_name??=b}
   else if(f==='phone'){const found=phonesIn(v);phones.unshift(...(found.length?found:[v]))}
   else if(f==='phone2'){const found=phonesIn(v);phones.push(...(found.length?found:[v]))}
   else if(f==='email')c.email??=v;
   else if(f==='notes')notes.push(`${sheet.headers[i]}: ${v}`)});
  if(phones[0])c.phone=phones[0];if(phones[1])c.phone2=phones[1];
  if(notes.length)c.notes=notes.join('\n');
  if(opts.tags?.length)c.tags=opts.tags;if(opts.referral_source)c.referral_source=opts.referral_source;
  if(square){
   const id=at(r,'Square Customer ID');if(id)c.square_customer_id=id;
   if(['unsubscribed','bounced'].includes(at(r,'Email Subscription Status').toLowerCase()))c.email_opt_out=true;
   c.square_history={first_visit:at(r,'First Visit')||null,last_visit:at(r,'Last Visit')||null,transaction_count:Number(at(r,'Transaction Count')||0)||0,
    lifetime_spend_cents:cents(at(r,'Lifetime Spend')),total_spend_cents:cents(at(r,'Total Spend')||at(r,'Lifetime Spend')),creation_source:at(r,'Creation Source')||null};
  }
  return c});
}
