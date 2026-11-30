// Shared training-portal helpers (owner request 2026-11-29): YouTube links, file checks, and the signed PDF copy.
// No app imports here, so the helpers can be tested directly.

export type Audience='all_crew'|'crew_leaders'|'movers'|'selected';
export const AUDIENCES:[Audience,string][]=[['all_crew','All crew'],['crew_leaders','Crew leaders only'],['movers','Movers only'],['selected','Selected people']];
export const audienceLabel=(a:string)=>AUDIENCES.find(x=>x[0]===a)?.[1]??a;
export const BUCKET='training-files';
/** Matches the storage bucket limit (Supabase Free plan maximum). */
export const MAX_UPLOAD_BYTES=50*1024*1024;
export const VIDEO_TYPES=['video/mp4','video/webm','video/quicktime'];

/** YouTube video id from a watch, share (youtu.be), shorts or embed link; null when it isn't a YouTube video link. */
export function youtubeId(url:string):string|null{
 let u:URL;try{u=new URL(url.trim())}catch{return null}
 if(u.protocol!=='https:')return null;
 const host=u.hostname.replace(/^(www\.|m\.)/,'');let id:string|null=null;
 if(host==='youtu.be')id=u.pathname.slice(1).split('/')[0];
 else if(host==='youtube.com'){id=u.searchParams.get('v');if(!id){const m=u.pathname.match(/^\/(shorts|embed|live)\/([^/]+)/);id=m?m[2]:null}}
 return id&&/^[A-Za-z0-9_-]{6,20}$/.test(id)?id:null;
}
/** Privacy-friendly player address (no tracking cookies until the video plays). */
export const youtubeEmbed=(id:string)=>`https://www.youtube-nocookie.com/embed/${id}?rel=0&modestbranding=1`;

/** Plain-language problem with a file the office picked, or '' when it can be uploaded. */
export function fileProblem(file:{name:string;type:string;size:number},kind:'video'|'document'):string{
 const type=file.type||(file.name.toLowerCase().endsWith('.pdf')?'application/pdf':'');
 if(kind==='document'&&type!=='application/pdf')return 'Please choose a PDF file.';
 if(kind==='video'&&!VIDEO_TYPES.includes(type))return 'Please choose a video file (MP4 works best on every phone).';
 if(file.size>MAX_UPLOAD_BYTES)return kind==='video'
  ?`This video is ${(file.size/1048576).toFixed(0)} MB. The limit is 50 MB. Upload it to YouTube as "Unlisted" and paste the link instead.`
  :`This PDF is ${(file.size/1048576).toFixed(0)} MB. The limit is 50 MB.`;
 return '';
}
/** Safe storage file name: letters, numbers, dots, dashes. */
export const safeFileName=(name:string)=>{const n=name.normalize('NFKD').replace(/[^A-Za-z0-9.-]+/g,'-').replace(/-+/g,'-').replace(/^-|-$/g,'').slice(-80);return n||'file'};

/** Signed copy: the original PDF plus a final page with the statement, name, date and signature.
 *  If the original can't be opened (e.g. password-protected), the copy is the signature page alone, naming the document. */
export async function buildSignedPdf(original:ArrayBuffer|null,o:{title:string;signerName:string;signaturePng:string;signedAt:Date;company:string}):Promise<Uint8Array>{
 const {PDFDocument,StandardFonts,rgb}=await import('pdf-lib');
 let doc:Awaited<ReturnType<typeof PDFDocument.create>>,attached=true;
 try{if(!original)throw Error('none');doc=await PDFDocument.load(original)}catch{doc=await PDFDocument.create();attached=false}
 const page=doc.addPage([612,792]),font=await doc.embedFont(StandardFonts.Helvetica),bold=await doc.embedFont(StandardFonts.HelveticaBold);
 const plain=(s:string)=>s.replace(/[‘’]/g,"'").replace(/[“”]/g,'"').replace(/[–—]/g,'-').replace(/[^\x20-\x7E -ÿ]/g,'');
 let y=730;const line=(s:string,size=11,f=font)=>{
  const words=plain(s).split(' ');let cur='';
  for(const w of words){const t=cur?cur+' '+w:w;if(f.widthOfTextAtSize(t,size)>512&&cur){page.drawText(cur,{x:50,y,size,font:f,color:rgb(.06,.13,.17)});y-=size+5;cur=w}else cur=t}
  if(cur){page.drawText(cur,{x:50,y,size,font:f,color:rgb(.06,.13,.17)});y-=size+5}};
 line('SIGNATURE PAGE',16,bold);y-=6;line(o.company,9);y-=14;
 line(`Document: ${o.title}`,12,bold);y-=4;
 line(`I, ${o.signerName}, have read and understand this document${attached?' (the pages before this one)':''}, and I agree to follow it.`);
 if(!attached)line('(The original file could not be attached to this copy. The office keeps the original.)',9);
 y-=20;const png=await doc.embedPng(o.signaturePng);const w=220,h=Math.min(90,png.height*(w/png.width));
 page.drawImage(png,{x:50,y:y-h,width:w,height:h});y-=h+6;page.drawLine({start:{x:50,y},end:{x:330,y},thickness:1,color:rgb(.4,.4,.4)});y-=14;
 line(`Signed by: ${o.signerName}`,10);line(`Date and time: ${o.signedAt.toLocaleString('en-US',{dateStyle:'long',timeStyle:'short'})}`,10);
 line('Signed electronically in The Movers app.',9);
 return doc.save();
}
