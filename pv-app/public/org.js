(function(){
const $=s=>document.querySelector(s);
const esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
async function call(path,method,body){
 const r=await fetch('/api'+path,{method:method||'GET',headers:body?{'Content-Type':'application/json'}:undefined,body:body?JSON.stringify(body):undefined,credentials:'same-origin'});
 let j=null;try{j=await r.json()}catch(e){}
 if(!r.ok)throw new Error((j&&j.error)||'Request failed');return j}
const msg=(t,bad)=>{const m=$('#org-msg');m.textContent=t||'';m.style.color=bad?'var(--danger)':''};
let depts=[],reqs=[];
async function load(){
 if(document.body.dataset.role!=='admin')return;
 try{[depts,reqs]=await Promise.all([call('/departments'),call('/requesters')])}catch(e){return msg(e.message,true)}
 const act=depts.filter(d=>d.active);
 $('#rq-dept').innerHTML=act.map(d=>'<option value="'+esc(d.id)+'">'+esc(d.name)+'</option>').join('');
 $('#rq-list').innerHTML=depts.map(d=>{
  const mine=reqs.filter(r=>r.departmentId===d.id).sort((a,b)=>(b.active-a.active)||a.name.localeCompare(b.name));
  return '<div class="dh"><b>'+esc(d.name)+(d.active?'':' (inactive)')+' <small>'+mine.filter(r=>r.active).length+'</small></b><span><button class="btn sm" type="button" data-a="dren" data-id="'+d.id+'" data-n="'+esc(d.name)+'">Rename</button><button class="btn sm" type="button" data-a="dtog" data-id="'+d.id+'" data-on="'+(d.active?1:0)+'">'+(d.active?'Deactivate':'Activate')+'</button></span></div>'+
  (mine.length?mine.map(r=>'<div class="rr'+(r.active?'':' off')+'"><b>'+esc(r.name)+'</b><span><select data-a="move" data-id="'+r.id+'" aria-label="Department of '+esc(r.name)+'">'+act.map(x=>'<option value="'+esc(x.id)+'"'+(x.id===r.departmentId?' selected':'')+'>'+esc(x.name)+'</option>').join('')+'</select><button class="btn sm" type="button" data-a="ren" data-id="'+r.id+'" data-n="'+esc(r.name)+'">Rename</button><button class="btn sm" type="button" data-a="tog" data-id="'+r.id+'" data-on="'+(r.active?1:0)+'">'+(r.active?'Deactivate':'Activate')+'</button></span></div>').join(''):'<p class="hint">No requesters yet.</p>')}).join('')||'<p class="hint">No departments yet. Add one first.</p>'}
async function run(fn,ok){msg('');try{await fn();if(ok)msg(ok);await load();if(window.PV&&PV.reload)PV.reload().catch(()=>{})}catch(e){msg(e.message,true);load()}}
$('#dp-add').addEventListener('click',()=>{const name=$('#dp-name').value.trim();run(async()=>{await call('/departments','POST',{name});$('#dp-name').value=''},'Department added.')});
$('#rq-add').addEventListener('click',()=>{const name=$('#rq-name').value.trim(),departmentId=$('#rq-dept').value;run(async()=>{await call('/requesters','POST',{name,departmentId});$('#rq-name').value=''},'Requester added.')});
$('#rq-list').addEventListener('click',e=>{
 const b=e.target.closest('button');if(!b)return;const id=b.dataset.id;
 if(b.dataset.a==='ren'){const n=prompt('Rename requester (this also corrects the name on their past vouchers):',b.dataset.n);if(n&&n.trim()!==b.dataset.n)run(()=>call('/requesters/'+id,'PATCH',{name:n.trim()}),'Renamed.')}
 else if(b.dataset.a==='tog')run(()=>call('/requesters/'+id,'PATCH',{active:b.dataset.on!=='1'}),b.dataset.on==='1'?'Deactivated. They no longer appear on new vouchers; old vouchers are kept.':'Activated.');
 else if(b.dataset.a==='dren'){const n=prompt('Rename department:',b.dataset.n);if(n&&n.trim()!==b.dataset.n)run(()=>call('/departments/'+id,'PATCH',{name:n.trim()}),'Renamed.')}
 else if(b.dataset.a==='dtog')run(()=>call('/departments/'+id,'PATCH',{active:b.dataset.on!=='1'}),b.dataset.on==='1'?'Department deactivated.':'Department activated.')});
$('#rq-list').addEventListener('change',e=>{const s=e.target.closest('select[data-a=move]');if(s)run(()=>call('/requesters/'+s.dataset.id,'PATCH',{departmentId:s.value}),'Moved.')});
$('#ptabs').addEventListener('click',e=>{const b=e.target.closest('button');if(b&&b.dataset.p==='org')load()});
window.addEventListener('pv:role',()=>{if(!$('#setpanel').classList.contains('hidden'))load()});
})();
