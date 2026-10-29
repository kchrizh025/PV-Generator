(function(){
const $=s=>document.querySelector(s);
const esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
window.PV={get logs(){return logs}};
window.PVUI={zoom:0,paper:'letter',refit:null};
const ls=(k,v)=>{try{if(v===undefined)return localStorage.getItem(k)||'';if(v===null)localStorage.removeItem(k);else localStorage.setItem(k,v)}catch(e){return ''}};
let logs=[],st={seed:'',reset:true},dlCap=true,ready=false,current=null,pvDirty=false,booting=false,view=[];
let serverLogs=[],outbox=[],cancels=[],online=true,flushing=false,needLogin=false;  // logs = serverLogs + vouchers still waiting in outbox

/* ---------- amount helpers ---------- */
const O=['','One','Two','Three','Four','Five','Six','Seven','Eight','Nine','Ten','Eleven','Twelve','Thirteen','Fourteen','Fifteen','Sixteen','Seventeen','Eighteen','Nineteen'];
const T=['','','Twenty','Thirty','Forty','Fifty','Sixty','Seventy','Eighty','Ninety'];
function h(n){let s='';if(n>=100){s=O[Math.floor(n/100)]+' Hundred';n%=100;if(n)s+=' '}
 if(n>=20){s+=T[Math.floor(n/10)]+(n%10?'-'+O[n%10]:'')}else if(n)s+=O[n];return s}
function intWords(n){if(n===0)return'Zero';const sc=['','Thousand','Million','Billion','Trillion'];const p=[];let i=0;
 while(n>0){const c=n%1000;if(c)p.unshift(h(c)+(sc[i]?' '+sc[i]:''));n=Math.floor(n/1000);i++}return p.join(' ')}
function amtWords(c){const p=Math.floor(c/100),q=c%100,o=[];
 if(p>0)o.push(intWords(p)+(p===1?' Peso':' Pesos'));
 if(q>0)o.push(intWords(q)+(q===1?' Centavo':' Centavos'));return o.join(' and ')+' Only'}
function parseCents(s){s=String(s||'').replace(/[^\d.]/g,'');if(!s||s==='.'||(s.match(/\./g)||[]).length>1)return NaN;
 const n=Math.round(parseFloat(s)*100);return n>0&&n<1e14?n:NaN}
const fmtAmt=c=>Math.floor(c/100).toLocaleString('en-US')+(c%100?'.'+String(c%100).padStart(2,'0'):'');
const fmtFull=c=>(c/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const today=()=>{const d=new Date();return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')};
const fmtWhen=iso=>{const d=new Date(iso);return isNaN(d)?'':d.toLocaleString('en-US',{year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})};
const fmtDate=iso=>{const p=String(iso).split('-');return p.length===3?(+p[1])+'/'+(+p[2])+'/'+p[0]:''};
const wordsOf=c=>Number.isFinite(c)?amtWords(c):'';

/* ---------- PV numbering (mirrors the server) ---------- */
function parsePV(pv){const m=/^(\d{1,2})-(\d{4})-(\d{1,9})$/.exec(String(pv||'').trim());return m?{month:+m[1],year:+m[2],seq:+m[3]}:null}
const pvKey=pv=>{const p=parsePV(pv);return p?p.year+'-'+p.month+'-'+p.seq:String(pv||'').trim().toLowerCase()};
function nextPV(date){
 const [y,m]=(date||today()).split('-').map(Number);
 const ps=logs.map(l=>parsePV(l.pv)).filter(Boolean),sd=parsePV(st.seed);
 const seqs=(st.reset?ps.filter(p=>p.year===y&&p.month===m):ps).map(p=>p.seq);
 const sdSeq=sd&&(!st.reset||(sd.year===y&&sd.month===m))?sd.seq:0;
 return String(m).padStart(2,'0')+'-'+y+'-'+String(Math.max(0,sdSeq,...seqs)+1).padStart(3,'0')}

/* ---------- log ordering and filters ---------- */
const DIR0={pv:'desc',date:'desc',requester:'asc',amount:'desc',cancelled:'desc'};
const LBL={pv:['Oldest first','Newest first'],date:['Oldest first','Newest first'],requester:['A \u2192 Z','Z \u2192 A'],amount:['Lowest first','Highest first'],cancelled:['Oldest first','Newest first']};
let ord={sort:'pv',dir:'desc',req:'',from:'',to:'',status:''};
try{const o=JSON.parse(localStorage.getItem('pv_ord')||'null');if(o&&DIR0[o.sort]){ord.sort=o.sort;ord.dir=o.dir==='asc'?'asc':'desc'}}catch(e){}
const normReq=l=>String(l.requester||'').trim().toLowerCase();
const pvArr=l=>{const p=parsePV(l.pv);return p?[p.year,p.month,p.seq]:null};
const cmpKeys=(a,b)=>{for(let i=0;i<a.length;i++){if(a[i]<b[i])return -1;if(a[i]>b[i])return 1}return 0};
// Same rules as the server: chosen column first, then PV No. chronologically, then creation time. Unparseable PV Nos go last.
function sortLogs(list,sort,asc){
 const dir=asc?1:-1;
 return list.map(l=>{const pv=pvArr(l),p=pv||[0,0,0];
  const k=sort==='date'?[l.date,...p]:sort==='requester'?[normReq(l),l.date,...p]:sort==='amount'?[l.cents,...p]:sort==='cancelled'?[l.cancelledAt||'',...p]:p;
  return{l,k,n:sort==='cancelled'?(l.cancelledAt?0:1):(pv?0:1)}})
 .sort((x,y)=>((sort==='pv'||sort==='cancelled')&&x.n!==y.n?x.n-y.n:0)||cmpKeys(x.k,y.k)*dir||String(x.l.createdAt).localeCompare(String(y.l.createdAt))*dir||String(x.l.id).localeCompare(String(y.l.id))*dir)
 .map(o=>o.l)}
function filtered(useSearch){
 let l=logs;
 if(ord.req)l=l.filter(x=>normReq(x)===ord.req);
 if(ord.from)l=l.filter(x=>x.date>=ord.from);
 if(ord.to)l=l.filter(x=>x.date<=ord.to);
 if(ord.status==='cancelled')l=l.filter(x=>x.cancelledAt);
 if(ord.status==='active')l=l.filter(x=>!x.cancelledAt);
 l=sortLogs(l,ord.sort,ord.dir==='asc');
 const q=useSearch?$('#q').value.trim().toLowerCase():'';
 return q?l.filter(x=>[x.pv,x.requester,x.purpose,x.date,fmtDate(x.date),fmtAmt(x.cents)].join(' ').toLowerCase().includes(q)):l}
function loadView(){view=filtered(false);renderLogs()}
async function reload(quiet){await loadAll(quiet);reqOpts();loadView()}
function syncCtl(){
 $('#o-sort').value=ord.sort;$('#o-dir').textContent=LBL[ord.sort][ord.dir==='asc'?0:1]+(ord.dir==='asc'?' \u2191':' \u2193');
 $('#o-req').value=ord.req;$('#o-status').value=ord.status;$('#o-from').value=ord.from;$('#o-to').value=ord.to;
 document.querySelectorAll('th[data-s]').forEach(t=>{t.textContent=t.dataset.l+(t.dataset.s===ord.sort?(ord.dir==='asc'?' \u25b2':' \u25bc'):'')})}
function applyOrd(){try{localStorage.setItem('pv_ord',JSON.stringify({sort:ord.sort,dir:ord.dir}))}catch(e){}syncCtl();loadView()}
function reqOpts(){
 const seen=new Map();logs.forEach(l=>{const k=l.requester.trim().toLowerCase();if(!seen.has(k))seen.set(k,l.requester.trim())});
 const sel=$('#o-req');
 sel.innerHTML='<option value="">All requesters</option>'+[...seen].sort((a,b)=>a[1].localeCompare(b[1])).map(([k,n])=>'<option value="'+esc(k)+'">'+esc(n)+'</option>').join('');
 if(!seen.has(ord.req))ord.req='';sel.value=ord.req}

/* ---------- voucher markup ---------- */
function sheet(v){
 const amt=Number.isFinite(v.cents)?fmtAmt(v.cents):'',words=wordsOf(v.cents),dt=v.date?fmtDate(v.date):'';
 const pur=esc(v.purpose).replace(/\n/g,'<br>'),L='______________';
 const stamp=v.cancelledAt?'<div class="stamp">CANCELLED<small>'+esc(fmtWhen(v.cancelledAt))+'</small><small>Reason: '+esc(String(v.cancelReason||'').slice(0,110))+'</small></div>':'';
 const c3='<colgroup><col style="width:33.4%"><col style="width:33.3%"><col style="width:33.3%"></colgroup>';
 const copy=sub=>`<div class="pv">${stamp}<h2>PAYMENT VOUCHER</h2>
<table>${c3}<tr><td><b>PV No.</b>&nbsp; ${esc(v.pv)}</td><td><b>Amount:</b> ${amt}</td><td><b>Date:</b> ${dt}</td></tr>
<tr><td colspan="3"><b>Amount in Words:</b><span class="v">${esc(words)}</span></td></tr>
<tr><td colspan="3"><b>Purpose:</b><span class="v">${pur}</span></td></tr>
<tr><td><b>Requested by:</b><span class="v">${esc(v.requester)}</span>${L}</td><td><b>Approved for Release:</b><span class="v"></span>${L}</td><td><b>Released Date:</b><span class="v"></span>${L}</td></tr></table>
<table><colgroup><col style="width:50%"><col style="width:50%"></colgroup><tr><td><b>Cash Released: P${L}</b></td><td><b>Received by (Requester): ${L}</b></td></tr></table>
<table><colgroup><col style="width:29%"><col style="width:24%"><col style="width:24%"><col style="width:23%"></colgroup><tr><th>LIQUIDATION</th><th>Amount</th><th>Date</th><th>Signature / Verification</th></tr><tr><td>Actual Expenses:</td><td>P__________</td><td>${L}</td><td>${L}</td></tr></table>
<table>${c3}<tr><td><b>Cash Returned to Treasury: P_______</b></td><td><b>Date Returned: _______</b></td><td><b>Received by Treasury: _______</b></td></tr></table>
<table>${c3}${sub?'<tr><td><b>Submitted for Audit:</b></td><td><b>Date Submitted:</b></td><td><b>Received By:</b></td></tr>':''}<tr><td><b>AUDIT &mdash; Audited by: _______</b></td><td><b>Date Audited: _______</b></td><td><b>Remarks: _______</b></td></tr></table>
<table><tr><td class="note"><b>NOTE:</b> This payment is subject to liquidation and audit within fourteen (14) working days from the date of release. Any unliquidated or unsupported amount shall be returned to Treasury or otherwise settled by the responsible person.</td></tr></table></div>`;
 return copy(false)+'<div class="cut"></div><div class="cutl">&#9986; CUT HERE</div>'+copy(true)}

function paint(v){$('#paper').innerHTML=sheet(v);fit()}
function fit(){const w=PVUI.paper==='a4'?794:816,z=PVUI.zoom;$('#paper').style.zoom=z||Math.min(1,($('#stage').clientWidth-24)/w);const pc=$('#z-pct');if(pc)pc.textContent=Math.round(parseFloat($('#paper').style.zoom)*100)+'%'}
PVUI.refit=fit;

/* ---------- on-device storage (IndexedDB; falls back to memory if the browser blocks it) ---------- */
const store=(()=>{
 let dbp=null,dead=false;const mem={kv:new Map(),outbox:new Map(),cancels:new Map()};
 function open(){if(dbp)return dbp;
  dbp=new Promise((res,rej)=>{
   if(!window.indexedDB)return rej(new Error('IndexedDB unavailable'));
   const r=indexedDB.open('pv-offline',2);
   r.onupgradeneeded=()=>{const d=r.result,has=n=>d.objectStoreNames.contains(n);if(!has('kv'))d.createObjectStore('kv');if(!has('outbox'))d.createObjectStore('outbox',{keyPath:'id'});if(!has('cancels'))d.createObjectStore('cancels',{keyPath:'id'})};
   r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error);r.onblocked=()=>rej(new Error('blocked'))});
  dbp.catch(()=>{dead=true});return dbp}
 const run=(name,mode,fn)=>open().then(db=>new Promise((res,rej)=>{
  const t=db.transaction(name,mode),req=fn(t.objectStore(name));
  t.oncomplete=()=>res(req&&'result' in req?req.result:undefined);t.onerror=t.onabort=()=>rej(t.error||new Error('Storage error'))}));
 return{
  get persistent(){return !dead},
  async probe(){try{await open()}catch(e){}return !dead},
  async kvGet(k){try{return await run('kv','readonly',s=>s.get(k))}catch(e){return mem.kv.get(k)}},
  async kvSet(k,v){mem.kv.set(k,v);try{await run('kv','readwrite',s=>s.put(v,k))}catch(e){}},
  async outAll(){try{return await run('outbox','readonly',s=>s.getAll())}catch(e){return[...mem.outbox.values()]}},
  async outPut(o){mem.outbox.set(o.id,o);try{await run('outbox','readwrite',s=>s.put(o))}catch(e){}},
  async outDel(id){mem.outbox.delete(id);try{await run('outbox','readwrite',s=>s.delete(id))}catch(e){}},
  async cancelAll(){try{return await run('cancels','readonly',s=>s.getAll())}catch(e){return[...mem.cancels.values()]}},
  async cancelPut(c){mem.cancels.set(c.id,c);try{await run('cancels','readwrite',s=>s.put(c))}catch(e){}},
  async cancelDel(id){mem.cancels.delete(id);try{await run('cancels','readwrite',s=>s.delete(id))}catch(e){}},
  async wipeCache(){mem.kv.clear();try{await run('kv','readwrite',s=>s.clear())}catch(e){}}   // keeps unsynced vouchers
 }})();
const uuid=()=>crypto.randomUUID?crypto.randomUUID():'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{const r=crypto.getRandomValues(new Uint8Array(1))[0]&15;return(c==='x'?r:(r&3|8)).toString(16)});

/* ---------- API (talks to the Node backend) ---------- */
// status 0 = could not reach the server (offline, or Render still waking up)
async function api(path,opt){
 opt=opt||{};
 const ctl=window.AbortController?new AbortController():null,tm=ctl?setTimeout(()=>ctl.abort(),opt.timeout||25000):0;
 let r;
 try{r=await fetch('/api'+path,{method:opt.method||'GET',headers:opt.body?{'Content-Type':'application/json'}:undefined,body:opt.body?JSON.stringify(opt.body):undefined,credentials:'same-origin',signal:ctl?ctl.signal:undefined})}
 catch(e){setOnline(false);throw Object.assign(new Error(ctl&&ctl.signal.aborted?'The server is slow to respond.':'You are offline.'),{status:0})}
 finally{clearTimeout(tm)}
 setOnline(true);
 let j=null;try{j=await r.json()}catch(e){}
 if(r.status===401&&path!=='/login'){if(!opt.quiet)showLogin();throw Object.assign(new Error('Please sign in.'),{status:401})}
 if(!r.ok)throw Object.assign(new Error((j&&j.error)||'Request failed'),{status:r.status});
 return j}
function showLogin(){ready=false;booting=false;$('#login').classList.remove('hidden');$('#logout').classList.add('hidden')}
function rebuildLogs(){
 const have=new Set(serverLogs.map(l=>l.id)),cx=new Map(cancels.map(c=>[c.id,c]));
 const srv=serverLogs.map(l=>{const c=cx.get(l.id);return c&&!l.cancelledAt?Object.assign({},l,{cancelledAt:c.cancelledAt,cancelReason:c.reason,cancelPending:true}):l});
 logs=srv.concat(outbox.filter(o=>!have.has(o.id)).map(o=>Object.assign({},o,{pending:true})))}
async function loadAll(quiet){
 const v=await api('/vouchers?sort=pv&dir=asc',{quiet}),s=await api('/settings',{quiet});
 serverLogs=v;st={seed:s.seed||'',reset:s.reset!==false};ready=true;rebuildLogs();
 store.kvSet('serverLogs',v);store.kvSet('settings',st);store.kvSet('hadSession',true)}
async function loadCache(){
 const v=await store.kvGet('serverLogs'),s=await store.kvGet('settings');
 if(!Array.isArray(v))return false;
 serverLogs=v;if(s)st=s;return true}

/* ---------- offline sync ---------- */
const pill=$('#net');let rt=0,confSig='';
function setOnline(v){if(online===v)return;online=v;paintNet();if(v){if(ready)syncNow()}else scheduleRetry()}
function paintNet(){
 const n=outbox.length+cancels.length,c=outbox.filter(o=>o.conflict).length;let t='',cls='',tip='';
 if(!online){t='Offline'+(n?' \u00b7 '+n+' saved on this device':'');cls='off';tip='Working from saved data. Tap to check the connection.'}
 else if(needLogin){t='Sign in to sync';cls='warn';tip='Your session ended. Sign in to send saved vouchers.'}
 else if(c){t=c+(c===1?' voucher needs':' vouchers need')+' your attention';cls='warn';tip='See "Needs your attention" below.'}
 else if(n){t=(flushing?'Syncing ':'')+n+' waiting to sync';cls='wait';tip='Tap to sync now.'}
 pill.textContent=t;pill.title=tip;pill.className='pill'+(cls?' '+cls:'')+(t?'':' hidden');
 renderConflicts()}
const waiting=()=>outbox.some(o=>!o.conflict)||cancels.length>0;
function scheduleRetry(){clearTimeout(rt);rt=setTimeout(probe,15000)}
async function probe(){
 clearTimeout(rt);
 try{await api('/me',{timeout:8000,quiet:true});needLogin=false;paintNet()}
 catch(e){if(e.status===401){needLogin=true;paintNet()}else if(!online)scheduleRetry()}}
// Send everything waiting in the outbox. Safe to call any time; retries never create duplicates (each voucher has its own id).
async function flush(){
 if(flushing||!ready||needLogin)return;
 const todo=outbox.filter(o=>!o.conflict).sort((a,b)=>String(a.createdAt).localeCompare(String(b.createdAt)));
 if(!todo.length&&!cancels.length)return;
 flushing=true;paintNet();
 try{
  if(todo.length){
   const r=await api('/sync',{method:'POST',timeout:40000,quiet:true,body:{items:todo.map(o=>({id:o.id,pv:o.pv,date:o.date,amount:(o.cents/100).toFixed(2),purpose:o.purpose,requester:o.requester,createdAt:o.createdAt,cancelledAt:o.cancelledAt,cancelReason:o.cancelReason}))}});
   let done=0;
   for(const x of r.results){
    const o=outbox.find(i=>i.id===x.id);if(!o)continue;
    if(x.status==='ok'){
     await store.outDel(o.id);outbox=outbox.filter(i=>i.id!==o.id);done++;
     if(x.voucher&&!serverLogs.some(l=>l.id===x.voucher.id))serverLogs.push(x.voucher)}
    else{o.conflict=x.status==='conflict'?{existing:x.existing||null}:{existing:null,error:x.error||'The server rejected this voucher.'};await store.outPut(o)}}
   rebuildLogs();store.kvSet('serverLogs',serverLogs);touchCurrent();loadView();reqOpts();   // keep the saved copy current too
   if(done)flash(done+' voucher'+(done===1?'':'s')+' synced');
   if(r.results.some(x=>x.status!=='ok'))flash('Some vouchers need your attention.')}
  await flushCancels()
 }catch(e){if(e.status===401)needLogin=true}
 finally{flushing=false;paintNet()}}
// Cancellations of vouchers that were already on the server (cancelling one that is still waiting travels with the voucher itself)
async function flushCancels(){
 let done=0,lost=0;
 for(const c of cancels.slice()){
  try{
   const v=await api('/vouchers/'+c.id+'/cancel',{method:'POST',timeout:20000,quiet:true,body:{reason:c.reason,cancelledAt:c.cancelledAt}});
   const i=serverLogs.findIndex(l=>l.id===c.id);if(i>=0)serverLogs[i]=v;else serverLogs.push(v);
   await store.cancelDel(c.id);cancels=cancels.filter(x=>x.id!==c.id);done++}
  catch(e){
   if(e.status===404||e.status===400){await store.cancelDel(c.id);cancels=cancels.filter(x=>x.id!==c.id);lost++}
   else throw e}}
 if(done||lost){rebuildLogs();store.kvSet('serverLogs',serverLogs);touchCurrent();loadView();reqOpts()}
 if(done)flash(done===1?'Cancellation synced':done+' cancellations synced');
 if(lost)flash('A cancellation was dropped because that voucher no longer exists.')}
async function syncNow(){
 await flush();
 try{await reload(true)}catch(e){if(e.status===401)needLogin=true}
 if(!current&&!pvDirty&&ready){$('#f-pv').value=nextPV($('#f-date').value||today());refresh()}
 touchCurrent();paintNet()}
const metaHtml=r=>'<b>'+esc(r.requester)+'</b> &middot; &#8369;'+fmtFull(r.cents)+' &middot; '+fmtDate(r.date)
 +(r.cancelledAt?'<br><b>Cancelled</b> '+esc(fmtWhen(r.cancelledAt))+'<br>Reason: '+esc(r.cancelReason):'');
function paintView(r){
 const wait=r.pending||r.cancelPending;
 $('#v-badge').textContent=r.cancelledAt?'Cancelled'+(wait?' \u00b7 waiting to sync':''):r.pending?(r.conflict?'Number already used':'Saved on this device \u00b7 waiting to sync'):'Saved to log';
 $('#v-badge').classList.toggle('cxb',!!r.cancelledAt);$('#v-badge').classList.toggle('pend',!!wait&&!r.cancelledAt);
 $('#v-cancel').classList.toggle('hidden',!!r.cancelledAt);
 $('#v-meta').innerHTML=metaHtml(r)}
function touchCurrent(){
 if(!current)return;const f=logs.find(l=>l.id===current.id);
 if(f){const changed=!!f.cancelledAt!==!!current.cancelledAt;current=f;paintView(f);if(changed)paint(f)}}
function renderConflicts(){
 const list=outbox.filter(o=>o.conflict),box=$('#conf');
 box.classList.toggle('hidden',!list.length);
 const sig=list.map(o=>o.id+'|'+o.pv+'|'+(o.conflict.existing?o.conflict.existing.id:'')+'|'+(o.conflict.error||'')).join(',');
 if(sig===confSig)return;confSig=sig;           // don't rebuild while the user is typing a new number
 $('#conf-rows').innerHTML=list.map(o=>{
  const ex=o.conflict.existing,err=o.conflict.error;
  const same=ex&&ex.cents===o.cents&&ex.date===o.date&&String(ex.requester).trim().toLowerCase()===o.requester.trim().toLowerCase()&&String(ex.purpose).trim()===o.purpose.trim();
  return '<div class="cf" data-id="'+o.id+'">'
   +'<div class="cf-h"><b>'+esc(o.pv)+'</b> &middot; '+esc(o.requester)+' &middot; &#8369;'+fmtFull(o.cents)+' &middot; '+fmtDate(o.date)+'</div>'
   +'<div class="cf-p">'+esc(o.purpose)+'</div>'
   +(err?'<div class="cf-w">'+esc(err)+'</div>'
     :'<div class="cf-x">'+(ex?'That number is already in the log for: '+esc(ex.requester)+' &middot; &#8369;'+fmtFull(ex.cents)+' &middot; '+fmtDate(ex.date):'That PV No. is already in the log.')+'</div>')
   +(same?'<div class="cf-w">This looks like the same voucher that is already in the log, so it is probably safe to discard this copy.</div>':'')
   +'<div class="cf-a">'+(err?'':'<label>New PV No.<input class="cf-pv" value="'+esc(nextPV(o.date))+'" autocomplete="off"></label><button class="btn sm" data-a="renum">Use this number &amp; sync</button> ')
   +'<button class="btn sm" data-a="copen">Open</button> <button class="btn sm danger" data-a="cdrop">Discard</button></div></div>'}).join('')}

/* ---------- UI ---------- */
let mt;function flash(t,act){const m=$('#msg');m.textContent=t;if(act){const a=document.createElement('a');a.href='#';a.textContent=' '+act.label;a.style.cssText='color:inherit;font-weight:700;text-decoration:underline;margin-left:6px';a.onclick=e=>{e.preventDefault();m.classList.add('hidden');act.fn()};m.appendChild(a)}m.classList.remove('hidden');clearTimeout(mt);mt=setTimeout(()=>m.classList.add('hidden'),act?6000:3500)}
function openDrawer(id){$('#drawer').classList.add('open');$('#dbg').classList.add('open');$('#drawer').setAttribute('aria-hidden','false');if(id){const c=document.querySelector('.rsel[value="'+id+'"]');if(c)setTimeout(()=>c.scrollIntoView({block:'center'}),260)}}
function closeDrawer(){$('#drawer').classList.remove('open');$('#dbg').classList.remove('open');$('#drawer').setAttribute('aria-hidden','true')}
['#open-log','#t-log'].forEach(s=>$(s).addEventListener('click',()=>openDrawer(current&&current.id)));
$('#dr-x').addEventListener('click',closeDrawer);$('#dbg').addEventListener('click',closeDrawer);
document.addEventListener('keydown',e=>{if(e.key==='Escape')closeDrawer()});
function defaults(){
 if(!$('#f-cat').value)$('#f-cat').value=ls('pv_lastcat');
 $('#f-date').value=today();
 if(!pvDirty)$('#f-pv').value=nextPV($('#f-date').value);
 $('#pv-hint').textContent=st.reset?'Numbered by the month of the date requested.':'Numbering continues across months.'}
function draftVal(){return{pv:$('#f-pv').value.trim(),date:$('#f-date').value,cents:parseCents($('#f-amt').value),purpose:$('#f-purpose').value.trim(),requester:$('#f-req').value.trim()}}
function refresh(){
 const v=draftVal(),amtTxt=$('#f-amt').value.trim();
 $('#f-words').textContent=Number.isFinite(v.cents)?amtWords(v.cents):'\u2014';
 const dup=v.pv&&logs.some(l=>pvKey(l.pv)===pvKey(v.pv));
 $('#gen').disabled=!(ready&&v.pv&&v.date&&Number.isFinite(v.cents)&&v.purpose&&v.requester&&!dup);
 $('#gen-hint').textContent=!ready?'Loading your log\u2026':dup?'PV No. '+v.pv+' is already in the log.':(amtTxt&&!Number.isFinite(v.cents)?'Enter an amount greater than zero.':'');
 if(!current)paint(v)}
function reqList(){$('#reqs').innerHTML=[...new Set(logs.map(l=>l.requester))].sort().map(r=>'<option value="'+esc(r)+'">').join('')}
const tags=l=>(l.cancelledAt?' <span class="tag cxt" tabindex="0" title="Cancelled on '+esc(fmtWhen(l.cancelledAt))+'">Cancelled</span>':'')+(l.pending||l.cancelPending?' <span class="tag'+(l.conflict?' warn':'')+'">'+(l.conflict?'Needs attention':'Not synced')+'</span>':'');
function renderLogs(){
 $('#log-n').textContent='('+logs.length+')';
 const q=$('#q').value.trim().toLowerCase();
 const list=filtered(true);
 const act=list.filter(l=>!l.cancelledAt),total=act.reduce((a,l)=>a+l.cents,0),ncx=list.length-act.length,filt=q||ord.req||ord.from||ord.to||ord.status;
 $('#lg-title').textContent='Voucher log ('+(filt?list.length+' of '+logs.length:logs.length)+(list.length?' \u00b7 \u20b1'+fmtFull(total):'')+(ncx?' \u00b7 '+ncx+' cancelled':'')+')';
 $('#rows').innerHTML=list.length?list.map(l=>`<tr class="${current&&current.id===l.id?'cur':''}${l.cancelledAt?' cxl':''}"><td><b>${esc(l.pv)}</b>${tags(l)}</td><td>${fmtDate(l.date)}</td><td>${esc(l.requester)}</td><td class="pur">${esc(l.purpose)}${l.cancelledAt?'<div class="rsn"><b>Reason cancelled:</b> '+esc(l.cancelReason)+'</div>':''}</td><td class="num">${fmtFull(l.cents)}</td><td class="act"><button class="btn sm" data-a="view" data-id="${l.id}">Open</button> <button class="btn sm" data-a="print" data-id="${l.id}">Print</button> <button class="btn sm dl ${dlCap?'':'hidden'}" data-a="pdf" data-id="${l.id}">PDF</button> ${l.cancelledAt?'':'<button class="btn sm" data-a="cancel" data-id="'+l.id+'">Cancel</button> '}<button class="btn sm danger" data-a="del" data-id="${l.id}">Delete</button></td></tr>`).join(''):'<tr><td colspan="6" class="empty">'+(logs.length?'No vouchers match these filters.':'No vouchers yet. Generated forms will be listed here.')+'</td></tr>';
 reqList()}
function openRec(id){
 const r=logs.find(l=>l.id===id);if(!r)return;current=r;
 $('#draft').classList.add('hidden');$('#view').classList.remove('hidden');
 $('#v-title').textContent='PV No. '+r.pv;paintView(r);
  paint(r);renderLogs();window.scrollTo({top:0,behavior:'smooth'})}
function newVoucher(){
 current=null;pvDirty=false;ls('pv_draft',null);$('#draft-chip').classList.add('hidden');
 ['#f-amt','#f-purpose','#f-req','#f-cat'].forEach(s=>$(s).value='');
 $('#view').classList.add('hidden');$('#draft').classList.remove('hidden');
 defaults();refresh();renderLogs()}

async function generate(){
 const v=draftVal();if($('#gen').disabled)return;$('#gen').disabled=true;
 let pv=v.pv;
 if(!pvDirty&&online){   // while online, ask the server for the next number so a second device stays in step
  try{const r=await api('/next-pv?date='+encodeURIComponent(v.date),{timeout:5000,quiet:true});if(r&&r.pv&&!logs.some(l=>pvKey(l.pv)===pvKey(r.pv)))pv=r.pv}catch(e){}}
 // Save on this device first, then send. The voucher is usable (print / PDF) immediately, online or not.
 const rec={id:uuid(),pv,date:v.date,cents:v.cents,words:amtWords(v.cents),purpose:v.purpose,requester:v.requester,createdAt:new Date().toISOString()};
 outbox.push(rec);await store.outPut(rec);rebuildLogs();reqOpts();loadView();openRec(rec.id);paintNet();
 flush()}

async function save(name,data){
 const type=/\.pdf$/.test(name)?'application/pdf':/\.csv$/.test(name)?'text/csv;charset=utf-8':/\.json$/.test(name)?'application/json':'application/octet-stream';
 const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([data],{type}));a.download=name;
 document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),4000);flash('Saved '+name)}
