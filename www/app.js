(()=>{
const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)];
const audio=$('#audio');
const esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=s=>{if(!isFinite(s))return'0:00';s=Math.floor(s);return Math.floor(s/60)+':'+String(s%60).padStart(2,'0')};
let toastT;
function toast(m){const t=$('#toast');t.textContent=m;t.hidden=false;clearTimeout(toastT);toastT=setTimeout(()=>{t.hidden=true},2600)}

/* ---------- stocare locală (IndexedDB) pentru piese descărcate ---------- */
function openDB(){return new Promise((res,rej)=>{const r=indexedDB.open('freelife',1);r.onupgradeneeded=()=>r.result.createObjectStore('tracks',{keyPath:'id'});r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error)})}
const dbp=openDB();
async function tx(mode,fn){const db=await dbp;return new Promise((res,rej)=>{const t=db.transaction('tracks',mode);const rq=fn(t.objectStore('tracks'));t.oncomplete=()=>res(rq&&rq.result);t.onerror=()=>rej(t.error)})}
const dbAll=()=>tx('readonly',s=>s.getAll());
const dbPut=t=>tx('readwrite',s=>s.put(t));
const dbDel=id=>tx('readwrite',s=>s.delete(id));

/* ---------- stare ---------- */
const APP='FreeLife';
let view='search';
let saved=new Map(),libList=[];
let searchList=null,searchNote='';
let queue=[],order=[],pos=0,idx=-1,curURL=null,seeking=false;
let shuffle=localStorage.getItem('fl_shuffle')==='1';
let playlist=[];
try{playlist=JSON.parse(localStorage.getItem('fl_playlist')||'[]')}catch(_){playlist=[]}
const covers=new Map(),busy=new Set();

async function refreshSaved(){const all=await dbAll();saved=new Map(all.map(t=>[t.id,t]))}
function coverSrc(t){
  const s=saved.get(t.id);
  const b=t.coverBlob||(s&&s.coverBlob);
  if(b){if(!covers.has(t.id))covers.set(t.id,URL.createObjectURL(b));return covers.get(t.id)}
  return t.cover||'';
}

/* ---------- playlist (salvat în telefon) ---------- */
const inPl=id=>playlist.some(x=>x.id===id);
function savePl(){try{localStorage.setItem('fl_playlist',JSON.stringify(playlist))}catch(_){toast('Nu pot salva playlist-ul')}}
function togglePl(t){
  if(inPl(t.id)){
    playlist=playlist.filter(x=>x.id!==t.id);
    toast('Scoasă din playlist');
  }else{
    playlist.push({id:t.id,src:t.src||'',title:t.title,artist:t.artist||'',cover:t.cover||'',url:t.url||'',dl:t.dl||null});
    toast('Salvată în playlist');
  }
  savePl();refreshLists();
}

/* ---------- rețea ---------- */
async function getBlob(url){
  try{
    const r=await fetch(url);if(!r.ok)throw new Error('http');
    return await r.blob();
  }catch(e){
    const H=window.Capacitor&&window.Capacitor.Plugins&&window.Capacitor.Plugins.CapacitorHttp;
    if(!H)throw e;
    const r=await H.request({url,method:'GET',responseType:'blob'});
    if(r.status>=300)throw new Error('http');
    const bin=atob(r.data),arr=new Uint8Array(bin.length);
    for(let i=0;i<bin.length;i++)arr[i]=bin.charCodeAt(i);
    const h=r.headers||{};
    return new Blob([arr],{type:h['Content-Type']||h['content-type']||'audio/mpeg'});
  }
}

