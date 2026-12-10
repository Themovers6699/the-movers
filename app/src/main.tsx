import {StrictMode} from 'react';import {createRoot} from 'react-dom/client';import App from './App';import ProposalPage,{PaidPage} from './ProposalPage';import ProblemPage from './ProblemPage';import PosReturn from './PosReturn';import CustomerPhotos from './CustomerPhotos';import './style.css';
// Customers open these from email links without logging in: Written Proposal (?agree=...), problem report (?problem=...), photos (?photos=...),
// and the thank-you page Square sends them to after paying a pay link (?paid=1).
// Crew phones come back from the Square app via /square-return/ -> /?pos=1&... (card charge, step 2).
const params=new URLSearchParams(location.search),agree=params.get('agree'),problem=params.get('problem'),photos=params.get('photos'),paid=params.get('paid')==='1',pos=params.get('pos')==='1';
createRoot(document.getElementById('root')!).render(<StrictMode>{agree?<ProposalPage token={agree}/>:problem?<ProblemPage token={problem}/>:photos?<CustomerPhotos token={photos}/>:paid?<PaidPage/>:pos?<PosReturn/>:<App/>}</StrictMode>);
// Lets phones and tablets install the app. The worker caches nothing (see public/sw.js).
if('serviceWorker' in navigator&&location.protocol==='https:')window.addEventListener('load',()=>{navigator.serviceWorker.register('/sw.js').catch(()=>{})});
