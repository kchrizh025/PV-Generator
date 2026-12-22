(function(){
const $=s=>document.querySelector(s);
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
async function call(path,method,body){
 const r=await fetch('/api/users'+path,{method:method||'GET',headers:body?{'Content-Type':'application/json'}:undefined,body:body?JSON.stringify(body):undefined,credentials:'same-origin'});
 let j=null;try{j=await r.json()}catch(e){}
 if(!r.ok)throw new Error((j&&j.error)||'Request failed');return j}
const msg=(t,bad)=>{const m=$('#nu-msg');m.textContent=t||'';m.style.color=bad?'var(--danger)':''};
async function load(){
 if(document.body.dataset.role!=='admin')return;
 try{const list=await call('');
  $('#nu-list').innerHTML=list.length?list.map(u=>`<div class="u"><b>${esc(u.username)}</b><span><button class="btn sm" type="button" data-a="pw" data-id="${u.id}" data-n="${esc(u.username)}">New password</button><button class="btn sm danger" type="button" data-a="rm" data-id="${u.id}">Remove</button></span></div>`).join(''):'<p class="hint">No users yet. Only you (admin) can sign in.</p>'}
 catch(e){msg(e.message,true)}}
$('#nu-add').addEventListener('click',async()=>{
 const username=$('#nu-name').value.trim(),password=$('#nu-pass').value;msg('');
 try{await call('','POST',{username,password});$('#nu-name').value='';$('#nu-pass').value='';msg('Added '+username+'. Share the password with them privately.');load()}
 catch(e){msg(e.message,true)}});
$('#nu-list').addEventListener('click',async e=>{
 const b=e.target.closest('button');if(!b)return;msg('');
 try{
  if(b.dataset.a==='pw'){const p=prompt('New password for '+b.dataset.n+' (at least 8 characters):');if(!p)return;await call('/'+b.dataset.id+'/password','POST',{password:p});msg('Password changed for '+b.dataset.n+'.')}
  else if(b.dataset.a==='rm'){
   if(!b.dataset.arm){b.dataset.arm=1;b.textContent='Confirm?';setTimeout(()=>{if(b.isConnected){delete b.dataset.arm;b.textContent='Remove'}},3000);return}
   await call('/'+b.dataset.id,'DELETE');load()}
 }catch(x){msg(x.message,true)}});
$('#ptabs').addEventListener('click',e=>{const b=e.target.closest('button');if(b&&b.dataset.p==='users')load()});
window.addEventListener('pv:role',()=>{if(!$('#setpanel').classList.contains('hidden'))load()});
})();