async function pdf(rec){
 if(!window.html2canvas||!window.jspdf)return flash('PDF tools did not load. Reload the app once while online.');
 flash('Preparing PDF\u2026');
 const host=document.createElement('div');host.style.cssText='position:fixed;left:-10000px;top:0';
 host.innerHTML='<div class="paper">'+sheet(rec)+'</div>';document.body.appendChild(host);
 try{
  const cv=await html2canvas(host.firstChild,{scale:2.5,backgroundColor:'#ffffff'});
  const a4=PVUI.paper==='a4',PW=a4?8.27:8.5,PH=a4?11.69:11;let w=PW,hh=PW*cv.height/cv.width;if(hh>PH){w=w*PH/hh;hh=PH}
  const doc=new jspdf.jsPDF({unit:'in',format:a4?'a4':'letter',compress:true});
  doc.addImage(cv.toDataURL('image/jpeg',.93),'JPEG',(PW-w)/2,0,w,hh);
  await save('PV_'+rec.pv+'.pdf',doc.output('arraybuffer'));
 }catch(e){flash('Could not create the PDF.')}finally{host.remove()}}
function doPrint(){try{window.print()}catch(e){flash('Printing is not available here. Download the PDF instead.')}}

/* ---------- events ---------- */
['#f-pv','#f-date','#f-amt','#f-purpose','#f-req'].forEach(s=>$(s).addEventListener('input',()=>{if(s==='#f-pv')pvDirty=true;if(s==='#f-date'&&!pvDirty&&$('#f-date').value)$('#f-pv').value=nextPV($('#f-date').value);refresh()}));
$('#f-amt').addEventListener('blur',()=>{const c=parseCents($('#f-amt').value);if(Number.isFinite(c))$('#f-amt').value=fmtFull(c);refresh()});
$('#gen').addEventListener('click',generate);
$('#v-new').addEventListener('click',newVoucher);
$('#v-print').addEventListener('click',doPrint);
$('#v-pdf').addEventListener('click',()=>current&&pdf(current));
$('#q').addEventListener('input',renderLogs);
$('#o-sort').addEventListener('change',()=>{ord.sort=$('#o-sort').value;ord.dir=DIR0[ord.sort];applyOrd()});
$('#o-dir').addEventListener('click',()=>{ord.dir=ord.dir==='asc'?'desc':'asc';applyOrd()});
$('#o-req').addEventListener('change',()=>{ord.req=$('#o-req').value;applyOrd()});
$('#o-from').addEventListener('change',()=>{ord.from=$('#o-from').value;applyOrd()});
$('#o-to').addEventListener('change',()=>{ord.to=$('#o-to').value;applyOrd()});
$('#o-clear').addEventListener('click',()=>{ord.status='';ord.req='';ord.from='';ord.to='';$('#q').value='';applyOrd()});
document.querySelector('.lg thead').addEventListener('click',e=>{const t=e.target.closest('th[data-s]');if(!t)return;const k=t.dataset.s;if(ord.sort===k)ord.dir=ord.dir==='asc'?'desc':'asc';else{ord.sort=k;ord.dir=DIR0[k]}applyOrd()});
function bulkUi(){const n=document.querySelectorAll('.rsel:checked').length;$('#bulk').classList.toggle('hidden',!n);$('#bulk-n').textContent=n+' selected'}
$('#rows').addEventListener('change',e=>{if(e.target.classList.contains('rsel'))bulkUi()});
$('#sel-all').addEventListener('change',e=>{document.querySelectorAll('.rsel').forEach(c=>c.checked=e.target.checked);bulkUi()});
$('#bulk-x').addEventListener('click',()=>{$('#sel-all').checked=false;document.querySelectorAll('.rsel').forEach(c=>c.checked=false);bulkUi()});
$('#bulk-go').addEventListener('click',async()=>{const ids=[...document.querySelectorAll('.rsel:checked')].map(c=>c.value),category=$('#bulk-cat').value.trim();if(!ids.length||!category)return flash('Select vouchers and type a category.');
 try{const r=await api('/vouchers-category',{method:'POST',body:{ids,category}});$('#bulk-cat').value='';$('#sel-all').checked=false;await reload();bulkUi();flash(r.updated+' updated to '+r.category)}catch(x){flash(x.message)}});
