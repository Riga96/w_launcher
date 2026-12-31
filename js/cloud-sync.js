// Authenticated, opt-in cloud sync. Local bookmarks remain usable offline.
import { getImage, putImage } from './local-covers.js?v=2.3.0';
const BASE='https://agseiawuakczmmnrttug.supabase.co';
const KEY='sb_publishable_X64cffOEL4tX77yNw0dmSg_Fi92BTEW';
const AUTH='webtoon_cloud_auth_v1', STATE='webtoon_cloud_state_v1';
const read=k=>{try{return JSON.parse(localStorage.getItem(k)||'null')}catch{return null}};
const write=(k,v)=>localStorage.setItem(k,JSON.stringify(v));
const clone=x=>JSON.parse(JSON.stringify(x));
function canonical(x){if(Array.isArray(x))return x.map(canonical);if(x&&typeof x==='object')return Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])]));return x;}
const same=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
const byId=arr=>new Map(arr.map(b=>[String(b.id),b]));
// Apply local changes relative to the previous synced snapshot to the latest cloud state.
export function mergeSnapshots(base,local,remote) {
  const before=byId(base.bookmarks), now=byId(local.bookmarks), out=byId(remote.bookmarks);
  for(const [id,b] of before) if(!now.has(id)) out.delete(id);
  for(const [id,b] of now) {
    const old=before.get(id);
    if(!old) {out.set(id,b);continue;}
    if(same(old,b)) continue;
    const current=out.get(id);
    if(!current) {out.set(id,b);continue;}
    const next={...current};
    for(const k of new Set([...Object.keys(old),...Object.keys(b)])) {
      if(!same(old[k],b[k])) {if(k in b)next[k]=b[k];else delete next[k];}
    }
    // The URL and local image key form one logical field.
    if(!same(old.coverImageKey,b.coverImageKey)||!same(old.coverUrl,b.coverUrl)) {
      next.coverImageKey=b.coverImageKey||'';next.coverUrl=b.coverUrl||'';
    }
    out.set(id,next);
  }
  return {bookmarks:[...out.values()].sort((a,b)=>String(b.updatedAt||'').localeCompare(String(a.updatedAt||''))),site_url:local.site_url!==base.site_url?local.site_url:remote.site_url};
}
const empty=()=>({bookmarks:[],site_url:''});
function normalized(s) {return {bookmarks:s?.bookmarks||[],site_url:s?.site_url||''};}
function firstMerge(local,remote) {
  // Match identical work IDs and preserve existing cloud records on initial secondary-device login.
  const work=b=>String(b.category||'webtoons').replace(/s$/,'')+':'+String(b.workId||b.id);
  const existing=new Set(remote.bookmarks.map(work));
  const extra=local.bookmarks.filter(b=>!existing.has(work(b)));
  // Keep cloud duplicates on a new device; the original device should sync first.
  return {bookmarks:[...remote.bookmarks,...extra],site_url:remote.site_url||local.site_url};
}
let auth=read(AUTH), running=false, timer, pending=false, refreshPromise=null, bridge;
const el=id=>document.getElementById(id);
const owner=()=>auth?.user?.id;
function status(msg) {el('cloudStatus').textContent=msg;}
function showAccount() {
  const signed=!!owner();
  el('cloudLoginForm').hidden=signed;
  el('cloudAccount').hidden=!signed;
  el('cloudEmailLabel').textContent=signed?(auth.user.email||'로그인됨'):'';
}
async function jsonRequest(path,options={},token='') {
  const res=await fetch(BASE+path,{...options,cache:'no-store',headers:{apikey:KEY,...(token?{Authorization:'Bearer '+token}:{}),...(options.headers||{})}});
  if(!res.ok) {
    let detail;try{detail=await res.json()}catch{}
    const err=new Error(detail?.msg||detail?.message||detail?.error_description||('HTTP '+res.status));
    err.status=res.status;throw err;
  }
  return res;
}
function setAuth(session) {
  auth={...session,expires_at:session.expires_at||Math.floor(Date.now()/1000)+(session.expires_in||3600)};
  write(AUTH,auth);
  showAccount();
}
async function token() {
  if(!auth?.refresh_token)throw Error('로그인이 필요합니다.');
  if(auth.expires_at>Date.now()/1000+90)return auth.access_token;
  if(!refreshPromise)refreshPromise=(async()=>{
    const response=await jsonRequest('/auth/v1/token?grant_type=refresh_token',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({refresh_token:auth.refresh_token})});
    setAuth(await response.json());return auth.access_token;
  })().finally(()=>{refreshPromise=null});
  return refreshPromise;
}
async function api(path,options={}) {return jsonRequest(path,options,await token());}
const table='/rest/v1/webtoon_libraries';
const pathFor=key=>'/storage/v1/object/webtoon-covers/'+encodeURIComponent(owner())+'/'+encodeURIComponent(key);
async function remoteRead() {
  const res=await api(table+'?user_id=eq.'+encodeURIComponent(owner())+'&select=revision,bookmarks,site_url');
  const rows=await res.json();return rows[0]||null;
}
async function remoteWrite(remote,snapshot) {
  const id=owner(),body={...snapshot,revision:(remote?.revision||0)+1};
  const options={headers:{'Content-Type':'application/json',Prefer:'return=representation'},body:JSON.stringify(remote?body:{...body,user_id:id})};
  try {
    const res=await api(remote?table+'?user_id=eq.'+encodeURIComponent(id)+'&revision=eq.'+remote.revision:table,{...options,method:remote?'PATCH':'POST'});
    const rows=await res.json();return rows.length>0;
  }catch(e){if(e.status===409)return false;throw e;}
}
async function transferImages(remote,merged) {
  const have=new Set(remote.bookmarks.map(x=>x.coverImageKey).filter(Boolean));
  for(const key of new Set(merged.bookmarks.map(x=>x.coverImageKey).filter(Boolean))) {
    const blob=await getImage(key);
    if(have.has(key)){
      if(!blob){const res=await api(pathFor(key).replace('/object/','/object/authenticated/'));await putImage(key,await res.blob());}
    }else{
      if(!blob)throw Error('기기에 표지 파일이 없습니다. 기존 데이터는 유지됩니다.');
      await api(pathFor(key),{method:'POST',headers:{'Content-Type':'image/jpeg','x-upsert':'true'},body:blob});
    }
  }
}
function capture(){return clone(bridge.snapshot());}
export function scheduleCloudSync(delay=800) {
  if(!owner())return;
  clearTimeout(timer);timer=setTimeout(sync,delay);
}
async function sync() {
  if(!owner())return;
  if(running){pending=true;return;}
  const saved=read(STATE);
  if(saved?.owner&&saved.owner!==owner()){status('다른 계정의 기기 데이터입니다. 기존 계정으로 로그인해주세요.');return;}
  running=true;pending=false;status('동기화 중…');
  try {
    for(let attempt=0;attempt<4;attempt++){
      const local=capture(),remote=await remoteRead(),cloud=normalized(remote);
      const merged=saved?.base?mergeSnapshots(saved.base,local,cloud):firstMerge(local,cloud);
      await transferImages(cloud,merged);
      if(!remote||!same(merged,cloud)){
        if(!await remoteWrite(remote,merged))continue;
      }
      // Do not overwrite edits made while the network request was running.
      const latest=capture(),result=mergeSnapshots(local,latest,merged);
      // Persist local state before acknowledging the synced baseline.
      if(!same(result,latest))bridge.apply(result);write(STATE,{owner:owner(),base:merged});
      status('동기화 완료 · '+new Date().toLocaleTimeString('ko-KR',{hour:'2-digit',minute:'2-digit'}));
      if(!same(result,merged))pending=true;
      return;
    }
    throw Error('다른 기기에서 변경 중입니다. 잠시 후 다시 시도합니다.');
  }catch(e){
    console.warn('Cloud sync:',e.message);
    status('동기화 대기 · '+(e.status===404||/schema cache/i.test(e.message)?'Supabase SQL 설정을 확인해주세요.':e.message)+' (기기 저장 유지)');
  }finally{running=false;if(pending)scheduleCloudSync(1000);}
}
async function login(e) {
  e.preventDefault();if(running)return;
  const btn=el('cloudLoginButton');btn.disabled=true;status('로그인 중…');
  try{
    const res=await jsonRequest('/auth/v1/token?grant_type=password',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:el('cloudEmail').value.trim(),password:el('cloudPassword').value})});
    const session=await res.json(),saved=read(STATE);
    if(saved?.owner&&saved.owner!==session.user?.id)throw Error('이 기기는 기존 계정으로만 동기화할 수 있습니다.');
    if(!saved?.owner)write(STATE,{owner:session.user.id,base:null});
    setAuth(session);el('cloudPassword').value='';
    await sync();
  }catch(e){status('로그인 실패 · '+e.message);}
  finally{btn.disabled=false;}
}
export function initCloudSync(adapter) {
  bridge=adapter;showAccount();
  el('cloudLoginForm').addEventListener('submit',login);
  el('cloudSyncNow').addEventListener('click',()=>scheduleCloudSync(0));
  el('cloudLogout').addEventListener('click',()=>{
    if(running){status('동기화가 끝난 뒤 로그아웃해주세요.');return;}
    clearTimeout(timer);auth=null;localStorage.removeItem(AUTH);showAccount();status('로그아웃됨 · 기기에 저장된 목록 유지');
  });
  window.addEventListener('online',()=>scheduleCloudSync(0));
  window.addEventListener('focus',()=>scheduleCloudSync(0));
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)scheduleCloudSync(0);});
  setInterval(()=>{if(!document.hidden&&navigator.onLine)scheduleCloudSync(0);},30000);
  if(owner())scheduleCloudSync(0);
}
