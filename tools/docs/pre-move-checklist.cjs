// Builds app/public/docs/pre-move-checklist.pdf (one page) with the same wording as PREMOVE_CHECKLIST in
// supabase/functions/movers-customer-email/index.ts: keep the two in step. Run from app/ (uses its pdf-lib):
//   node ../tools/docs/pre-move-checklist.cjs public/brand/logo-email.png public/docs/pre-move-checklist.pdf
const {PDFDocument,StandardFonts,rgb}=require(require.resolve('pdf-lib',{paths:[process.cwd()]}));const fs=require('fs');
const ITEMS=[
 ['Parking for our truck','Please make sure there is room for our truck to park in the driveway or on the street, as close to your door as possible.'],
 ['Children and pets',"For everyone's safety, please keep children out of the rooms and doorways we are working in, and keep pets secured during pick-up and delivery."],
 ['Valuables and fragile items','Please remove any jewelry, cash, watches, guns, perfume and glass items from dressers and nightstands before the movers arrive.'],
 ['Refrigerators','Please empty everything out of your refrigerator before we move it.'],
 ['Grills','Please empty the ash and grease (including the grease trap) from your grill before the movers arrive.'],
 ['Our trucks','For safety reasons, customers are not allowed inside our moving trucks.'],
 ['Elevators and parking passes','Moving to or from an apartment or high-rise? Please reserve the elevator and loading area, and arrange any parking pass we will need.']];
(async()=>{
 const doc=await PDFDocument.create();doc.setTitle('Getting Ready for Your Move - The Movers');doc.setAuthor('The Movers');
 const page=doc.addPage([612,792]),reg=await doc.embedFont(StandardFonts.Helvetica),bold=await doc.embedFont(StandardFonts.HelveticaBold);
 const navy=rgb(0.10,0.19,0.25),gold=rgb(0.86,0.66,0.19),grey=rgb(0.35,0.4,0.45);
 const logo=await doc.embedPng(fs.readFileSync(process.argv[2]));const lw=120,lh=logo.height*lw/logo.width;
 page.drawImage(logo,{x:60,y:792-50-lh,width:lw,height:lh});
 let y=792-50-lh-36;
 page.drawText('Getting Ready for Your Move',{x:60,y,size:24,font:bold,color:navy});y-=22;
 page.drawText('Your pre-move checklist from The Movers',{x:60,y,size:12,font:reg,color:grey});y-=14;
 page.drawRectangle({x:60,y,width:60,height:3,color:gold});y-=30;
 const wrap=(t,f,s,w)=>{const out=[];let cur='';for(const word of t.split(' ')){const n=cur?cur+' '+word:word;if(f.widthOfTextAtSize(n,s)>w&&cur){out.push(cur);cur=word}else cur=n}if(cur)out.push(cur);return out};
 ITEMS.forEach(([title,text],i)=>{
  page.drawCircle({x:72,y:y+4,size:11,color:navy});const num=String(i+1);page.drawText(num,{x:72-bold.widthOfTextAtSize(num,11)/2,y:y,size:11,font:bold,color:rgb(1,1,1)});
  page.drawText(title,{x:94,y,size:13,font:bold,color:navy});y-=17;
  for(const l of wrap(text,reg,11.5,458)){page.drawText(l,{x:94,y,size:11.5,font:reg,color:rgb(0.15,0.15,0.15)});y-=15}
  y-=12});
 y-=6;page.drawLine({start:{x:60,y},end:{x:552,y},thickness:1,color:rgb(0.85,0.87,0.9)});y-=22;
 page.drawText('Questions, or has anything changed? Call us at 469-200-6699 or reply to your email.',{x:60,y,size:11,font:bold,color:navy});y-=18;
 page.drawText('The Movers  |  7700 Windrose Ave #G300, Plano, TX 75024  |  469-200-6699  |  www.themoverz.com',{x:60,y,size:9.5,font:reg,color:grey});
 fs.writeFileSync(process.argv[3],await doc.save());console.log('bytes',fs.statSync(process.argv[3]).size,'bottom y',Math.round(y));
})();

