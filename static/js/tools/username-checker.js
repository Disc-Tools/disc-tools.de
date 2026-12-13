(function(){
'use strict';
var form=document.getElementById('lookup-form'),input=document.getElementById('lookup-input'),result=document.getElementById('result'),gate=document.getElementById('gate'),submitBtn=document.getElementById('lookup-submit');
var LOGIN_URL='/api/auth/login?redirect=/tools/username-checker/';
var PREMIUM_URL='https://dash.disc-tools.de/premium';
var state=null;
function esc(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');}
function setEnabled(on){input.disabled=!on;if(submitBtn)submitBtn.disabled=!on;}

function premiumUpsellHTML(headline,sub){
  return '<div class="premium-upsell"><i class="fa-solid fa-crown premium-upsell-icon" aria-hidden="true"></i><h2>'+headline+'</h2><p>'+sub+'</p><ul>'
  +'<li><i class="fa-solid fa-check" aria-hidden="true"></i>Unlimited Username Checker, Account Checker, User, Server and Invite lookups</li>'
  +'<li><i class="fa-solid fa-check" aria-hidden="true"></i>Alt Account Lookup and Username History included</li>'
  +'<li><i class="fa-solid fa-check" aria-hidden="true"></i>Ad-free, HD quote GIFs without a watermark, up to 3 server backups per server across 10 servers</li></ul>'
  +'<p><span class="premium-upsell-price">\u20ac4.99/month</span>, or \u20ac4.99 for a single month with no renewal. Pay with PayPal or card.</p>'
  +'<div class="premium-upsell-actions"><a class="button button-primary" href="'+PREMIUM_URL+'"><i class="fa-solid fa-crown" aria-hidden="true"></i>Get Premium</a>'
  +'<button type="button" class="button button-outline premium-upsell-dismiss" data-premium-dismiss>Not now</button></div></div>';
}
document.addEventListener('click',function(e){var btn=e.target.closest?e.target.closest('[data-premium-dismiss]'):null;if(!btn)return;var card=btn.closest('.premium-upsell');if(card)card.outerHTML='<p class="premium-upsell-compact">Premium unlocks this for \u20ac4.99/month (PayPal or card) \u2014 <a href="'+PREMIUM_URL+'">see Premium</a>.</p>';});
function renderGate(){
  if(!gate||!state)return;
  if(!state.isLoggedIn){
    setEnabled(false);
    gate.innerHTML='<div class="nt-status nt-warn"><h2>Log in to check usernames</h2><p>Username Checker needs an account \u2014 you get 2 free lookups. Premium (\u20ac4.99/month, PayPal or card) is unlimited.</p><p><a class="button button-primary" href="'+LOGIN_URL+'">Log in with Discord</a></p></div>';
  }else if(state.isPremium){
    setEnabled(true);
    gate.innerHTML='<p class="nt-hint nt-center">Premium — unlimited username lookups.</p>';
  }else if(state.freeRemaining>0){
    setEnabled(true);
    gate.innerHTML='<p class="nt-hint nt-center">'+(state.freeRemaining===1?'This is your last free lookup (1 of '+state.freeLimit+' left).':state.freeRemaining+' of '+state.freeLimit+' free lookups left.')+' <a href="'+PREMIUM_URL+'">Premium</a> is unlimited.</p>';
  }else{
    setEnabled(false);
    gate.innerHTML=premiumUpsellHTML('You\'ve used your '+state.freeLimit+' free username lookups','Free accounts get '+state.freeLimit+' Username Checker lookups in total. Premium removes the limit.');
  }
}
function applyUsage(b){
  if(!b||typeof b.isPremium==='undefined')return;
  state={isLoggedIn:true,isPremium:!!b.isPremium,freeLimit:b.freeLimit||2,freeRemaining:b.freeRemaining};
  renderGate();
}
function render(d){
  var map={invalid:['nt-bad','Invalid username'],reserved:['nt-bad','Reserved'],taken:['nt-bad','Taken'],likely_taken:['nt-warn','Probably taken'],unknown:['nt-ok','No sign it\u2019s taken']};
  var m=map[d.status]||map.unknown;
  result.innerHTML='<div class="nt-status '+m[0]+'"><h2>@'+esc(d.username)+' \u2014 '+m[1]+'</h2><p>'+esc(d.message)+'</p></div>';
}
function check(q,attempt){
  history.replaceState(null,'','/tools/username-checker/?username='+encodeURIComponent(q));
  result.innerHTML='<p class="nt-hint nt-center">Checking\u2026</p>';
  fetch('/api/username-check/'+encodeURIComponent(q),{cache:'no-store',credentials:'same-origin'}).then(function(r){var ct=r.headers.get('content-type')||'';if(ct.indexOf('application/json')===-1)return{status:r.status,body:{error:r.status===429?'Too many requests':'Unexpected server response'}};return r.json().then(function(b){return{status:r.status,body:b};});})
  .then(function(res){
    var b=res.body||{};
    if(res.status===429&&!attempt){result.innerHTML='<p class="nt-hint nt-center">Rate limited, retrying in a few seconds...</p>';setTimeout(function(){check(q,1);},2600);return;}
    if(res.status===429)throw new Error('Too many requests \u2014 wait a few seconds and try again.');
    if(res.status===401||b.code==='LOGIN_REQUIRED'){state={isLoggedIn:false,isPremium:false,freeLimit:2,freeRemaining:2};renderGate();result.innerHTML='';return;}
    if(res.status===403||b.code==='FREE_LIMIT_REACHED'){applyUsage({isPremium:false,freeLimit:b.freeLimit||2,freeRemaining:0});result.innerHTML='';return;}
    if(b.status){applyUsage(b);render(b);return;}
    throw new Error(b.error||'Check failed');
  })
  .catch(function(e){result.innerHTML='<div class="nt-status nt-bad"><h2>Check failed</h2><p>'+esc(e.message)+'</p></div>';});
}
form.addEventListener('submit',function(e){e.preventDefault();if(state&&!state.isLoggedIn){renderGate();return;}var q=input.value.trim().replace(/^@/,'');if(q)check(q);});
Array.prototype.forEach.call(document.querySelectorAll('.hint-example'),function(el){el.addEventListener('click',function(){input.value=el.getAttribute('data-id');form.requestSubmit();});});
var params=new URLSearchParams(location.search);
var prefilled=params.get('username')||params.get('name')||params.get('q');
fetch('/api/username-check/eligibility',{cache:'no-store',credentials:'same-origin'})
  .then(function(r){return r.json();})
  .then(function(b){
    state=b;renderGate();
    if(prefilled){prefilled=prefilled.trim().replace(/^@/,'');if(prefilled){input.value=prefilled;
      if(state.isLoggedIn&&(state.isPremium||state.freeRemaining>0))check(prefilled);
    }}
  })
  .catch(function(){state={isLoggedIn:false,isPremium:false,freeLimit:2,freeRemaining:2};renderGate();});
input.focus();
})();