async function getJSON(url){
  try{
    const r=await fetch(url);
    if(!r.ok)throw new Error('http');
    return await r.json();
  }catch(e){
    const H=window.Capacitor&&window.Capacitor.Plugins&&window.Capacitor.Plugins.CapacitorHttp;
    if(!H)throw e;
    const r=await H.get({url});
    if(r.status>=300)throw new Error('http');
    return typeof r.data==='string'?JSON.parse(r.data):r.data;
  }
}
const https=u=>String(u||'').replace(/^http:\/\//i,'https://');

/* ---------- surse ---------- */
async function jamendo(q){
  const id=localStorage.getItem('fl_jamendo');
  if(!id)return[];
  const p=new URLSearchParams({client_id:id,format:'json',limit:'30',search:q,audioformat:'mp32',include:'musicinfo'});
  const j=await getJSON('https://api.jamendo.com/v3.0/tracks/?'+p);
  return(j.results||[]).map(t=>({id:'jm:'+t.id,src:'Jamendo',title:t.name,artist:t.artist_name,cover:t.image,url:t.audio,dl:t.audiodownload_allowed?t.audiodownload:null}));
}
async function audius(q){
  const p=new URLSearchParams({query:q,limit:'30',app_name:APP});
  const j=await getJSON('https://api.audius.co/v1/tracks/search?'+p);
  return(j.data||[]).filter(t=>t.is_streamable!==false).map(t=>{
    const a=t.artwork||{};
    return{id:'au:'+t.id,src:'Audius',title:t.title,artist:(t.user&&t.user.name)||'',cover:a['480x480']||a['150x150']||'',url:'https://api.audius.co/v1/tracks/'+encodeURIComponent(t.id)+'/stream?app_name='+APP,dl:null};
  });
}
async function openverse(q){
  const p=new URLSearchParams({q,page_size:'20'});
  const j=await getJSON('https://api.openverse.org/v1/audio/?'+p);
  return(j.results||[]).filter(t=>t&&t.url).map(t=>({
    id:'ov:'+t.id,src:'Openverse',title:t.title||'Fără titlu',artist:t.creator||'',
    cover:t.thumbnail?https(t.thumbnail):'',url:https(t.url),dl:https(t.url)
  }));
}
async function ccmixter(q){
  const p=new URLSearchParams({search:q,search_type:'any',f:'json',limit:'20'});
  const j=await getJSON('https://ccmixter.org/api/query?'+p);
  const list=Array.isArray(j)?j:[];
  const out=[];
  for(const t of list){
    const files=t.files||[];
    const f=files.find(x=>/mp3/i.test((x.file_format_info&&x.file_format_info['default-ext'])||x.file_name||''))||files[0];
    const u=f&&(f.download_url||f.url);
    if(!u)continue;
    out.push({id:'cc:'+(t.upload_id||u),src:'ccMixter',title:t.upload_name||'Fără titlu',artist:t.user_name||'',cover:'',url:https(u),dl:https(u)});
  }
  return out;
}
function mixAll(lists){
  const o=[],n=Math.max(0,...lists.map(l=>l.length));
  for(let i=0;i<n;i++)for(const l of lists)if(l[i])o.push(l[i]);
  const seen=new Set();
  return o.filter(t=>seen.has(t.id)?false:(seen.add(t.id),true));
}
async function doSearch(q){
  $('#results').innerHTML='<p class="hint">Se caută…</p>';
  const hasKey=!!localStorage.getItem('fl_jamendo');
  const srcs=[['Jamendo',jamendo],['Audius',audius],['Openverse',openverse],['ccMixter',ccmixter]];
  const res=await Promise.allSettled(srcs.map(x=>x[1](q)));
  const lists=res.map(r=>r.status==='fulfilled'?r.value:[]);
  searchList=mixAll(lists);
  const notes=[];
  if(!hasKey)notes.push('Adaugă Client ID Jamendo în Setări ca să apară și piesele din Jamendo.');
  res.forEach((r,k)=>{
    if(r.status==='rejected'&&(srcs[k][0]!=='Jamendo'||hasKey))notes.push(srcs[k][0]+' nu a răspuns.');
  });
  searchNote=notes.join(' ');
  renderSearch();
}

/* ---------- afișare ---------- */
function row(t,i,kind){
  const on=queue[idx]&&queue[idx].id===t.id;
  const liked=inPl(t.id);
  const heart='<button class="ib'+(liked?' on':'')+'" data-a="pl" data-i="'+i+'">'+(liked?'♥':'♡')+'</button>';
  const dlb=t.dl?'<button class="ib" data-a="dl" data-i="'+i+'">'+(busy.has(t.id)?'…':saved.has(t.id)?'✓':'↓')+'</button>':'';
  const del='<button class="ib" data-a="del" data-i="'+i+'">✕</button>';
  const act=kind==='lib'?heart+del:heart+dlb;
  const sub=(t.artist||'')+(t.src?' · '+t.src:'')+(t.src&&saved.has(t.id)?' · offline':'');
  return '<div class="row'+(on?' on':'')+'" data-a="open" data-i="'+i+'">'
    +'<img class="cv" src="'+esc(coverSrc(t))+'" alt="" onerror="this.style.visibility=\'hidden\'">'
    +'<div class="meta"><div class="tt">'+esc(t.title)+'</div><div class="ar">'+esc(sub)+'</div></div>'+act+'</div>';
}
function renderSearch(){
  if(!searchList)return;
  const note=searchNote?'<div class="note">'+esc(searchNote)+'</div>':'';
  const body=searchList.length?searchList.map((t,i)=>row(t,i,'track')).join(''):'<p class="hint">Nimic găsit.</p>';
  $('#results').innerHTML=note+body;
}
function renderPl(){
  $('#plcount').textContent=playlist.length+' piese în playlist';
  $('#pl').innerHTML=playlist.length?playlist.map((t,i)=>row(t,i,'pl')).join(''):'<p class="hint">Playlist-ul e gol. Apasă ♡ lângă o piesă ca să o salvezi aici.</p>';
}
function drawLib(){
  $('#libcount').textContent=libList.length+' piese offline';
  $('#lib').innerHTML=libList.length?libList.map((t,i)=>row(t,i,'lib')).join(''):'<p class="hint">Nimic descărcat încă. Descarcă din Caută sau adaugă fișiere de pe telefon.</p>';
}
async function loadLib(){
  await refreshSaved();
  libList=[...saved.values()].sort((a,b)=>b.added-a.added);
  drawLib();
}
function refreshLists(){
  if(view==='search')renderSearch();
  else if(view==='pl')renderPl();
  else if(view==='lib')drawLib();
}

/* ---------- descărcare / ștergere ---------- */
async function download(t){
  if(busy.has(t.id))return;
  if(saved.has(t.id)){toast('Deja descărcată');return}
  if(!t.dl){toast('Descărcarea nu e permisă');return}
  busy.add(t.id);refreshLists();
  try{
    const blob=await getBlob(t.dl);
    let coverBlob=null;
    try{if(t.cover)coverBlob=await getBlob(t.cover)}catch(_){}
    await dbPut({id:t.id,src:t.src||'',title:t.title,artist:t.artist||'',cover:t.cover||'',coverBlob,blob,added:Date.now()});
    await refreshSaved();
    toast('Descărcat: '+t.title);
  }catch(e){toast('Descărcarea a eșuat')}
  busy.delete(t.id);refreshLists();
}
async function delTrack(t){
  await dbDel(t.id);
  if(covers.has(t.id)){URL.revokeObjectURL(covers.get(t.id));covers.delete(t.id)}
  await loadLib();
}

/* ---------- ordine de redare: în ordine sau la întâmplare ---------- */
function shuffled(n,first){
  const a=[...Array(n).keys()];
  for(let i=n-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]]}
  if(first>=0){const p=a.indexOf(first);[a[0],a[p]]=[a[p],a[0]]}
  return a;
}
function buildOrder(start){
  const n=queue.length;
  if(shuffle){order=shuffled(n,start);pos=0}
  else{order=[...Array(n).keys()];pos=start}
}
function updateShuffleBtn(){$('#shuf').classList.toggle('on',shuffle)}
function setShuffle(v){
  shuffle=v;
  localStorage.setItem('fl_shuffle',v?'1':'0');
  updateShuffleBtn();
  if(queue.length&&idx>=0)buildOrder(idx);
}

