(function(){
'use strict';
var form=document.getElementById('lookup-form'),input=document.getElementById('lookup-input'),result=document.getElementById('result');
function esc(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
function asset(title,url,sizes,cls){
  if(!url)return '';
  var links=sizes.map(function(s){var u=url.replace(/size=\d+/,'size='+s);return '<a class="btn btn-ghost btn-sm" href="'+esc(u)+'" target="_blank" rel="noopener">'+s+'px</a>';}).join('');
  return '<section class="embed-panel nt-asset '+cls+'"><h2>'+title+'</h2><img src="'+esc(url)+'" alt="'+title+'" loading="lazy"><div class="nt-sizes">'+links+
    '<button type="button" class="btn btn-ghost btn-sm nt-copy" data-copy="'+esc(url)+'"><i class="fa-solid fa-copy" aria-hidden="true"></i> Copy link</button></div></section>';
}
function render(g){
  var html='<div class="nt-result">';
  html+='<div class="nt-guild-head">'+(g.icon_url?'<img src="'+esc(g.icon_url)+'" alt="">':'')+'<div><h2>'+esc(g.name||'Unknown server')+'</h2><p class="nt-hint">ID '+esc(g.id)+(g.member_count!=null?' · '+Number(g.member_count).toLocaleString()+' members':'')+'</p></div></div>';
  if(!g.icon_url&&!g.banner_url&&!g.splash_url)html+='<p class="nt-hint">This server has no icon, banner or splash set.</p>';
  html+='<div class="nt-assets">';
  html+=asset('Server icon'+(g.icon_animated?' (animated)':''),g.icon_url,[128,256,512,1024,2048,4096],'nt-asset-icon');
  html+=asset('Server banner'+(g.banner_animated?' (animated)':''),g.banner_url,[512,1024,2048,4096],'nt-asset-wide');
  html+=asset('Invite splash',g.splash_url,[512,1024,2048,4096],'nt-asset-wide');
  html+='</div></div>';
  result.innerHTML=html;
  Array.prototype.forEach.call(result.querySelectorAll('.nt-copy'),function(b){b.addEventListener('click',function(){if(navigator.clipboard)navigator.clipboard.writeText(b.getAttribute('data-copy'));b.textContent='Copied!';});});
}
function lookup(q){
  history.replaceState(null,'','/tools/server-icon/?q='+encodeURIComponent(q));
  result.innerHTML='<p class="nt-hint nt-center">Loading…</p>';
  fetch('/api/server-icon/'+encodeURIComponent(q),{cache:'no-store'}).then(function(r){return r.json().then(function(b){return{ok:r.ok,body:b};});})
  .then(function(res){if(!res.ok)throw new Error(res.body&&res.body.error||'Lookup failed');render(res.body);})
  .catch(function(e){result.innerHTML='<div class="nt-status nt-bad"><h2>Not found</h2><p>'+esc(e.message)+'</p></div>';});
}
form.addEventListener('submit',function(e){e.preventDefault();var q=input.value.trim();if(q)lookup(q);});
Array.prototype.forEach.call(document.querySelectorAll('.hint-example'),function(el){el.addEventListener('click',function(){input.value=el.getAttribute('data-id');form.dispatchEvent(new Event('submit'));});});
var params=new URLSearchParams(location.search);
var p=params.get('q')||params.get('code')||params.get('serverid');
if(p){p=p.trim();if(p){input.value=p;lookup(p);}}
input.focus();
})();