$('#rows').addEventListener('click',e=>{const b=e.target.closest('[data-a="cat"]');if(!b)return;const td=b.parentNode,id=b.dataset.id,old=b.textContent;
 td.innerHTML='<input class="ci" list="cats" value="'+esc(old)+'">';const i=td.firstChild;i.focus();i.select();let done=false;
 const commit=async ok=>{if(done)return;done=true;const v=i.value.trim();if(ok&&v&&v!==old){try{await api('/vouchers/'+id,{method:'PATCH',body:{category:v}});await reload()}catch(x){flash(x.message);renderLogs()}}else renderLogs()};
 i.onkeydown=ev=>{if(ev.key==='Enter')commit(true);if(ev.key==='Escape')commit(false)};i.onblur=()=>commit(true)});
$('#rows').addEventListener('click',async e=>{
 const b=e.target.closest('button');if(!b)return;const id=b.dataset.id,r=logs.find(l=>l.id===id);if(!r)return;
 if(b.dataset.a==='view'){openRec(id);closeDrawer()}
 else if(b.dataset.a==='print'){openRec(id);closeDrawer();setTimeout(doPrint,300)}
 else if(b.dataset.a==='pdf')pdf(r);
 else if(b.dataset.a==='cancel')openCancel(id);
 else if(b.dataset.a==='del'){
  if(!b.dataset.arm){b.dataset.arm=1;b.textContent='Confirm?';setTimeout(()=>{if(b.isConnected){delete b.dataset.arm;b.textContent='Delete'}},3000);return}
  if(r.pending){await store.outDel(id);outbox=outbox.filter(o=>o.id!==id);rebuildLogs();reqOpts();loadView();paintNet()}
  else{try{await api('/vouchers/'+id,{method:'DELETE'});await store.cancelDel(id);cancels=cancels.filter(c=>c.id!==id);await reload()}catch(x){return flash(x.status===0?'Deleting needs an internet connection.':x.message)}}
  if(current&&current.id===id)newVoucher();else{defaults();refresh()}renderLogs();flash('Deleted '+r.pv)}});
