(function(){
const $=s=>document.querySelector(s);
const esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
window.PV={get logs(){return logs},get depts(){return depts},get reqs(){return reqs},reload:()=>reload()};
window.PVUI={zoom:0,paper:'letter',refit:null};
const ls=(k,v)=>{try{if(v===undefined)return localStorage.getItem(k)||'';if(v===null)localStorage.removeItem(k);else localStorage.setItem(k,v)}catch(e){return ''}};
let logs=[],st={seed:'',reset:true},dlCap=true,ready=false,current=null,pvDirty=false,booting=false,view=[],depts=[],reqs=[];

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
const DIR0={pv:'desc',date:'desc',requester:'asc',amount:'desc'};
const LBL={pv:['Oldest first','Newest first'],date:['Oldest first','Newest first'],requester:['A \u2192 Z','Z \u2192 A'],amount:['Lowest first','Highest first']};
let ord={sort:'pv',dir:'desc',req:'',from:'',to:'',status:'',dept:''};
try{const o=JSON.parse(localStorage.getItem('pv_ord')||'null');if(o&&DIR0[o.sort]){ord.sort=o.sort;ord.dir=o.dir==='asc'?'asc':'desc'}}catch(e){}
const ordQS=()=>{const p=new URLSearchParams({sort:ord.sort,dir:ord.dir});if(ord.req)p.set('requester',ord.req);if(ord.from)p.set('from',ord.from);if(ord.to)p.set('to',ord.to);if(ord.status)p.set('status',ord.status);if(ord.dept)p.set('department',ord.dept);return p.toString()};
let viewSeq=0;
async function loadView(){const n=++viewSeq;const v=await api('/vouchers?'+ordQS());if(n===viewSeq){view=v;renderLogs()}}
async function reload(){await loadAll();reqOpts();await loadView();window.dispatchEvent(new Event('pv:data'));syncPV()}
function syncCtl(){
 $('#o-sort').value=ord.sort;$('#o-dir').textContent=LBL[ord.sort][ord.dir==='asc'?0:1]+(ord.dir==='asc'?' \u2191':' \u2193');
 $('#o-req').value=ord.req;$('#o-from').value=ord.from;$('#o-to').value=ord.to;$('#o-status').value=ord.status;$('#o-dept').value=ord.dept;
 document.querySelectorAll('th[data-s]').forEach(t=>{t.textContent=t.dataset.l+(t.dataset.s===ord.sort?(ord.dir==='asc'?' \u25b2':' \u25bc'):'')})}
function applyOrd(){try{localStorage.setItem('pv_ord',JSON.stringify({sort:ord.sort,dir:ord.dir}))}catch(e){}syncCtl();loadView().catch(e=>{if(e.status!==401)flash(e.message)})}
function reqOpts(){
 const seen=new Map();logs.forEach(l=>{const k=l.requester.trim().toLowerCase();if(!seen.has(k))seen.set(k,l.requester.trim())});
 const sel=$('#o-req');
 sel.innerHTML='<option value="">All requesters</option>'+[...seen].sort((a,b)=>a[1].localeCompare(b[1])).map(([k,n])=>'<option value="'+esc(k)+'">'+esc(n)+'</option>').join('');
 if(!seen.has(ord.req))ord.req='';sel.value=ord.req;
 const dsel=$('#o-dept');dsel.innerHTML='<option value="">All departments</option>'+depts.map(d=>'<option value="'+esc(d.id)+'">'+esc(d.name)+'</option>').join('');
 if(!depts.some(d=>d.id===ord.dept))ord.dept='';dsel.value=ord.dept;
 const b=$('#bulk-dept'),keep=b.value;b.innerHTML='<option value="">Department for selected\u2026</option>'+depts.filter(d=>d.active).map(d=>'<option value="'+esc(d.id)+'">'+esc(d.name)+'</option>').join('');b.value=keep}

/* ---------- voucher markup ---------- */
function sheet(v){
 const amt=Number.isFinite(v.cents)?fmtAmt(v.cents):'',words=wordsOf(v.cents),dt=v.date?fmtDate(v.date):'';
 const pur=esc(v.purpose).replace(/\n/g,'<br>'),L='______________';
 const c3='<colgroup><col style="width:33.4%"><col style="width:33.3%"><col style="width:33.3%"></colgroup>';
 const vd=v.status==='void',bl=v.lines&&v.lines.length>1?v.lines:null;
 const extra=(bl?'<tr><td colspan="3"><b>Charged to:</b><span class="v sm">'+bl.map(l=>esc(l.category)+' &mdash; P'+fmtFull(l.cents)).join('<br>')+'</span></td></tr>':'')+(vd?'<tr><td colspan="3"><b>VOIDED:</b><span class="v sm">'+esc(v.voidReason||'')+'</span></td></tr>':'');
 const copy=sub=>`<div class="pv">${vd?'<div class="voidmark">VOID</div>':''}<h2>PAYMENT VOUCHER</h2>
<table>${c3}<tr><td><b>PV No.</b>&nbsp; ${esc(v.pv)}</td><td><b>Amount:</b> ${amt}</td><td><b>Date:</b> ${dt}</td></tr>
<tr><td colspan="3"><b>Amount in Words:</b><span class="v">${esc(words)}</span></td></tr>
<tr><td colspan="3"><b>Purpose:</b><span class="v">${pur}</span></td></tr>${extra}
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

const isAdmin=()=>document.body.dataset.role==='admin';
const pending=l=>l.status!=='void'&&!!l.voidRequest&&l.voidRequest.status==='pending';

/* ---------- API (talks to the Node backend) ---------- */
async function api(path,opt){
 opt=opt||{};
 const r=await fetch('/api'+path,{method:opt.method||'GET',headers:opt.body?{'Content-Type':'application/json'}:undefined,body:opt.body?JSON.stringify(opt.body):undefined,credentials:'same-origin'});
 let j=null;try{j=await r.json()}catch(e){}
 if(r.status===401&&path!=='/login'){showLogin();throw Object.assign(new Error('Please sign in.'),{status:401})}
 if(!r.ok)throw Object.assign(new Error((j&&j.error)||'Request failed'),{status:r.status});
 return j}
function showLogin(){ready=false;booting=false;$('#login').classList.remove('hidden');$('#logout').classList.add('hidden')}
async function loadAll(){logs=await api('/vouchers?sort=pv&dir=asc');depts=await api('/departments');reqs=await api('/requesters');const s=await api('/settings');st={seed:s.seed||'',reset:s.reset!==false};ready=true}

/* ---------- UI ---------- */
let mt;function flash(t,act){const m=$('#msg');m.textContent=t;if(act){const a=document.createElement('a');a.href='#';a.textContent=' '+act.label;a.style.cssText='color:inherit;font-weight:700;text-decoration:underline;margin-left:6px';a.onclick=e=>{e.preventDefault();m.classList.add('hidden');act.fn()};m.appendChild(a)}m.classList.remove('hidden');clearTimeout(mt);mt=setTimeout(()=>m.classList.add('hidden'),act?6000:3500)}
function openDrawer(id){$('#drawer').classList.add('open');$('#dbg').classList.add('open');$('#drawer').setAttribute('aria-hidden','false');if(id){const c=document.querySelector('.rsel[value="'+id+'"]');if(c)setTimeout(()=>c.scrollIntoView({block:'center'}),260)}}
// The server counts every department's vouchers, so ask it for the number to show.
async function syncPV(){
 $('#f-pv').readOnly=!isAdmin();
 if(current||pvDirty)return;
 const date=$('#f-date').value;if(!date)return;
 try{const r=await api('/next-pv?date='+encodeURIComponent(date));if(!current&&!pvDirty&&date===$('#f-date').value&&$('#f-pv').value!==r.pv){$('#f-pv').value=r.pv;refresh()}}catch(e){}}

function closeDrawer(){$('#drawer').classList.remove('open');$('#dbg').classList.remove('open');$('#drawer').setAttribute('aria-hidden','true')}
['#open-log','#t-log'].forEach(s=>$(s).addEventListener('click',()=>openDrawer(current&&current.id)));
$('#dr-x').addEventListener('click',closeDrawer);$('#dbg').addEventListener('click',closeDrawer);
document.addEventListener('keydown',e=>{if(e.key==='Escape'){if(!$('#voidbox').classList.contains('hidden'))closeVoid();else closeDrawer()}});
function defaults(){
 {const f=document.querySelector('#lines .l-cat');if(f&&!f.value&&getLines().length===1&&!getLines()[0].a)f.value=ls('pv_lastcat')}
 $('#f-date').value=today();
 if(!pvDirty)$('#f-pv').value=nextPV($('#f-date').value);
 syncPV();
 $('#pv-hint').textContent=st.reset?'Numbered by the month of the date requested.':'Numbering continues across months.'}
/* ---------- account lines (a voucher can charge several accounts) ---------- */
function lineRow(c,a){return '<div class="ln"><input class="l-cat" list="cats" placeholder="e.g. Supplies" autocomplete="off" value="'+esc(c||'')+'"><input class="l-amt" inputmode="decimal" placeholder="Amount (\u20b1) e.g. 1,500.00" autocomplete="off" value="'+esc(a||'')+'"><button class="btn sm l-x" type="button" title="Remove this account" aria-label="Remove this account">&times;</button></div>'}
function lineUi(){const n=document.querySelectorAll('#lines .ln').length;document.querySelectorAll('#lines .l-x').forEach(b=>b.classList.toggle('hidden',n<2));$('#l-add').disabled=n>=10}
function setLines(ls){$('#lines').innerHTML=(ls&&ls.length?ls:[{c:'',a:''}]).map(l=>lineRow(l.c,l.a)).join('');lineUi()}
function getLines(){return [...document.querySelectorAll('#lines .ln')].map(r=>({c:r.querySelector('.l-cat').value.trim(),a:r.querySelector('.l-amt').value.trim()}))}
function parsedLines(){
 const raw=getLines().filter(l=>l.c||l.a),multi=raw.length>1;let ok=raw.length>0;
 const lines=raw.map(l=>{const cents=parseCents(l.a);if(!Number.isFinite(cents)||(multi&&!l.c))ok=false;return{category:l.c,cents}});
 return{ok,raw,lines,total:ok?lines.reduce((a,l)=>a+l.cents,0):NaN}}
const normName=s=>String(s||'').replace(/\s+/g,' ').trim().toLowerCase();
const findReq=n=>reqs.find(r=>normName(r.name)===normName(n));

function draftVal(){const P=parsedLines();return{pv:$('#f-pv').value.trim(),date:$('#f-date').value,cents:P.total,lines:P.ok?P.lines:[],purpose:$('#f-purpose').value.trim(),requester:$('#f-req').value.trim()}}
function refresh(){
 const v=draftVal(),P=parsedLines(),rq=findReq(v.requester);v.department=rq?rq.department:'';
 $('#f-words').textContent=Number.isFinite(v.cents)?amtWords(v.cents):'\u2014';
 $('#f-total').textContent=Number.isFinite(v.cents)?'\u20b1'+fmtFull(v.cents):'';
 $('#req-hint').textContent=!v.requester?'':!rq?isAdmin()?'Not in the requester list. Add new requesters in Settings.':reqs.length?'Not in your department\u2019s requester list. Ask the admin to add them.':'Your account has no department or requesters yet. Ask the admin.':rq.active?'Department: '+rq.department:rq.name+' is no longer an active requester.';
 const dup=v.pv&&logs.some(l=>pvKey(l.pv)===pvKey(v.pv));
 $('#gen').disabled=!(ready&&v.pv&&v.date&&Number.isFinite(v.cents)&&v.purpose&&v.requester&&rq&&rq.active&&!dup);
 $('#gen-hint').textContent=!ready?'Loading your log\u2026':dup?'PV No. '+v.pv+' is already in the log.':(P.raw.length&&!P.ok?(P.raw.length>1?'Each account needs a category and an amount above zero.':'Enter an amount greater than zero.'):'');
 if(!current)paint(v)}
function reqList(){
 $('#cats').innerHTML=[...new Set(logs.flatMap(l=>l.lines.map(x=>x.category)).filter(Boolean))].sort().map(r=>'<option value="'+esc(r)+'">').join('');
 $('#reqs').innerHTML=reqs.filter(r=>r.active).map(r=>'<option value="'+esc(r.name)+'" label="'+esc(r.department)+'">').join('')}
function renderLogs(){
 const live=l=>l.status!=='void';
 const vrn=logs.filter(pending).length;$('#vr-btn').textContent='Void requests ('+vrn+')';$('#vr-btn').classList.toggle('hidden',!vrn);
 $('#log-n').textContent='('+logs.filter(live).length+')';
 const q=$('#q').value.trim().toLowerCase();
 const list=view.filter(l=>!q||[l.pv,l.requester,l.department,l.category,l.lines.map(x=>x.category).join(' '),l.purpose,l.voidReason,l.date,fmtDate(l.date),fmtAmt(l.cents)].join(' ').toLowerCase().includes(q));
 const total=list.filter(live).reduce((a,l)=>a+l.cents,0),filt=q||ord.req||ord.from||ord.to||ord.status||ord.dept;
 $('#lg-title').textContent='Voucher log ('+(filt?list.length+' of '+logs.length:logs.length)+(list.length?' \u00b7 \u20b1'+fmtFull(total)+' excl. voided':'')+')';
 const row=l=>{
  const vd=!live(l),multi=l.lines.length>1,pn=pending(l),rj=!vd&&l.voidRequest&&l.voidRequest.status==='rejected';
  const cat=multi?'<span class="split" title="'+esc(l.lines.map(x=>x.category+' '+fmtFull(x.cents)).join('  |  '))+'">Split: '+esc(l.lines.map(x=>x.category).join(', '))+'</span>':(vd?'<span>'+esc(l.category||'Uncategorized')+'</span>':'<button class="chip" data-a="cat" data-id="'+l.id+'" title="Click to change category">'+esc(l.category||'Uncategorized')+'</button>');
  const split=multi?'<small class="vr">'+l.lines.map(x=>esc(x.category)+' \u20b1'+fmtFull(x.cents)).join(' &middot; ')+'</small>':'';
  const why=vd?'<small class="vr">Void reason: '+esc(l.voidReason)+(l.voidedBy?' ('+esc(l.voidedBy)+(l.voidedAt?', '+esc(String(l.voidedAt).slice(0,10)):'')+')':'')+'</small>':'';
  const ask=pn?'<small class="vr">Void requested by '+esc(l.voidRequest.by)+': '+esc(l.voidRequest.reason)+'</small>':rj?'<small class="vr">Void request rejected'+(l.voidRequest.note?': '+esc(l.voidRequest.note):'')+'</small>':'';
  const acts=vd?'':pn?' <button class="btn sm danger admin-only" data-a="approve" data-id="'+l.id+'">Approve</button> <button class="btn sm admin-only" data-a="reject" data-id="'+l.id+'">Reject</button>':' <button class="btn sm danger admin-only" data-a="void" data-id="'+l.id+'">Void</button> <button class="btn sm danger user-only" data-a="void" data-id="'+l.id+'">Request void</button>';
  return `<tr class="${current&&current.id===l.id?'cur':''}${vd?' void':''}"><td class="admin-only"><input type="checkbox" class="rsel" value="${l.id}" aria-label="Select ${esc(l.pv)}"></td><td><b>${esc(l.pv)}</b>${vd?' <span class="vtag">VOID</span>':pn?' <span class="vtag">VOID REQUESTED</span>':''}</td><td>${fmtDate(l.date)}</td><td>${esc(l.requester)}${l.department?'<small class="dpt">'+esc(l.department)+'</small>':''}</td><td>${cat}</td><td class="pur">${esc(l.purpose)}${split}${why}${ask}</td><td class="num">${fmtFull(l.cents)}</td><td class="act"><button class="btn sm" data-a="view" data-id="${l.id}">Open</button> <button class="btn sm" data-a="print" data-id="${l.id}">Print</button> <button class="btn sm dl ${dlCap?'':'hidden'}" data-a="pdf" data-id="${l.id}">PDF</button>${acts}</td></tr>`};
 $('#rows').innerHTML=list.length?list.map(row).join(''):'<tr><td colspan="8" class="empty">'+(logs.length?'No vouchers match these filters.':'No vouchers yet. Generated forms will be listed here.')+'</td></tr>';
 reqList()}
function openRec(id){
 const r=logs.find(l=>l.id===id);if(!r)return;current=r;
 $('#draft').classList.add('hidden');$('#view').classList.remove('hidden');
 $('#v-title').textContent='PV No. '+r.pv;
 $('#v-meta').innerHTML='<b>'+esc(r.requester)+'</b>'+(r.department?' ('+esc(r.department)+')':'')+' &middot; &#8369;'+fmtFull(r.cents)+' &middot; '+fmtDate(r.date)+(r.lines.length>1?'<br>'+r.lines.map(x=>esc(x.category)+' &#8369;'+fmtFull(x.cents)).join(' &middot; '):'');
 const vd=r.status==='void';$('#v-badge').textContent=vd?'VOIDED':'Saved to log';$('#v-badge').classList.toggle('bad',vd);
 $('#v-voidnote').classList.toggle('hidden',!vd);$('#v-voidnote').textContent=vd?'Reason: '+r.voidReason+(r.voidedBy?' \u2014 '+r.voidedBy:''):'';const pn=pending(r),q=r.voidRequest;
 if(pn){$('#v-badge').textContent='Void requested';$('#v-badge').classList.add('bad')}
 if(!vd&&q&&q.status!=='approved'){$('#v-voidnote').classList.remove('hidden');$('#v-voidnote').textContent=pn?'Requested by '+q.by+': '+q.reason:'Void request rejected'+(q.note?': '+q.note:'')}
 $('#v-void').classList.toggle('hidden',vd);$('#v-void').textContent=pn?'Approve void request':'Void voucher';$('#v-rej').classList.toggle('hidden',!pn);$('#v-req').classList.toggle('hidden',vd||pn);
 paint(r);renderLogs();window.scrollTo({top:0,behavior:'smooth'})}
function newVoucher(){
 current=null;pvDirty=false;ls('pv_draft',null);$('#draft-chip').classList.add('hidden');
 ['#f-purpose','#f-req'].forEach(s=>$(s).value='');setLines();
 $('#view').classList.add('hidden');$('#draft').classList.remove('hidden');
 defaults();refresh();renderLogs()}

async function generate(){
 const v=draftVal();if($('#gen').disabled)return;$('#gen').disabled=true;
 let rec;
 try{rec=await api('/vouchers',{method:'POST',body:{pv:pvDirty?v.pv:'',date:v.date,lines:v.lines.map(l=>({category:l.category,amount:(l.cents/100).toFixed(2)})),purpose:v.purpose,requester:v.requester}})}
 catch(e){if(e.status===409){try{await loadAll()}catch(x){}pvDirty=false;defaults()}refresh();return flash(e.message)}
 ls('pv_lastcat',rec.category&&rec.category!=='Multiple'?rec.category:'');ls('pv_draft',null);try{await reload()}catch(e){logs.push(rec)}openRec(rec.id);flash('Saved to log.',{label:'View in log',fn:()=>openDrawer(rec.id)})}

async function save(name,data){
 const type=/\.pdf$/.test(name)?'application/pdf':'application/octet-stream';
 const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([data],{type}));a.download=name;
 document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),4000);flash('Saved '+name)}
async function pdf(rec){
 if(!window.html2canvas||!window.jspdf)return flash('PDF tools did not load. Check your connection.');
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
['#f-pv','#f-date','#f-purpose','#f-req'].forEach(s=>$(s).addEventListener('input',()=>{if(s==='#f-pv')pvDirty=true;if(s==='#f-date'&&!pvDirty&&$('#f-date').value)$('#f-pv').value=nextPV($('#f-date').value);if(s==='#f-date')syncPV();refresh()}));
$('#lines').addEventListener('input',()=>{refresh();saveDraft()});
$('#lines').addEventListener('focusout',e=>{if(!e.target.classList.contains('l-amt'))return;const c=parseCents(e.target.value);if(Number.isFinite(c))e.target.value=fmtFull(c);refresh();saveDraft()});
$('#lines').addEventListener('click',e=>{const b=e.target.closest('.l-x');if(!b)return;b.parentNode.remove();lineUi();refresh();saveDraft()});
$('#l-add').addEventListener('click',()=>{if(document.querySelectorAll('#lines .ln').length>=10)return;$('#lines').insertAdjacentHTML('beforeend',lineRow('',''));lineUi();const r=document.querySelectorAll('#lines .ln');r[r.length-1].querySelector('.l-cat').focus();refresh()});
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
$('#o-status').addEventListener('change',()=>{ord.status=$('#o-status').value;applyOrd()});
$('#o-dept').addEventListener('change',()=>{ord.dept=$('#o-dept').value;applyOrd()});
$('#o-clear').addEventListener('click',()=>{ord.req='';ord.from='';ord.to='';ord.status='';ord.dept='';$('#q').value='';applyOrd()});
document.querySelector('.lg thead').addEventListener('click',e=>{const t=e.target.closest('th[data-s]');if(!t)return;const k=t.dataset.s;if(ord.sort===k)ord.dir=ord.dir==='asc'?'desc':'asc';else{ord.sort=k;ord.dir=DIR0[k]}applyOrd()});
function bulkUi(){const n=document.querySelectorAll('.rsel:checked').length;$('#bulk').classList.toggle('hidden',!n);$('#bulk-n').textContent=n+' selected'}
$('#rows').addEventListener('change',e=>{if(e.target.classList.contains('rsel'))bulkUi()});
$('#sel-all').addEventListener('change',e=>{document.querySelectorAll('.rsel').forEach(c=>c.checked=e.target.checked);bulkUi()});
$('#bulk-x').addEventListener('click',()=>{$('#sel-all').checked=false;document.querySelectorAll('.rsel').forEach(c=>c.checked=false);bulkUi()});
$('#bulk-go').addEventListener('click',async()=>{const ids=[...document.querySelectorAll('.rsel:checked')].map(c=>c.value),category=$('#bulk-cat').value.trim();if(!ids.length||!category)return flash('Select vouchers and type a category.');
 try{const r=await api('/vouchers-category',{method:'POST',body:{ids,category}});$('#bulk-cat').value='';$('#sel-all').checked=false;await reload();bulkUi();flash(r.updated+' updated to '+r.category)}catch(x){flash(x.message)}});
$('#bulk-dgo').addEventListener('click',async()=>{const ids=[...document.querySelectorAll('.rsel:checked')].map(c=>c.value),departmentId=$('#bulk-dept').value;if(!ids.length||!departmentId)return flash('Tick vouchers and choose a department.');
 try{const r=await api('/vouchers-department',{method:'POST',body:{ids,departmentId}});$('#bulk-dept').value='';$('#sel-all').checked=false;await reload();bulkUi();flash(r.updated+' voucher'+(r.updated===1?'':'s')+' tagged.')}catch(x){flash(x.message)}});
$('#rows').addEventListener('click',e=>{const b=e.target.closest('[data-a="cat"]');if(!b)return;const td=b.parentNode,id=b.dataset.id,old=b.textContent;
 td.innerHTML='<input class="ci" list="cats" value="'+esc(old)+'">';const i=td.firstChild;i.focus();i.select();let done=false;
 const commit=async ok=>{if(done)return;done=true;const v=i.value.trim();if(ok&&v&&v!==old){try{await api('/vouchers/'+id,{method:'PATCH',body:{category:v}});await reload()}catch(x){flash(x.message);renderLogs()}}else renderLogs()};
 i.onkeydown=ev=>{if(ev.key==='Enter')commit(true);if(ev.key==='Escape')commit(false)};i.onblur=()=>commit(true)});
$('#rows').addEventListener('click',async e=>{
 const b=e.target.closest('button');if(!b)return;const id=b.dataset.id,r=logs.find(l=>l.id===id);if(!r)return;
 if(b.dataset.a==='view'){openRec(id);closeDrawer()}
 else if(b.dataset.a==='print'){openRec(id);closeDrawer();setTimeout(doPrint,300)}
 else if(b.dataset.a==='pdf')pdf(r);
 else if(b.dataset.a==='void')openVoid(r);
 else if(b.dataset.a==='approve'||b.dataset.a==='reject')decide(r,b.dataset.a)});
$('#x-csv').addEventListener('click',()=>{if(!view.length)return flash('Nothing to export for this view.');location.href='/api/export.csv?'+ordQS()});
$('#x-json').addEventListener('click',()=>{location.href='/api/backup.json'});
$('#x-restore').addEventListener('click',()=>$('#x-file').click());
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

/* ---------- start ---------- */
setLines();defaults();refresh();syncCtl();renderLogs();
function saveDraft(){if(current)return;const d={p:$('#f-purpose').value,r:$('#f-req').value,l:getLines()};ls('pv_draft',d.p||d.r||d.l.some(x=>x.c||x.a)?JSON.stringify(d):null)}
function restoreDraft(){try{const d=JSON.parse(ls('pv_draft')||'null');if(!d)return;
 if(d.l){$('#f-purpose').value=d.p||'';$('#f-req').value=d.r||'';setLines(d.l)}
 else{$('#f-purpose').value=d['#f-purpose']||'';$('#f-req').value=d['#f-req']||'';setLines([{c:d['#f-cat']||'',a:d['#f-amt']||''}])}
 $('#draft-chip').classList.remove('hidden');refresh()}catch(e){}}
['#f-purpose','#f-req'].forEach(s=>$(s).addEventListener('input',saveDraft));
$('#draft-x').addEventListener('click',e=>{e.preventDefault();['#f-purpose','#f-req'].forEach(s=>$(s).value='');setLines();ls('pv_draft',null);$('#draft-chip').classList.add('hidden');defaults();refresh()});

/* ---------- voiding (vouchers are never deleted) ---------- */
let voidTarget=null;
function openVoid(r){voidTarget=r;const ad=isAdmin();$('#void-t').textContent=(ad?'Void PV No. ':'Request to void PV No. ')+r.pv;$('#void-ok').textContent=ad?'Void voucher':'Send to admin';
 $('#void-help').textContent=ad?'A voided voucher stays in the records and keeps its PV number, but is left out of all totals. This cannot be undone.':'The admin will review your request. The voucher stays active until it is approved.';$('#void-m').textContent=r.requester+' \u00b7 \u20b1'+fmtFull(r.cents)+' \u00b7 '+fmtDate(r.date);$('#void-reason').value='';$('#void-err').textContent='';$('#void-ok').disabled=true;$('#voidbox').classList.remove('hidden');setTimeout(()=>$('#void-reason').focus(),50)}
function closeVoid(){$('#voidbox').classList.add('hidden');voidTarget=null}
$('#void-reason').addEventListener('input',()=>{$('#void-ok').disabled=$('#void-reason').value.trim().length<5});
$('#void-x').addEventListener('click',closeVoid);
$('#v-void').addEventListener('click',()=>current&&(pending(current)?decide(current,'approve'):openVoid(current)));
$('#v-req').addEventListener('click',()=>current&&openVoid(current));
$('#v-rej').addEventListener('click',()=>current&&decide(current,'reject'));
async function decide(r,action){
 let note='';
 if(action==='approve'){if(!confirm('Void PV No. '+r.pv+'? This cannot be undone.\n\nReason: '+r.voidRequest.reason))return}
 else{note=prompt('Reject the void request for PV No. '+r.pv+'. Note to the user (optional):','');if(note===null)return}
 try{await api('/vouchers/'+r.id+'/void-request/'+action,{method:'POST',body:{note}});await reload();if(current&&current.id===r.id)openRec(r.id);flash(action==='approve'?'Voided '+r.pv:'Request rejected.')}
 catch(x){flash(x.message)}}
$('#vr-btn').addEventListener('click',()=>{ord.req='';ord.from='';ord.to='';ord.dept='';ord.status='pending';$('#q').value='';applyOrd();openDrawer()});
// Pick up new requests and decisions without a manual refresh.
setInterval(async()=>{
 if(!ready||document.hidden||!$('#voidbox').classList.contains('hidden')||document.querySelector('.ci,.rsel:checked'))return;
 try{await reload();if(current){const r=logs.find(l=>l.id===current.id);if(r&&JSON.stringify(r)!==JSON.stringify(current))openRec(r.id)}}catch(e){}},60000);
$('#void-ok').addEventListener('click',async()=>{if(!voidTarget)return;const r=voidTarget;$('#void-ok').disabled=true;
 try{await api('/vouchers/'+r.id+(isAdmin()?'/void':'/void-request'),{method:'POST',body:{reason:$('#void-reason').value.trim()}});closeVoid();await reload();
  if(current&&current.id===r.id)openRec(r.id);else{defaults();refresh()}flash(isAdmin()?'Voided '+r.pv:'Request sent to the admin.')}
 catch(x){$('#void-err').textContent=x.message;$('#void-ok').disabled=r.status==='void'}});
$('#t-print').addEventListener('click',doPrint);
$('#t-pdf').addEventListener('click',()=>current?pdf(current):flash('Generate the voucher first, then download.'));
async function boot(){
 if(booting)return;booting=true;$('#login').classList.add('hidden');$('#logout').classList.remove('hidden');
 try{const me=await api('/me');document.body.dataset.role=me.role;document.body.dataset.user=me.name;await reload()}catch(e){booting=false;if(e.status!==401)flash('Could not load the log: '+e.message);return}
 window.dispatchEvent(new Event('pv:role'));
 $('#s-seed').value=st.seed||'';$('#s-reset').checked=st.reset!==false;
 if(!current){defaults();restoreDraft();refresh()}renderLogs()}
$('#login-form').addEventListener('submit',async e=>{
 e.preventDefault();$('#login-err').textContent='';$('#l-btn').disabled=true;
 try{await api('/login',{method:'POST',body:{username:$('#l-user').value.trim(),password:$('#l-pass').value}});$('#l-pass').value='';boot()}
 catch(x){$('#login-err').textContent=x.message}
 $('#l-btn').disabled=false});
$('#logout').addEventListener('click',async()=>{try{await api('/logout',{method:'POST'})}catch(e){}location.reload()});
api('/me').then(boot).catch(showLogin);
})();
