import {test} from 'node:test';import assert from 'node:assert/strict';
import {youtubeId,youtubeEmbed,fileProblem,safeFileName,buildSignedPdf,audienceLabel} from '../src/training.ts';
import {PDFDocument} from 'pdf-lib';

test('YouTube links: watch, share, shorts and mobile links work; anything else is refused',()=>{
 for(const u of ['https://www.youtube.com/watch?v=dQw4w9WgXcQ','https://youtu.be/dQw4w9WgXcQ?si=abc','https://m.youtube.com/watch?v=dQw4w9WgXcQ&t=10','https://www.youtube.com/shorts/dQw4w9WgXcQ',' https://youtube.com/embed/dQw4w9WgXcQ '])
  assert.equal(youtubeId(u),'dQw4w9WgXcQ',u);
 for(const u of ['http://youtu.be/dQw4w9WgXcQ','https://evil.test/watch?v=dQw4w9WgXcQ','https://www.youtube.com/channel/abc','not a link','https://youtu.be/<script>'])assert.equal(youtubeId(u),null,u);
 assert.equal(youtubeEmbed('abc123XYZ'),'https://www.youtube-nocookie.com/embed/abc123XYZ?rel=0&modestbranding=1')});
test('Upload checks: right type and at most 50 MB, with a plain-language message',()=>{
 assert.equal(fileProblem({name:'a.pdf',type:'application/pdf',size:1000},'document'),'');
 assert.equal(fileProblem({name:'a.pdf',type:'',size:1000},'document'),'','some computers send no type for PDFs');
 assert.match(fileProblem({name:'a.docx',type:'application/msword',size:1000},'document'),/PDF/);
 assert.equal(fileProblem({name:'v.mp4',type:'video/mp4',size:49*1048576},'video'),'');
 assert.match(fileProblem({name:'v.mov',type:'video/quicktime',size:120*1048576},'video'),/120 MB.*YouTube as "Unlisted"/);
 assert.match(fileProblem({name:'v.avi',type:'video/x-msvideo',size:10},'video'),/MP4/)});
test('Safe file names and audience labels',()=>{
 assert.equal(safeFileName('Employee Handbook (2026) – final.pdf'),'Employee-Handbook-2026-final.pdf');assert.equal(safeFileName('???'),'file');
 assert.equal(audienceLabel('crew_leaders'),'Crew leaders only')});
test('Signed copy = original pages + a signature page; works even when the original cannot be opened',async()=>{
 const src=await PDFDocument.create();src.addPage();src.addPage();const original=(await src.save()).buffer;
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==','base64');
 const sig='data:image/png;base64,'+png.toString('base64'),opts={title:'Employee handbook',signerName:'Lee Leader',signaturePng:sig,signedAt:new Date('2026-12-01T15:00:00Z'),company:'The Movers · 7700 Windrose Ave #G300, Plano, TX 75024 · 469-200-6699'};
 assert.equal((await PDFDocument.load(await buildSignedPdf(original,opts))).getPageCount(),3);
 assert.equal((await PDFDocument.load(await buildSignedPdf(new Uint8Array([1,2,3]).buffer,opts))).getPageCount(),1,'unreadable original: signature page only');
 assert.equal((await PDFDocument.load(await buildSignedPdf(null,opts))).getPageCount(),1)});
