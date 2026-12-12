(function(){
'use strict';
var FG=[['Gray',30,'#4f545c'],['Red',31,'#dc322f'],['Green',32,'#859900'],['Yellow',33,'#b58900'],['Blue',34,'#268bd2'],['Pink',35,'#d33682'],['Cyan',36,'#2aa198'],['White',37,'#ffffff']];
var BG=[['Dark',40,'#002b36'],['Orange',41,'#cb4b16'],['Slate',42,'#586e75'],['Gray',43,'#657b83'],['Light gray',44,'#839496'],['Indigo',45,'#6c71c4'],['Silver',46,'#93a1a1'],['Cream',47,'#fdf6e3']];
var state={fg:31,bg:null,bold:false,underline:false,rainbow:false};
var input=document.getElementById('ct-input'),preview=document.getElementById('ct-preview'),codeEl=document.getElementById('ct-code'),copyBtn=document.getElementById('ct-copy');
function swatches(el,list,key){
  var none=document.createElement('button');none.type='button';none.className='nt-swatch nt-swatch-none';none.textContent='✕';none.title='None';none.setAttribute('aria-pressed',state[key]===null?'true':'false');
  none.addEventListener('click',function(){state[key]=null;state.rainbow=false;render();});el.appendChild(none);
  list.forEach(function(c){var b=document.createElement('button');b.type='button';b.className='nt-swatch';b.style.background=c[2];b.title=c[0]+' ('+c[1]+')';b.setAttribute('aria-label',c[0]);b.setAttribute('aria-pressed',state[key]===c[1]?'true':'false');
    b.addEventListener('click',function(){state[key]=c[1];state.rainbow=false;render();});el.appendChild(b);});
}
function buildSwatches(){var f=document.getElementById('ct-fg'),b=document.getElementById('ct-bg');f.innerHTML='';b.innerHTML='';swatches(f,FG,'fg');swatches(b,BG,'bg');}
function esc(s){return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');}
function fgHex(code){var m=FG.filter(function(c){return c[1]===code;})[0];return m?m[2]:null;}
function bgHex(code){var m=BG.filter(function(c){return c[1]===code;})[0];return m?m[2]:null;}
function ansiBlock(){
  var text=input.value||'';
  if(state.rainbow){
    var codes=[31,33,32,36,34,35],i=0;
    var colored=text.split('').map(function(ch){if(ch===' '||ch==='\n')return ch;var c=codes[i++%codes.length];return '\u001b['+(state.bold?'1;':'')+c+'m'+ch;}).join('');
    return '```ansi\n'+colored+'\u001b[0m\n```';
  }
  var codes=[];if(state.bold)codes.push(1);if(state.underline)codes.push(4);if(state.fg)codes.push(state.fg);if(state.bg)codes.push(state.bg);
  if(!codes.length)return '```ansi\n'+text+'\n```';
  return '```ansi\n\u001b['+codes.join(';')+'m'+text+'\u001b[0m\n```';
}
function syncUrl(){
  var p=new URLSearchParams();
  if(input.value)p.set('text',input.value);
  p.set('fg',state.fg===null?'none':state.fg);
  if(state.bg!==null)p.set('bg',state.bg);
  if(state.bold)p.set('bold','1');
  if(state.underline)p.set('underline','1');
  if(state.rainbow)p.set('rainbow','1');
  history.replaceState(null,'','/tools/colored-text/?'+p.toString());
}
function render(){
  buildSwatches();
  syncUrl();
  document.getElementById('ct-bold').setAttribute('aria-pressed',state.bold?'true':'false');
  document.getElementById('ct-underline').setAttribute('aria-pressed',state.underline?'true':'false');
  var text=input.value||'Your text here';
  if(state.rainbow){
    var hexes=['#dc322f','#b58900','#859900','#2aa198','#268bd2','#d33682'],i=0;
    preview.innerHTML=text.split('').map(function(ch){if(ch===' '||ch==='\n')return esc(ch);return '<span style="color:'+hexes[i++%hexes.length]+'">'+esc(ch)+'</span>';}).join('');
    preview.style.background='';preview.style.fontWeight=state.bold?'700':'400';preview.style.textDecoration=state.underline?'underline':'none';
  }else{
    preview.textContent=text;
    preview.style.color=fgHex(state.fg)||'#dbdee1';
    preview.style.background=bgHex(state.bg)||'#2b2d31';
    preview.style.fontWeight=state.bold?'700':'400';
    preview.style.textDecoration=state.underline?'underline':'none';
  }
  codeEl.textContent=ansiBlock().replace(/\u001b/g,'␛');
}
input.addEventListener('input',render);
document.getElementById('ct-bold').addEventListener('click',function(){state.bold=!state.bold;render();});
document.getElementById('ct-underline').addEventListener('click',function(){state.underline=!state.underline;render();});
document.getElementById('ct-rainbow').addEventListener('click',function(){state.rainbow=true;render();});
document.getElementById('ct-reset').addEventListener('click',function(){state={fg:31,bg:null,bold:false,underline:false,rainbow:false};render();});
function copyBlock(){
  var block=ansiBlock();
  var done=function(){copyBtn.innerHTML='<i class="fa-solid fa-check" aria-hidden="true"></i> Copied!';setTimeout(function(){copyBtn.innerHTML='<i class="fa-solid fa-copy" aria-hidden="true"></i> Copy ANSI block';},1600);};
  var fallback=function(){
    var ta=document.createElement('textarea');ta.value=block;ta.style.position='fixed';ta.style.opacity='0';
    document.body.appendChild(ta);ta.select();
    var ok=false;try{ok=document.execCommand('copy');}catch(e){}
    document.body.removeChild(ta);
    if(ok)done();else copyBtn.textContent='Copy failed — try again';
  };
  if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(block).then(done).catch(fallback);}
  else fallback();
}
copyBtn.addEventListener('click',copyBlock);
// The code preview shows a visible placeholder for the invisible ESC
// character; if someone selects + copies the preview manually, swap in
// the real block so the ESC bytes survive.
codeEl.addEventListener('copy',function(e){
  e.preventDefault();
  if(e.clipboardData)e.clipboardData.setData('text/plain',ansiBlock());
});
codeEl.title='Click to copy';
codeEl.style.cursor='pointer';
codeEl.addEventListener('click',copyBlock);
var params=new URLSearchParams(location.search);
if(params.get('text')!==null)input.value=params.get('text');
var fgParam=params.get('fg');
if(fgParam==='none')state.fg=null;
else if(fgParam&&FG.some(function(c){return c[1]===Number(fgParam);}))state.fg=Number(fgParam);
var bgParam=params.get('bg');
if(bgParam&&BG.some(function(c){return c[1]===Number(bgParam);}))state.bg=Number(bgParam);
state.bold=params.get('bold')==='1';
state.underline=params.get('underline')==='1';
state.rainbow=params.get('rainbow')==='1';
render();
})();
