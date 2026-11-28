import {useEffect,useRef,useState} from 'react';

/** Finger/mouse signature box. Returns a PNG data URL (white background) or '' when empty. */
export default function SignaturePad({label,onChange,height=170}:{label:string;onChange:(png:string)=>void;height?:number}){
 const canvas=useRef<HTMLCanvasElement|null>(null),drawing=useRef(false),last=useRef<[number,number]|null>(null),[empty,setEmpty]=useState(true);
 function setup(){const c=canvas.current;if(!c)return;const r=c.getBoundingClientRect(),dpr=Math.min(2,window.devicePixelRatio||1);
  c.width=Math.round(r.width*dpr);c.height=Math.round(height*dpr);const g=c.getContext('2d')!;g.scale(dpr,dpr);g.fillStyle='#fff';g.fillRect(0,0,r.width,height);
  g.lineWidth=2.6;g.lineCap='round';g.lineJoin='round';g.strokeStyle='#10202c';setEmpty(true);onChange('')}
 useEffect(()=>{setup();const onResize=()=>{if(empty)setup()};window.addEventListener('resize',onResize);return()=>window.removeEventListener('resize',onResize)},[]); // eslint-disable-line react-hooks/exhaustive-deps
 const point=(e:React.PointerEvent):[number,number]=>{const r=canvas.current!.getBoundingClientRect();return [e.clientX-r.left,e.clientY-r.top]};
 function down(e:React.PointerEvent){e.preventDefault();canvas.current!.setPointerCapture(e.pointerId);drawing.current=true;last.current=point(e);
  const g=canvas.current!.getContext('2d')!;const [x,y]=last.current;g.beginPath();g.arc(x,y,1.2,0,Math.PI*2);g.fillStyle='#10202c';g.fill()}
 function move(e:React.PointerEvent){if(!drawing.current||!last.current)return;e.preventDefault();const g=canvas.current!.getContext('2d')!;const p=point(e);
  g.beginPath();g.moveTo(...last.current);g.lineTo(...p);g.stroke();last.current=p;if(empty)setEmpty(false)}
 function up(){if(!drawing.current)return;drawing.current=false;last.current=null;setEmpty(false);onChange(canvas.current!.toDataURL('image/png'))}
 return <div className="sigpad">
  <canvas ref={canvas} style={{height}} aria-label={label} role="img" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerLeave={up}/>
  <div className="sigline"><span>✕ {label}</span><button type="button" className="secondary" onClick={setup} disabled={empty}>Clear</button></div>
 </div>;
}
