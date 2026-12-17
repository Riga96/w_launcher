// Local images are stored separately from localStorage in IndexedDB.
let dbPromise;
function db() {
  if (!dbPromise) dbPromise = new Promise((resolve,reject) => {
    const req = indexedDB.open('webtoon_local_covers',1);
    req.onupgradeneeded = () => req.result.createObjectStore('images');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }).catch(e => { dbPromise = null; throw e; });
  return dbPromise;
}
async function transaction(mode, action) {
  const database = await db();
  return new Promise((resolve,reject) => {
    const tx = database.transaction('images',mode);
    const req = action(tx.objectStore('images'));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = tx.onabort = () => reject(tx.error || Error('Image storage failed'));
  });
}
export const getImage = key => transaction('readonly',s=>s.get(key));
export const putImage = (key,blob) => transaction('readwrite',s=>s.put(blob,key));
export const deleteImage = key => transaction('readwrite',s=>s.delete(key));
export const imageKey = () => 'cover-'+(globalThis.crypto?.randomUUID?.() || Date.now()+'-'+Math.random().toString(36).slice(2));
export async function compressImage(file) {
  if (!file || file.size > 30*1024*1024) throw Error('Invalid image size');
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    await new Promise((resolve,reject)=>{image.onload=resolve;image.onerror=reject;image.src=url;});
    const scale = Math.min(1,480/image.naturalWidth,640/image.naturalHeight);
    const canvas = document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));
    canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='#ffffff';ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(image,0,0,canvas.width,canvas.height);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',0.82));
    if (!blob || blob.size>500000) throw Error('Compression failed');
    return blob;
  } finally { URL.revokeObjectURL(url); }
}
export function blobToData(blob) {
  return new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=()=>reject(r.error);r.readAsDataURL(blob);});
}
export function dataToBlob(value) {
  if(typeof value!=='string'||!/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(value)||value.length>700000) throw Error('Invalid backup image');
  const raw=atob(value.split(',')[1]);
  return new Blob([Uint8Array.from(raw,c=>c.charCodeAt(0))],{type:'image/jpeg'});
}