/* ---------- player ---------- */
function playList(list,i){
  if(!list.length)return;
  queue=list.slice();
  buildOrder(i);
  idx=order[pos];
  loadCur();
}
function loadCur(){
  const t=queue[idx];if(!t)return;
  if(curURL){URL.revokeObjectURL(curURL);curURL=null}
  const s=saved.get(t.id)||(t.blob?t:null);
  if(s&&s.blob){curURL=URL.createObjectURL(s.blob);audio.src=curURL}
  else if(t.url){audio.src=t.url}
  else{toast('Piesa nu e disponibilă acum');return}
  audio.play().catch(()=>{});
  showPlayer(t);refreshLists();
}
function showPlayer(t){
  $('#player').hidden=false;
  $('#pt').textContent=t.title;
  $('#pa').textContent=t.artist||'';
  const c=coverSrc(t);$('#pc').src=c;$('#pc').style.visibility=c?'visible':'hidden';
  if('mediaSession' in navigator){
    navigator.mediaSession.metadata=new MediaMetadata({title:t.title,artist:t.artist||'',artwork:/^http/.test(c)?[{src:c}]:[]});
  }
}
function next(){
  if(!queue.length)return;
  pos++;
  if(pos>=order.length){
    if(shuffle){
      const last=order[order.length-1];
      order=shuffled(queue.length,-1);
      if(order.length>1&&order[0]===last){[order[0],order[1]]=[order[1],order[0]]}
    }
    pos=0;
  }
  idx=order[pos];loadCur();
}
function prev(){
  if(!queue.length)return;
  if(audio.currentTime>3){audio.currentTime=0;return}
  pos=(pos-1+order.length)%order.length;
  idx=order[pos];loadCur();
}
$('#next').onclick=next;$('#prev').onclick=prev;
$('#pp').onclick=()=>{if(!audio.src)return;audio.paused?audio.play():audio.pause()};
$('#shuf').onclick=()=>{setShuffle(!shuffle);toast(shuffle?'Mod: la întâmplare':'Mod: în ordine')};
audio.onplay=()=>{$('#pp').textContent='⏸'};
audio.onpause=()=>{$('#pp').textContent='▶'};
audio.onended=next;
audio.onerror=()=>{if(audio.src)toast('Nu pot reda piesa')};
audio.ontimeupdate=()=>{
  if(!seeking&&audio.duration)$('#sk').value=audio.currentTime/audio.duration*1000;
  $('#tc').textContent=fmt(audio.currentTime);$('#td').textContent=fmt(audio.duration);
};
$('#sk').oninput=()=>{seeking=true;if(audio.duration)$('#tc').textContent=fmt($('#sk').value/1000*audio.duration)};
$('#sk').onchange=()=>{if(audio.duration)audio.currentTime=$('#sk').value/1000*audio.duration;seeking=false};
if('mediaSession' in navigator){
  const m=navigator.mediaSession;
  m.setActionHandler('play',()=>audio.play());
  m.setActionHandler('pause',()=>audio.pause());
  m.setActionHandler('previoustrack',prev);
  m.setActionHandler('nexttrack',next);
}