const pub=l=>({id:l.id,pv:l.pv,date:l.date,cents:l.cents,words:l.words,purpose:l.purpose,requester:l.requester,createdAt:l.createdAt,cancelledAt:l.cancelledAt||null,cancelReason:l.cancelReason||''});
$('#x-csv').addEventListener('click',()=>{
 if(!view.length)return flash('Nothing to export for this view.');
 const q=v=>{v=String(v==null?'':v);if(/^[=+\-@\t\r]/.test(v))v="'"+v;return '"'+v.replace(/"/g,'""')+'"'};   // stops spreadsheet formula injection
 const rows=[['PV No.','Date','Requested by','Purpose','Amount','Amount in Words','Generated at','Status','Cancelled on','Cancel reason']].concat(view.map(v=>[v.pv,v.date,v.requester,v.purpose,(v.cents/100).toFixed(2),v.words||amtWords(v.cents),v.createdAt,v.cancelledAt?'Cancelled':'Active',v.cancelledAt||'',v.cancelReason||'']));
 save('PV-log-'+today()+'.csv','\ufeff'+rows.map(r=>r.map(q).join(',')).join('\r\n'))});
$('#x-json').addEventListener('click',()=>save('PV-backup-'+today()+'.json',JSON.stringify({logs:logs.map(pub),st},null,1)));
$('#x-restore').addEventListener('click',()=>{if(!online)return flash('Restoring needs an internet connection.');$('#x-file').click()});
$('#x-file').addEventListener('change',async e=>{
 const f=e.target.files[0];e.target.value='';if(!f)return;
 try{const o=JSON.parse(await f.text());const r=await api('/import',{method:'POST',body:{logs:Array.isArray(o)?o:(o.logs||[])}});
  await reload();flash('Restored '+r.imported+' voucher'+(r.imported===1?'':'s')+(r.skipped?' ('+r.skipped+' already existed or invalid)':''));
  renderLogs();if(!current){pvDirty=false;defaults();refresh()}}
 catch(x){flash(x.status?x.message:'That file could not be read.')}});
$('#s-save').addEventListener('click',async()=>{
 st={seed:$('#s-seed').value.trim(),reset:$('#s-reset').checked};
 try{await api('/settings',{method:'PUT',body:st})}catch(e){return flash(e.message)}
 if(!current){pvDirty=false;defaults();refresh()}flash('Numbering settings saved')});
if(window.ResizeObserver)new ResizeObserver(fit).observe($('#stage'));else addEventListener('resize',fit);

/* ---------- cancelling a voucher ---------- */
let cxId=null;
function openCancel(id){
 const r=logs.find(l=>l.id===id);if(!r||r.cancelledAt)return;cxId=id;
 $('#cx-sum').innerHTML='<b>PV No. '+esc(r.pv)+'</b> &middot; '+esc(r.requester)+' &middot; &#8369;'+fmtFull(r.cents)+' &middot; '+fmtDate(r.date);
 $('#cx-reason').value='';$('#cx-go').disabled=true;$('#cx-dlg').classList.remove('hidden');$('#cx-reason').focus()}
function closeCancel(){cxId=null;$('#cx-dlg').classList.add('hidden')}
async function doCancel(){
 const r=logs.find(l=>l.id===cxId),reason=$('#cx-reason').value.trim();
 if(!r||r.cancelledAt||reason.length<3)return;
 const at=new Date().toISOString(),id=r.id;closeCancel();
 const o=outbox.find(x=>x.id===id);
 if(o){o.cancelledAt=at;o.cancelReason=reason;await store.outPut(o)}          // not on the server yet: the cancellation travels with it
 else{const c={id,reason,cancelledAt:at};cancels.push(c);await store.cancelPut(c)}
 rebuildLogs();reqOpts();loadView();paintNet();
 if(current&&current.id===id)openRec(id);
 flash('Cancelled PV No. '+r.pv);flush()}
$('#cx-reason').addEventListener('input',()=>{$('#cx-go').disabled=$('#cx-reason').value.trim().length<3});
$('#cx-go').addEventListener('click',doCancel);
$('#cx-no').addEventListener('click',closeCancel);
$('#cx-dlg').addEventListener('click',e=>{if(e.target===$('#cx-dlg'))closeCancel()});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&cxId)closeCancel()});
$('#v-cancel').addEventListener('click',()=>current&&openCancel(current.id));
$('#o-status').addEventListener('change',()=>{ord.status=$('#o-status').value;applyOrd()});
$('#conf-rows').addEventListener('click',async e=>{
 const b=e.target.closest('button');if(!b)return;
 const box=b.closest('.cf'),id=box.dataset.id,o=outbox.find(x=>x.id===id);if(!o)return;
 if(b.dataset.a==='copen')return openRec(id);
 if(b.dataset.a==='cdrop'){
  if(!b.dataset.arm){b.dataset.arm=1;b.textContent='Confirm?';setTimeout(()=>{if(b.isConnected){delete b.dataset.arm;b.textContent='Discard'}},3000);return}
  await store.outDel(id);outbox=outbox.filter(x=>x.id!==id);rebuildLogs();reqOpts();loadView();paintNet();
  if(current&&current.id===id)newVoucher();else{defaults();refresh()}
  return flash('Discarded '+o.pv)}
 if(b.dataset.a==='renum'){
  const p=parsePV(box.querySelector('.cf-pv').value);
  if(!p||p.month<1||p.month>12)return flash('Use the format MM-YYYY-NNN, for example 10-2026-021.');
  const pv=String(p.month).padStart(2,'0')+'-'+p.year+'-'+String(p.seq).padStart(3,'0');
  if(logs.some(l=>l.id!==id&&pvKey(l.pv)===pvKey(pv)))return flash('PV No. '+pv+' is already in the log. Pick another.');
  o.pv=pv;delete o.conflict;await store.outPut(o);rebuildLogs();loadView();paintNet();openRec(id);
  flash('Renumbered to '+pv+'. Reprint it if the old number was already printed.');flush()}});
