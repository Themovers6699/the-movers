import {useEffect,useRef,useState} from 'react';

/** Finger/mouse signature box. Returns a PNG data URL (white background) or '' when empty.
 *  Scrolling on a phone shows/hides the browser's address bar, which fires 'resize' (owner 2026-12-09: signatures were
 *  wiped by an accidental scroll). So only a real width change (e.g. turning the phone) redraws the box, and a
 *  signature already drawn is kept, stretched to the new width. Only Clear (or a new page) empties it. */
export default function SignaturePad({label,onChange,height=170}:{label:string;onChange:(png:string)=>void;height?:number}){
 const canvas=useRef<HTMLCanvasElement|null>(null),drawing=useRef(false),last=useRef<[number,number]|null>(null),[empty,setEmpty]=useState(true);
 const width=useRef(0),png=useRef('');
 function paint(keep:boolean){const c=canvas.current;if(!c)return;const r=c.getBoundingClientRect(),dpr=Math.min(2,window.devicePixelRatio||1);
  width.current=r.width;c.width=Math.round(r.width*dpr);c.height=Math.round(height*dpr);const g=c.getContext('2d')!;g.scale(dpr,dpr);g.fillStyle='#fff';g.fillRect(0,0,r.width,height);
  g.lineWidth=2.6;g.lineCap='round';g.lineJoin='round';g.strokeStyle='#10202c';
  if(keep&&png.current){const img=new Image();img.onload=()=>g.drawImage(img,0,0,r.width,height);img.src=png.current}}
 function clear(){png.current='';paint(false);setEmpty(true);onChange('')}
 useEffect(()=>{clear();
  const onResize=()=>{const w=canvas.current?.getBoundingClientRect().width??0;if(Math.abs(w-width.current)<1||drawing.current)return;paint(true)};
  window.addEventListener('resize',onResize);return()=>window.removeEventListener('resize',onResize)},[]); // eslint-disable-line react-hooks/exhaustive-deps
 const point=(e:React.PointerEvent):[number,number]=>{const r=canvas.current!.getBoundingClientRect();return [e.clientX-r.left,e.clientY-r.top]};
 function down(e:React.PointerEvent){e.preventDefault();canvas.current!.setPointerCapture(e.pointerId);drawing.current=true;last.current=point(e);
  const g=canvas.current!.getContext('2d')!;const [x,y]=last.current;g.beginPath();g.arc(x,y,1.2,0,Math.PI*2);g.fillStyle='#10202c';g.fill()}
 function move(e:React.PointerEvent){if(!drawing.current||!last.current)return;e.preventDefault();const g=canvas.current!.getContext('2d')!;const p=point(e);
  g.beginPath();g.moveTo(...last.current);g.lineTo(...p);g.stroke();last.current=p;if(empty)setEmpty(false)}
 function up(){if(!drawing.current)return;drawing.current=false;last.current=null;setEmpty(false);png.current=canvas.current!.toDataURL('image/png');onChange(png.current)}
 return <div className="sigpad">
  <canvas ref={canvas} style={{height}} aria-label={label} role="img" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerLeave={up}/>
  <div className="sigline"><span>✕ {label}</span><button type="button" className="secondary" onClick={clear} disabled={empty}>Clear</button></div>
 </div>;
}
