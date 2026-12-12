import test from 'node:test';import assert from 'node:assert/strict';
import {parseCsv,readXlsx,readSheet,guessMapping,isSquareExport,buildContacts,splitFullName} from '../src/contactImport.ts';

// A tiny .xlsx built here: a zip with a workbook, shared strings and one sheet (one file stored, one compressed).
async function deflate(bytes){return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer())}
async function zip(files){
 const enc=new TextEncoder(),parts=[],central=[];let offset=0;
 for(const [name,text,compress] of files){
  const raw=enc.encode(text),data=compress?await deflate(raw):raw,n=enc.encode(name);
  const local=new Uint8Array(30+n.length),lv=new DataView(local.buffer);
  lv.setUint32(0,0x04034b50,true);lv.setUint16(8,compress?8:0,true);lv.setUint32(18,data.length,true);lv.setUint32(22,raw.length,true);lv.setUint16(26,n.length,true);local.set(n,30);
  const cd=new Uint8Array(46+n.length),cv=new DataView(cd.buffer);
  cv.setUint32(0,0x02014b50,true);cv.setUint16(10,compress?8:0,true);cv.setUint32(20,data.length,true);cv.setUint32(24,raw.length,true);cv.setUint16(28,n.length,true);cv.setUint32(42,offset,true);cd.set(n,46);
  parts.push(local,data);central.push(cd);offset+=local.length+data.length}
 const cdSize=central.reduce((a,c)=>a+c.length,0),end=new Uint8Array(22),ev=new DataView(end.buffer);
 ev.setUint32(0,0x06054b50,true);ev.setUint16(8,files.length,true);ev.setUint16(10,files.length,true);ev.setUint32(12,cdSize,true);ev.setUint32(16,offset,true);
 return await new Blob([...parts,...central,end]).arrayBuffer();
}
const workbook=`<workbook><sheets><sheet name="Leads" sheetId="1" r:id="rId1"/></sheets></workbook>`;
const rels=`<Relationships><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/></Relationships>`;
const shared=`<sst><si><t>Name</t></si><si><t>Cell</t></si><si><t>E-mail</t></si><si><t>Notes</t></si><si><t>Iris Faulk</t></si><si><t>iris@example.test</t></si><si><r><t>Two </t></r><r><t>bedrooms &amp; piano</t></r></si></sst>`;
const sheet=`<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c></row>
<row r="2"><c r="A2" t="s"><v>4</v></c><c r="B2"><v>4695550101</v></c><c r="C2" t="s"><v>5</v></c><c r="D2" t="s"><v>6</v></c></row>
<row r="3"><c r="A3" t="inlineStr"><is><t>Cher</t></is></c><c r="C3"/><c r="D3" t="str"><v>VIP</v></c></row><row r="4"/></sheetData></worksheet>`;

test('Contact import: reads an Excel file (compressed and stored parts, shared and inline text, gaps)',async()=>{
 const buf=await zip([['xl/workbook.xml',workbook,false],['xl/_rels/workbook.xml.rels',rels,true],['xl/sharedStrings.xml',shared,true],['xl/worksheets/sheet1.xml',sheet,true]]);
 const rows=await readXlsx(buf);
 assert.deepEqual(rows.slice(0,3),[['Name','Cell','E-mail','Notes'],['Iris Faulk','4695550101','iris@example.test','Two bedrooms & piano'],['Cher','','','VIP']]);
 const s=await readSheet('leads.xlsx',buf);assert.equal(s.rows.length,2,'blank row dropped');
 const map=guessMapping(s.headers);assert.deepEqual(map,['full_name','phone','email','notes']);
 assert.deepEqual(buildContacts(s,map,{tags:['vip']}),[
  {first_name:'Iris',last_name:'Faulk',phone:'4695550101',email:'iris@example.test',notes:'Notes: Two bedrooms & piano',tags:['vip']},
  {first_name:'Cher',notes:'Notes: VIP',tags:['vip']}]);
});
test('Contact import: CSV with quotes, commas, new lines in a cell and a byte-order mark',()=>{
 assert.deepEqual(parseCsv('﻿a,b\r\n"x, y","say ""hi""\nthere"\n'),[['a','b'],['x, y','say "hi"\nthere']]);
});
test('Contact import: Square exports are recognized; Square link, opt-out and visit history come along',async()=>{
 const csv='Reference ID,First Name,Last Name,Email Address,Phone Number,Nickname,Company Name,Street Address 1,City,Memo,Square Customer ID,First Visit,Last Visit,Transaction Count,Lifetime Spend,Email Subscription Status\n'
  +',Ana,Ruiz,ana@example.test,(469) 555-0102,,Acme,1 Main St,Plano,gate code 12,SQ1,2024-01-02,2025-03-04,3,"$1,234.50",unsubscribed\n';
 const s=await readSheet('export.csv',new TextEncoder().encode(csv).buffer);assert.ok(isSquareExport(s.headers));
 const map=guessMapping(s.headers);
 assert.deepEqual(map,['ignore','first_name','last_name','email','phone','ignore','notes','notes','notes','notes','ignore','ignore','ignore','ignore','ignore','ignore']);
 const [c]=buildContacts(s,map);
 assert.equal(c.square_customer_id,'SQ1');assert.equal(c.email_opt_out,true);assert.equal(c.phone,'(469) 555-0102');
 assert.equal(c.notes,'Company Name: Acme\nStreet Address 1: 1 Main St\nCity: Plano\nMemo: gate code 12');
 assert.deepEqual(c.square_history,{first_visit:'2024-01-02',last_visit:'2025-03-04',transaction_count:3,lifetime_spend_cents:123450,total_spend_cents:123450,creation_source:null});
});
test('Contact import: two numbers in one cell become phone and second phone; names split on the last space',()=>{
 const [c]=buildContacts({headers:['Customer','Phone'],rows:[['Mary Ann  Lee','469-555-0103 / 214.555.0104']]},['full_name','phone']);
 assert.deepEqual([c.first_name,c.last_name,c.phone,c.phone2],['Mary Ann','Lee','469-555-0103','214.555.0104']);
 assert.deepEqual(splitFullName('Cher'),['Cher','']);
});
test('Contact import: old .xls and other files get a clear message',async()=>{
 await assert.rejects(readSheet('old.xls',new ArrayBuffer(4)),/Save As/);await assert.rejects(readSheet('photo.png',new ArrayBuffer(4)),/Excel \(\.xlsx\) or CSV/);
 await assert.rejects(readSheet('bad.xlsx',new ArrayBuffer(40)),/not an Excel/);
});
