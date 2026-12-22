(function(){
const $=s=>document.querySelector(s);
const esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const MN=['January','February','March','April','May','June','July','August','September','October','November','December'];
const peso=c=>'\u20b1'+(c/100).toLocaleString('en-PH',{minimumFractionDigits:2,maximumFractionDigits:2});
const pl=(n,w)=>n+' '+w+(n===1?'':'s');
const norm=s=>String(s||'').trim().toLowerCase();
let csv=[];
const vouchers=()=>(window.PV&&window.PV.logs)||[];
const DEPT=v=>v.department||'Unassigned';
// one entry per account line of every ACTIVE voucher, so split vouchers count per account
function entries(){const o=[];vouchers().forEach(v=>{if(v.status==='void')return;v.lines.forEach(l=>o.push({v,pv:v.pv,date:v.date,requester:v.requester,dept:DEPT(v),category:l.category||'Uncategorized',cents:l.cents,purpose:v.purpose,split:v.lines.length>1}))});return o}
function opts(sel,first,vals,cur){const el=$(sel);el.innerHTML='<option value="">'+first+'</option>'+vals.map(v=>'<option>'+esc(v)+'</option>').join('');el.value=vals.includes(cur)?cur:''}
function fill(){
 const L=vouchers(),yrs=[...new Set(L.map(l=>l.date.slice(0,4)))].sort().reverse();
 const cy=$('#r-year').value,cm=$('#r-month').value,ty=String(new Date().getFullYear());
 $('#r-year').innerHTML=yrs.length?yrs.map(y=>`<option>${y}</option>`).join(''):`<option>${ty}</option>`;
 $('#r-year').value=yrs.includes(cy)?cy:(yrs.includes(ty)?ty:(yrs[0]||ty));
 $('#r-month').innerHTML='<option value="">Whole year</option>'+MN.map((m,i)=>`<option value="${i+1}">${m}</option>`).join('');
 $('#r-month').value=cm;
 const uniq=a=>[...new Map(a.filter(Boolean).map(x=>[norm(x),x])).values()].sort((a,b)=>a.localeCompare(b));
 const depts=uniq([...(window.PV.depts||[]).map(d=>d.name),...L.map(DEPT)]);
 const cats=uniq(L.flatMap(v=>v.lines.map(l=>l.category||'Uncategorized')));
 opts('#r-dept','All departments',depts,$('#r-dept').value);
 opts('#r-cat','All categories',cats,$('#r-cat').value);
 opts('#r-req','All requesters',uniq(L.map(v=>v.requester)),$('#r-req').value);
}

function table(head,rows,foot){return '<table class="lg"><thead><tr>'+head.map(h=>'<th'+(h[1]?' class="'+h[1]+'"':'')+'>'+h[0]+'</th>').join('')+'</tr></thead><tbody>'+rows.join('')+'</tbody>'+(foot?'<tfoot>'+foot+'</tfoot>':'')+'</table>'}
function group(list,keyFn,nameFn){const g=new Map();list.forEach(e=>{const k=norm(keyFn(e));if(!g.has(k))g.set(k,{name:nameFn(e),c:0,ids:new Set()});const x=g.get(k);x.c+=e.cents;x.ids.add(e.v.id)});return [...g.values()].sort((a,b)=>b.c-a.c)}
function render(){
 const t=$('#r-type').value,y=$('#r-year').value;let m=$('#r-month').value;
 const fd=$('#r-dept').value,fc=$('#r-cat').value,fr=$('#r-req').value;
 const needM=t==='detail'||t==='ranked';
 $('#r-ml').classList.toggle('hidden',t==='monthly');
 $('#r-cl').classList.toggle('hidden',t==='void');
 if(needM&&!m){const has=[...new Set(vouchers().filter(l=>l.date.slice(0,4)===y&&l.status!=='void').map(l=>+l.date.slice(5,7)))].sort((a,b)=>b-a);m=String(has[0]||(new Date().getMonth()+1));$('#r-month').value=m}
 const per=m?MN[m-1]+' '+y:y;
 const inPer=d=>d.slice(0,4)===y&&(!m||+d.slice(5,7)===+m);
 const okE=e=>(!fd||norm(e.dept)===norm(fd))&&(!fc||norm(e.category)===norm(fc))&&(!fr||norm(e.requester)===norm(fr));
 const all=entries().filter(e=>e.date.slice(0,4)===y&&okE(e));
 const sel=all.filter(e=>inPer(e.date));
 const vcount=list=>new Set(list.map(e=>e.v.id)).size;
 const sumOf=list=>list.reduce((a,e)=>a+e.cents,0);
 // voided vouchers in the same period/filters, mentioned so nothing is hidden
 const voided=vouchers().filter(v=>v.status==='void'&&inPer(v.date)&&(!fd||norm(DEPT(v))===norm(fd))&&(!fr||norm(v.requester)===norm(fr)));
 const vnote=t==='void'?'':(voided.length?' \u00b7 <span class="vr">Excluded: '+voided.length+' voided voucher'+(voided.length===1?'':'s')+' ('+peso(voided.reduce((a,v)=>a+v.cents,0))+')</span>':'');
 const flt=[fd&&'Department: '+fd,fc&&t!=='void'&&'Category: '+fc,fr&&'Requester: '+fr].filter(Boolean);
 const fs=flt.length?' \u00b7 '+flt.join(' \u00b7 '):'';
 let html='',title='';
 if(t==='monthly'){
  title='Monthly expenses \u00b7 '+y+fs;
  const tot=Array(12).fill(0),ids=Array.from({length:12},()=>new Set());
  all.forEach(e=>{const i=+e.date.slice(5,7)-1;tot[i]+=e.cents;ids[i].add(e.v.id)});
  const mx=Math.max(1,...tot),sum=sumOf(all);
  csv=[['Month','Vouchers','Total']];
  html=table([['Month'],['Vouchers','num'],['Total','num'],['Share']],MN.map((M,i)=>{csv.push([M+' '+y,ids[i].size,(tot[i]/100).toFixed(2)]);return `<tr><td>${M}</td><td class="num">${ids[i].size}</td><td class="num">${peso(tot[i])}</td><td><span class="bars" style="width:${Math.round(tot[i]/mx*100)}%"></span></td></tr>`}),`<tr><td>Total</td><td class="num">${vcount(all)}</td><td class="num">${peso(sum)}</td><td></td></tr>`);
  csv.push(['Total',vcount(all),(sum/100).toFixed(2)]);
  $('#r-sum').innerHTML='Total for <b>'+y+'</b>: <b>'+peso(sum)+'</b> across '+pl(vcount(all),'voucher')+vnote;
 }else if(t==='detail'){
  title='Monthly detail \u00b7 '+per+fs;
  const rows=sel.slice().sort((a,b)=>a.date.localeCompare(b.date)||a.pv.localeCompare(b.pv)),sum=sumOf(rows);
  csv=[['PV No.','Date','Requested by','Department','Category','Purpose','Amount','Part of a split voucher']];
  html=rows.length?table([['PV No.'],['Date'],['Requested by'],['Department'],['Category'],['Purpose'],['Amount','num']],rows.map(e=>{csv.push([e.pv,e.date,e.requester,e.dept,e.category,e.purpose,(e.cents/100).toFixed(2),e.split?'Yes':'']);return `<tr><td><b>${esc(e.pv)}</b></td><td>${esc(e.date)}</td><td>${esc(e.requester)}</td><td>${esc(e.dept)}</td><td>${esc(e.category)}${e.split?' <span class="vr">(split)</span>':''}</td><td class="pur">${esc(e.purpose)}</td><td class="num">${peso(e.cents)}</td></tr>`}),`<tr><td colspan="6">Total</td><td class="num">${peso(sum)}</td></tr>`):'<p class="empty">No expenses for this selection.</p>';
  if(rows.length)csv.push(['','','','','','Total',(sum/100).toFixed(2)]);
  $('#r-sum').innerHTML='<b>'+per+'</b>: '+peso(sum)+' across '+pl(rows.length,'expense line')+' in '+pl(vcount(rows),'voucher')+vnote;
 }else if(t==='category'||t==='dept'){
  const isC=t==='category',label=isC?'Category':'Department';
  title='Expenses per '+label.toLowerCase()+' \u00b7 '+per+fs;
  const arr=group(sel,e=>isC?e.category:e.dept,e=>isC?e.category:e.dept),sum=sumOf(sel),mx=arr.length?arr[0].c:1;
  csv=[[label,'Vouchers','Total','Percent']];
  html=arr.length?table([[label],['Vouchers','num'],['Total','num'],['%','num'],['Share']],arr.map(v=>{const p=(v.c/sum*100).toFixed(1);csv.push([v.name,v.ids.size,(v.c/100).toFixed(2),p]);return `<tr><td>${esc(v.name)}</td><td class="num">${v.ids.size}</td><td class="num">${peso(v.c)}</td><td class="num">${p}%</td><td><span class="bars" style="width:${Math.round(v.c/mx*100)}%"></span></td></tr>`}),`<tr><td>Total</td><td class="num">${vcount(sel)}</td><td class="num">${peso(sum)}</td><td class="num">100%</td><td></td></tr>`):'<p class="empty">No expenses for this selection.</p>';
  if(arr.length)csv.push(['Total',vcount(sel),(sum/100).toFixed(2),'100']);
  $('#r-sum').innerHTML='<b>'+per+'</b>: '+peso(sum)+' across '+(isC?arr.length+(arr.length===1?' category':' categories'):pl(arr.length,'department'))+vnote;
 }else if(t==='ranked'){
  title='Highest expenses ranked \u00b7 '+per+fs;
  const rows=sel.slice().sort((a,b)=>b.cents-a.cents),sum=sumOf(rows);
  csv=[['Rank','PV No.','Date','Requested by','Department','Category','Purpose','Amount']];
  html=rows.length?table([['Rank'],['PV No.'],['Date'],['Requested by'],['Department'],['Category'],['Purpose'],['Amount','num'],['% of month','num']],rows.map((e,i)=>{csv.push([i+1,e.pv,e.date,e.requester,e.dept,e.category,e.purpose,(e.cents/100).toFixed(2)]);return `<tr><td class="rk">#${i+1}</td><td><b>${esc(e.pv)}</b></td><td>${esc(e.date)}</td><td>${esc(e.requester)}</td><td>${esc(e.dept)}</td><td>${esc(e.category)}</td><td class="pur">${esc(e.purpose)}</td><td class="num">${peso(e.cents)}</td><td class="num">${(e.cents/sum*100).toFixed(1)}%</td></tr>`}),`<tr><td colspan="7">Total</td><td class="num">${peso(sum)}</td><td></td></tr>`):'<p class="empty">No expenses for this month.</p>';
  $('#r-sum').innerHTML='<b>'+per+'</b>: '+peso(sum)+' across '+pl(rows.length,'expense line')+(rows[0]?' \u00b7 highest: <b>'+peso(rows[0].cents)+'</b> ('+esc(rows[0].pv)+')':'')+vnote;
 }else{ // voided transactions
  title='Voided transactions \u00b7 '+per+fs;
  const rows=voided.slice().sort((a,b)=>a.date.localeCompare(b.date)||a.pv.localeCompare(b.pv)),sum=rows.reduce((a,v)=>a+v.cents,0);
  csv=[['PV No.','Date','Requested by','Department','Category','Amount','Purpose','Void reason','Voided by','Voided at']];
  html=rows.length?table([['PV No.'],['Date'],['Requested by'],['Department'],['Purpose'],['Amount','num'],['Reason for voiding'],['Voided by'],['Voided on']],rows.map(v=>{const cats=v.lines.map(l=>l.category).join(' / ');csv.push([v.pv,v.date,v.requester,DEPT(v),cats,(v.cents/100).toFixed(2),v.purpose,v.voidReason,v.voidedBy,String(v.voidedAt||'').slice(0,19).replace('T',' ')]);return `<tr><td><b>${esc(v.pv)}</b></td><td>${esc(v.date)}</td><td>${esc(v.requester)}</td><td>${esc(DEPT(v))}</td><td class="pur">${esc(v.purpose)}<span class="vr"> \u00b7 ${esc(cats)}</span></td><td class="num">${peso(v.cents)}</td><td class="pur">${esc(v.voidReason)}</td><td>${esc(v.voidedBy)}</td><td>${esc(String(v.voidedAt||'').slice(0,10))}</td></tr>`}),`<tr><td colspan="5">Total voided</td><td class="num">${peso(sum)}</td><td colspan="3"></td></tr>`):'<p class="empty">No voided vouchers for this selection.</p>';
  if(rows.length)csv.push(['','','','','Total voided',(sum/100).toFixed(2)]);
  $('#r-sum').innerHTML='<b>'+per+'</b>: '+rows.length+' voided voucher'+(rows.length===1?'':'s')+' totalling '+peso(sum)+' (by voucher date)';
 }
 $('#r-title').textContent=title;$('#r-out').innerHTML=html;
}
function tab(t){
 document.body.classList.toggle('rep',t==='reports');
 $('#reports').classList.toggle('hidden',t!=='reports');
 document.querySelectorAll('.tab').forEach(b=>b.classList.toggle('on',b.dataset.t===t));
 if(t==='reports'){fill();render()}
}
$('#tabs').addEventListener('click',e=>{const b=e.target.closest('.tab');if(b)tab(b.dataset.t)});
['#r-type','#r-year','#r-month','#r-dept','#r-cat','#r-req'].forEach(s=>$(s).addEventListener('change',render));
window.addEventListener('pv:data',()=>{if(!$('#reports').classList.contains('hidden')){fill();render()}});
$('#r-print').onclick=()=>window.print();
$('#r-csv').onclick=()=>{
 const q=v=>{v=String(v==null?'':v);if(/^[=+\-@\t\r]/.test(v))v="'"+v;return '"'+v.replace(/"/g,'""')+'"'};
 const b=new Blob(['\ufeff'+csv.map(r=>r.map(q).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'});
 const a=document.createElement('a');a.href=URL.createObjectURL(b);a.download='PV-report-'+$('#r-type').value+'-'+$('#r-year').value+($('#r-month').value&&!$('#r-ml').classList.contains('hidden')?'-'+String($('#r-month').value).padStart(2,'0'):'')+'.csv';
 document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),1000)};
})();
