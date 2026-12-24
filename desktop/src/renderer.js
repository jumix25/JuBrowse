const $=id=>document.getElementById(id);let s={},bg='',active='home',gameCleanup=null;
function notify(t){const el=$('game');const p=document.createElement('p');p.className='notice';p.textContent=t;el.prepend(p)}
function apply(){document.body.classList.toggle('light',s.theme==='light');document.body.classList.toggle('sandbox-on',!!s.sandbox);document.body.style.setProperty('--wallpaper',bg?'url('+JSON.stringify('file:///'+bg.replace(/\\/g,'/'))+')':'none');$('sandbox-mode').checked=!!s.sandbox}
async function autosave(){s.theme=$('theme').value;s.homelabHost=$('host').value.trim();s.sandbox=$('sandbox-mode').checked;s=await window.ju.writeSettings(s);apply()}
function render(){const defaults=[{title:'Google',url:'https://google.com'},{title:'YouTube',url:'https://youtube.com'},{title:'Home Assistant',url:'homelab:8123'},{title:'Jellyfin',url:'homelab:8096'}];$('shortcuts').replaceChildren();[...defaults,...(Array.isArray(s.shortcuts)?s.shortcuts:[])].forEach((item,i)=>{const title=item.title||item[0],url=item.url||item[1],b=document.createElement('button');b.className='shortcut';const strong=document.createElement('b');strong.textContent=title;const small=document.createElement('small');small.textContent=url;b.append(strong,small);b.onclick=()=>openWeb(url);if(i>=defaults.length){const del=document.createElement('span');del.className='delete';del.textContent='×';del.title='Shortcut löschen';del.onclick=e=>{e.stopPropagation();s.shortcuts.splice(i-defaults.length,1);persist().then(render)};b.append(del)}$('shortcuts').append(b)})}
async function persist(){s=await window.ju.writeSettings(s);return s}
async function openWeb(v,sandbox=false){try{v=String(v||'').trim();if(!v)return;if(!/^[a-z][a-z0-9+.-]*:/i.test(v))v=(!/\s/.test(v)&&v.includes('.'))?'https://'+v:'https://www.google.com/search?q='+encodeURIComponent(v);await (sandbox?window.ju.openSandbox(v):window.ju.openWeb(v))}catch(e){notify(e.message||'Website konnte nicht geöffnet werden.')}}
$('go').onclick=()=>openWeb($('address').value);$('address').onkeydown=e=>{if(e.key==='Enter')openWeb(e.target.value)};
$('open-settings').onclick=()=>{$('theme').value=s.theme||'dark';$('host').value=s.homelabHost||'';$('sandbox-mode').checked=!!s.sandbox;$('settings').showModal()};
$('close').onclick=()=>$('settings').close();
$('theme').onchange=autosave;$('host').onchange=autosave;$('sandbox-mode').onchange=autosave;
$('background').onclick=async()=>{try{bg=await window.ju.chooseBackground()||bg;s.background=bg;await persist();apply()}catch(e){notify(e.message)}};
$('add').onclick=async()=>{const title=prompt('Name des Shortcuts:');if(!title?.trim())return;const url=prompt('URL oder homelab:PORT:');if(!url?.trim())return;s.shortcuts=Array.isArray(s.shortcuts)?s.shortcuts:[];s.shortcuts.push({title:title.trim(),url:url.trim()});await persist();render()};
window.ju.onTabs((items,current)=>{active=current;$('tabs').replaceChildren();items.forEach(t=>{const b=document.createElement('button');b.className='tab'+(t.id===current?' active':'');b.textContent=t.id==='home'?'⌂ Startseite':(t.title||t.url).slice(0,24);b.title=t.url||'Startseite';b.onclick=()=>window.ju.activateTab(t.id);if(t.id!=='home'){const x=document.createElement('span');x.textContent=' ×';x.onclick=e=>{e.stopPropagation();window.ju.closeTab(t.id)};b.append(x)}$('tabs').append(b)});$('start').style.display=current==='home'?'block':'none';$('address').value=current==='home'?'':(items.find(t=>t.id===current)?.url||'')});
document.querySelectorAll('[data-game]').forEach(b=>b.onclick=()=>{if(gameCleanup)gameCleanup();const g=b.dataset.game;if(g==='ttt')ticTacToe();else if(g==='2048')game2048();else snake()});
function ticTacToe(){const board=Array(16).fill(''),wrap=document.createElement('div'),status=document.createElement('p');wrap.className='ttt';status.textContent='X ist dran';$('game').replaceChildren(status,wrap);let turn='X',done=false;const wins=[];for(let r=0;r<4;r++)wins.push([0,1,2,3].map(c=>r*4+c));for(let c=0;c<4;c++)wins.push([0,1,2,3].map(r=>r*4+c));wins.push([0,5,10,15],[3,6,9,12]);for(let i=0;i<16;i++){const c=document.createElement('button');c.className='cell';c.onclick=()=>{if(done||board[i])return;board[i]=turn;c.textContent=turn;c.classList.add(turn==='X'?'x':'o');if(wins.some(w=>w.every(j=>board[j]===turn))){status.textContent=turn+' gewinnt!';done=true}else if(board.every(Boolean)){status.textContent='Unentschieden';done=true}else{turn=turn==='X'?'O':'X';status.textContent=turn+' ist dran'}};wrap.append(c)}const reset=document.createElement('button');reset.textContent='Neu starten';reset.onclick=ticTacToe;$('game').append(reset)}
function game2048(){let board,score=0;const wrap=document.createElement('div'),grid=document.createElement('div'),info=document.createElement('p'),reset=document.createElement('button');wrap.className='game2048';grid.className='board2048';reset.textContent='Neu starten';function spawn(){const empty=[];board.forEach((v,i)=>{if(!v)empty.push(i)});if(empty.length){const i=empty[Math.floor(Math.random()*empty.length)];board[i]=Math.random()<.9?2:4}}function draw(){grid.replaceChildren();board.forEach(v=>{const c=document.createElement('div');c.className='tile v'+(v||0);c.textContent=v||'';grid.append(c)});info.textContent='Punkte: '+score+' · Mit Pfeiltasten oder WASD spielen'}function init(){board=Array(16).fill(0);score=0;spawn();spawn();draw()}function move(dir){let moved=false;for(let line=0;line<4;line++){let ids=Array.from({length:4},(_,j)=>dir==='left'?line*4+j:dir==='right'?line*4+3-j:dir==='up'?j*4+line:(3-j)*4+line);let vals=ids.map(i=>board[i]).filter(Boolean),out=[];for(let j=0;j<vals.length;j++){if(vals[j]===vals[j+1]){out.push(vals[j]*2);score+=vals[j]*2;j++}else out.push(vals[j])}while(out.length<4)out.push(0);ids.forEach((id,j)=>{if(board[id]!==out[j])moved=true;board[id]=out[j]})}if(moved){spawn();draw()}}function key(e){const k=e.key.toLowerCase(),d={'arrowleft':'left','a':'left','arrowright':'right','d':'right','arrowup':'up','w':'up','arrowdown':'down','s':'down'}[k];if(d){e.preventDefault();move(d)}}window.addEventListener('keydown',key);reset.onclick=init;wrap.append(info,grid,reset);$('game').replaceChildren(wrap);gameCleanup=()=>window.removeEventListener('keydown',key);init()}
function snake(){const c=document.createElement('p');c.textContent='Snake ist noch nicht spielbar und wird später ergänzt.';$('game').replaceChildren(c)}
(async()=>{s=await window.ju.readSettings();bg=s.background||'';$('theme').value=s.theme||'dark';$('host').value=s.homelabHost||'';apply();render()})();
/* ---------- JuAcc ---------- */
(function(){
  const open = document.getElementById('juacc-open');
  const share = document.getElementById('juacc-share');
  const label = document.getElementById('juacc-name');
  if (!open || !window.ju || !window.ju.openJuacc) return;

  open.onclick = () => window.ju.openJuacc();
  share.onclick = () => window.ju.shareTab();
  share.disabled = true;

  window.ju.onJuacc(state => {
    open.classList.toggle('on', !!state.signedIn);
    label.textContent = state.signedIn ? (state.displayName || 'JuAcc') : 'Anmelden';
    open.title = state.signedIn
      ? 'JuAcc · ' + state.devices + ' weiteres Gerät/weitere Geräte'
      : 'Bei JuAcc anmelden';
    share.disabled = !state.signedIn;
  });
})();
