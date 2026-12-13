(function(){
'use strict';
var form=document.getElementById('lookup-form'),input=document.getElementById('lookup-input'),result=document.getElementById('result');
function esc(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
function asset(title,url,sizes,cls){
  if(!/^https?:\/\//i.test(url||''))return '';
  var links=sizes.map(function(s){var u=url.replace(/size=\d+/,'size='+s);return '<a class="btn btn-ghost btn-sm" href="'+esc(u)+'" target="_blank" rel="noopener">'+s+'px</a>';}).join('');
  return '<section class="embed-panel nt-asset '+cls+'"><h2>'+title+'</h2><img src="'+esc(url)+'" alt="'+title+'" loading="lazy"><div class="nt-sizes">'+links+
    '<button type="button" class="btn btn-ghost btn-sm nt-copy" data-copy="'+esc(url)+'"><i class="fa-solid fa-copy" aria-hidden="true"></i> Copy link</button></div></section>';
}
function render(g){
  var html='<div class="nt-result">';
  html+='<div class="nt-guild-head">'+(/^https?:\/\//i.test(g.icon_url||'')?'<img src="'+esc(g.icon_url)+'" alt="">':'')+'<div><h2>'+esc(g.name||'Unknown server')+'</h2><p class="nt-hint">ID '+esc(g.id)+(g.member_count!=null?' · '+Number(g.member_count).toLocaleString()+' members':'')+'</p></div></div>';
  if(!g.icon_url&&!g.banner_url&&!g.splash_url)html+='<p class="nt-hint">This server has no icon, banner or splash set.</p>';
  html+='<div class="nt-assets">';
  html+=asset('Server icon'+(g.icon_animated?' (animated)':''),g.icon_url,[128,256,512,1024,2048,4096],'nt-asset-icon');
  html+=asset('Server banner'+(g.banner_animated?' (animated)':''),g.banner_url,[512,1024,2048,4096],'nt-asset-wide');
  html+=asset('Invite splash',g.splash_url,[512,1024,2048,4096],'nt-asset-wide');
  html+='</div></div>';
  result.innerHTML=html;
  Array.prototype.forEach.call(result.querySelectorAll('.nt-copy'),function(b){b.addEventListener('click',function(){if(navigator.clipboard)navigator.clipboard.writeText(b.getAttribute('data-copy'));b.textContent='Copied!';});});
}
function lookup(q,attempt){
  history.replaceState(null,'','/tools/server-icon/?q='+encodeURIComponent(q));
  result.innerHTML='<p class="nt-hint nt-center">Loading…</p>';
  fetch('/api/server-icon/'+encodeURIComponent(q),{cache:'no-store'}).then(function(r){var ct=r.headers.get('content-type')||'';if(ct.indexOf('application/json')===-1)return{ok:false,status:r.status,body:{error:r.status===429?'Too many requests':'Unexpected server response'}};return r.json().then(function(b){return{ok:r.ok,status:r.status,body:b};});})
  .then(function(res){if(res.status===429&&!attempt){result.innerHTML='<p class="nt-hint nt-center">Rate limited, retrying in a few seconds...</p>';setTimeout(function(){lookup(q,1);},2600);throw new Error('__retry__');}if(res.status===429)throw new Error('Too many requests \u2014 wait a few seconds and try again.');if(!res.ok)throw new Error(res.body&&res.body.error||'Lookup failed');render(res.body);})
  .catch(function(e){if(e.message==='__retry__')return;result.innerHTML='<div class="nt-status nt-bad"><h2>Not found</h2><p>'+esc(e.message)+'</p></div>';});
}
form.addEventListener('submit',function(e){e.preventDefault();var q=input.value.trim();if(q)lookup(q);});
Array.prototype.forEach.call(document.querySelectorAll('.hint-example'),function(el){el.addEventListener('click',function(){input.value=el.getAttribute('data-id');form.requestSubmit();});});
var params=new URLSearchParams(location.search);
var p=params.get('q')||params.get('code')||params.get('serverid');
if(p){p=p.trim();if(p){input.value=p;lookup(p);}}
input.focus();
})();