/* ---------- evenimente UI ---------- */
function bindList(box,getList){
  box.addEventListener('click',e=>{
    const b=e.target.closest('[data-a]');if(!b)return;
    const list=getList(),i=+b.dataset.i,t=list[i];if(!t)return;
    const a=b.dataset.a;
    if(a==='pl')togglePl(t);
    else if(a==='dl')download(t);
    else if(a==='del'){if(confirm('Ștergi „'+t.title+'” de pe telefon?'))delTrack(t)}
    else playList(list,i);
  });
}
bindList($('#results'),()=>searchList||[]);
bindList($('#pl'),()=>playlist);
bindList($('#lib'),()=>libList);

$('#plplay').onclick=()=>{
  if(!playlist.length){toast('Playlist-ul e gol');return}
  setShuffle(false);playList(playlist,0);
};
$('#plshuf').onclick=()=>{
  if(!playlist.length){toast('Playlist-ul e gol');return}
  setShuffle(true);playList(playlist,Math.floor(Math.random()*playlist.length));
};
$('#sf').onsubmit=e=>{e.preventDefault();const q=$('#q').value.trim();if(q)doSearch(q);$('#q').blur()};
function setView(v){
  view=v;
  ['search','pl','lib','set'].forEach(k=>{$('#v-'+k).hidden=k!==v});
  $$('nav button').forEach(b=>b.classList.toggle('on',b.dataset.v===v));
  if(v==='lib')loadLib();
  else refreshLists();
}
$$('nav button').forEach(b=>b.onclick=()=>setView(b.dataset.v));
$('#file').onchange=async e=>{
  const files=[...e.target.files];let n=0;
  for(const f of files){
    await dbPut({id:'local:'+f.name+':'+f.size,src:'',title:f.name.replace(/\.[^.]+$/,''),artist:'Pe telefon',cover:'',blob:f,added:Date.now()});
    n++;
  }
  e.target.value='';
  if(n)toast('Adăugate: '+n);
  loadLib();
};
$('#jm').value=localStorage.getItem('fl_jamendo')||'';
$('#jmsave').onclick=()=>{localStorage.setItem('fl_jamendo',$('#jm').value.trim());toast('Salvat')};
function net(){$('#offline').hidden=navigator.onLine}
addEventListener('online',net);addEventListener('offline',net);net();

updateShuffleBtn();
refreshSaved().then(()=>{
  if(!navigator.onLine)setView(playlist.length?'pl':'lib');
});
})();