pill.addEventListener('click',()=>{
 if(needLogin)return showLogin();
 if(!online){flash('Checking the connection\u2026');return probe()}
 syncNow()});
addEventListener('online',probe);
addEventListener('offline',()=>setOnline(false));
document.addEventListener('visibilitychange',()=>{if(document.visibilityState!=='visible'||!ready)return;if(!online)probe();else if(waiting())flush()});
setInterval(()=>{if(ready&&online&&!needLogin&&waiting())flush()},30000);
if('serviceWorker' in navigator)addEventListener('load',()=>navigator.serviceWorker.register('/sw.js').catch(()=>{}));

/* ---------- start ---------- */
defaults();refresh();syncCtl();renderLogs();
async function boot(cacheOnly){
 if(booting)return;booting=true;$('#login').classList.add('hidden');$('#logout').classList.remove('hidden');
 outbox=await store.outAll();cancels=await store.cancelAll();
 const fromCache=()=>{ready=true;rebuildLogs();reqOpts();loadView()};
 try{
  if(cacheOnly){if(!await loadCache())throw Object.assign(new Error('Nothing is saved on this device yet.'),{status:0});fromCache()}
  else await reload()
 }catch(e){
  if(e.status===401){booting=false;return}
  if(e.status===0&&!cacheOnly&&await loadCache())fromCache();
  else{booting=false;flash('Could not load the log: '+e.message);return}}
 $('#s-seed').value=st.seed||'';$('#s-reset').checked=st.reset!==false;
 if(!current){defaults();refresh()}renderLogs();paintNet();
 if(!await store.probe())flash('This browser cannot save data on the device. Vouchers made offline could be lost if you close the app.');
 if(navigator.storage&&navigator.storage.persist)navigator.storage.persist().catch(()=>{});
 flush()}
$('#login-form').addEventListener('submit',async e=>{
 e.preventDefault();$('#login-err').textContent='';$('#l-btn').disabled=true;
 try{await api('/login',{method:'POST',body:{username:$('#l-user').value.trim(),password:$('#l-pass').value}});$('#l-pass').value='';needLogin=false;boot()}
 catch(x){$('#login-err').textContent=x.message}
 $('#l-btn').disabled=false});
$('#logout').addEventListener('click',async()=>{
 const nw=outbox.length+cancels.length;
 if(nw&&!confirm(nw+' change'+(nw===1?'':'s')+' saved on this device '+(nw===1?'has':'have')+' not synced yet. They stay on this device and will sync after you sign in again. Sign out anyway?'))return;
 try{await api('/logout',{method:'POST'})}catch(e){}
 await store.wipeCache();location.reload()});   // saved log is removed from this device; unsynced vouchers are kept
api('/me',{timeout:8000,quiet:true}).then(()=>boot()).catch(async e=>{
 if(e.status===0&&await store.kvGet('hadSession'))return boot(true);   // offline, or the server is still waking up: use the saved copy
 showLogin();
 if(e.status===0)$('#login-err').textContent='You are offline. Sign in once while online to use the app without a connection.'});
})();
