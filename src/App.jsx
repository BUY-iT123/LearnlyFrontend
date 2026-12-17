import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ProtectedPdfReader from './ProtectedPdfReader';

const money = (kobo) => `₦${(Number(kobo || 0) / 100).toLocaleString('en-NG')}`;
const cx = (...classes) => classes.filter(Boolean).join(' ');
const apiBase = (process.env.REACT_APP_API_URL || '').replace(/\/$/, '');
const apiUrl = (path) => `${apiBase}${path}`;
const deviceIdKey = 'learnly-device-id';
let memoryDeviceId = '';
function getDeviceId() {
  try {
    const saved = localStorage.getItem(deviceIdKey);
    if (saved) return saved;
    const value = window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
    localStorage.setItem(deviceIdKey,value);
    return value;
  } catch {
    if (!memoryDeviceId) memoryDeviceId = window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    return memoryDeviceId;
  }
}
function notifySessionReplacement(data) {
  if (data?.error === 'SESSION_REPLACED') window.dispatchEvent(new Event('learnly-session-replaced'));
}

async function request(path, options = {}) {
  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  const response = await fetch(apiUrl(path), {
    credentials: 'include',
    ...options,
    headers: { ...(isFormData ? {} : { 'Content-Type': 'application/json' }), 'X-Device-Id':getDeviceId(), ...(options.headers || {}) },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    notifySessionReplacement(data);
    throw Object.assign(new Error(data.message || ''), { status: response.status, data, code:data.error });
  }
  return data;
}

function offlineLockKey(userId) { return `learnly-offline-lock:${userId}`; }
function offlineReadyKey(userId) { return `learnly-offline-ready:${userId}`; }
function offlineReconnectError() { return Object.assign(new Error('Connect to the internet to keep reading.'),{ code:'OFFLINE_RECONNECT' }); }
function openBookCache() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) return reject(new Error('This browser cannot save books inside Learnly.'));
    const request = indexedDB.open('learnly-reader', 3);
    request.onupgradeneeded = event => {
      const db = request.result;
      if (!db.objectStoreNames.contains('pages')) db.createObjectStore('pages', { keyPath:'key' });
      else if (event.oldVersion < 2) request.transaction.objectStore('pages').clear();
      if (!db.objectStoreNames.contains('book_keys')) db.createObjectStore('book_keys', { keyPath:'book_id' });
      if (!db.objectStoreNames.contains('pdfs')) db.createObjectStore('pdfs', { keyPath:'book_id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Could not open Learnly book storage.'));
  });
}
async function saveOfflineBookPdf(bookId, blob, keyRecord) {
  const db = await openBookCache();
  await new Promise((resolve, reject) => {
    const tx = db.transaction('pdfs', 'readwrite');
    tx.objectStore('pdfs').put({ book_id:bookId, encrypted_blob:blob, saved_at:Date.now(), offline_expires_at:keyRecord?.offline_expires_at || null, server_confirmed_at:keyRecord?.server_now || null });
    tx.oncomplete = resolve; tx.onerror = () => reject(tx.error || new Error('Could not save the protected PDF on this device.'));
  });
  db.close();
}
async function readOfflineBookPdf(bookId) {
  const db = await openBookCache();
  const record = await new Promise((resolve, reject) => {
    const request = db.transaction('pdfs','readonly').objectStore('pdfs').get(bookId);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error || new Error('Could not read the protected PDF on this device.'));
  });
  db.close(); return record;
}
async function saveBookPages(bookId, records, keyRecord) {
  const db = await openBookCache();
  await new Promise((resolve, reject) => {
    const tx = db.transaction('pages', 'readwrite');
    const store = tx.objectStore('pages');
    records.forEach(item => store.put({ key:`${bookId}:${item.page_number}`, book_id:bookId, page_number:item.page_number, blob:item.blob, offline_expires_at:keyRecord?.offline_expires_at || null, server_confirmed_at:keyRecord?.server_now || null }));
    tx.oncomplete = resolve; tx.onerror = () => reject(tx.error || new Error('Could not save encrypted book pages.'));
  });
  db.close();
}
async function readBookPages(bookId) {
  const db = await openBookCache();
  const records = await new Promise((resolve, reject) => {
    const tx = db.transaction('pages', 'readonly');
    const request = tx.objectStore('pages').getAll();
    request.onsuccess = () => resolve(request.result.filter(item => item.book_id === bookId).sort((a,b) => a.page_number-b.page_number));
    request.onerror = () => reject(request.error || new Error('Could not read saved book pages.'));
  });
  db.close(); return records;
}
async function readBookPage(bookId, pageNumber) {
  const db = await openBookCache();
  const record = await new Promise((resolve, reject) => {
    const request = db.transaction('pages','readonly').objectStore('pages').get(`${bookId}:${pageNumber}`);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error || new Error('Could not read this saved page.'));
  });
  db.close(); return record;
}
async function saveOfflineBookKey(bookId, record) {
  const now=Date.now();
  const db = await openBookCache();
  await new Promise((resolve, reject) => {
    const tx=db.transaction('book_keys','readwrite');
    tx.objectStore('book_keys').put({ ...record, book_id:bookId, device_saved_at:now, last_clock_seen:now, server_confirmed_at:record.server_now });
    tx.oncomplete=resolve; tx.onerror=()=>reject(tx.error || new Error('Could not save the protected book key.'));
  });
  db.close();
}
async function readOfflineBookKey(bookId) {
  const db=await openBookCache();
  const record=await new Promise((resolve,reject)=>{
    const request=db.transaction('book_keys','readonly').objectStore('book_keys').get(bookId);
    request.onsuccess=()=>resolve(request.result || null);
    request.onerror=()=>reject(request.error || new Error('Could not read the protected book key.'));
  });
  db.close(); return record;
}
async function saveOfflineBookClock(bookId, timestamp) {
  const db=await openBookCache();
  await new Promise((resolve,reject)=>{
    const tx=db.transaction('book_keys','readwrite'), store=tx.objectStore('book_keys');
    const get=store.get(bookId);
    get.onsuccess=()=>{if(!get.result){reject(new Error('Saved book expiry was lost.'));return;}store.put({ ...get.result,last_clock_seen:timestamp });};
    get.onerror=()=>reject(get.error || new Error('Could not save the offline time check.'));
    tx.oncomplete=resolve; tx.onerror=()=>reject(tx.error || new Error('Could not save the offline time check.'));
  });
  db.close();
}
function fromBase64(value) { return Uint8Array.from(atob(value), char => char.charCodeAt(0)); }
async function derivePinWrappingKey(pin, saltHex, iterations) {
  const salt=Uint8Array.from(saltHex.match(/.{2}/g) || [], byte=>parseInt(byte,16));
  const material=await crypto.subtle.importKey('raw',new TextEncoder().encode(pin),'PBKDF2',false,['deriveKey']);
  return crypto.subtle.deriveKey({name:'PBKDF2',salt,iterations,hash:'SHA-256'},material,{name:'AES-GCM',length:256},false,['decrypt']);
}
async function decryptEnvelope(envelopeBytes, key) {
  const bytes=envelopeBytes instanceof Uint8Array ? envelopeBytes : new Uint8Array(envelopeBytes);
  if(bytes.length<28)throw new Error('The saved book data is damaged. Connect to download it again.');
  return crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12),tagLength:128},key,bytes.slice(12));
}
async function unwrapBookKey(pin, record) {
  const wrappingKey=await derivePinWrappingKey(pin,record.pin_salt,record.pin_wrap_iterations);
  const raw=await decryptEnvelope(fromBase64(record.wrapped_book_key),wrappingKey);
  return crypto.subtle.importKey('raw',raw,{name:'AES-GCM'},false,['decrypt']);
}

function formatCountdown(seconds) {
  const value = Math.max(0, Number(seconds) || 0);
  return `${String(Math.floor(value / 60)).padStart(2,'0')}:${String(value % 60).padStart(2,'0')}`;
}

function Logo() {
  return <div className="flex items-center gap-[10px] text-[20px] font-bold"><svg className="h-[30px] w-[30px] shrink-0" viewBox="0 0 32 32" aria-hidden="true"><defs><linearGradient id="learnly-logo" x1="0" y1="0" x2="1" y2="1"><stop stopColor="var(--color-accentStart)"/><stop offset="1" stopColor="var(--color-accentEnd)"/></linearGradient></defs><rect x="1" y="1" width="30" height="30" rx="8" fill="url(#learnly-logo)"/><path d="M8 9h6a2 2 0 0 1 2 2v12a3 3 0 0 0-3-3H8zm16 0h-6a2 2 0 0 0-2 2v12a3 3 0 0 1 3-3h5z" fill="var(--color-onAccent)"/></svg><span>Learnly</span></div>;
}

function Primary({ children, onClick, disabled, className = '' }) {
  return <button onClick={onClick} disabled={disabled} className={cx('min-h-[var(--size-button)] w-full rounded-[var(--radius-button)] bg-[image:var(--gradient-accent)] px-4 font-bold text-[var(--color-onAccent)]', className)}>{children}</button>;
}
function Secondary({ children, onClick, className = '', disabled }) {
  return <button onClick={onClick} disabled={disabled} className={cx('min-h-[var(--size-button)] w-full rounded-[var(--radius-button)] border border-[var(--color-borderStrong)] bg-[var(--color-surface)] px-4 font-semibold text-[var(--color-text)]', className)}>{children}</button>;
}
function Back({ onClick }) {
  return <button type="button" aria-label="Back" onClick={onClick} className="grid h-[var(--size-buttonSmall)] w-[var(--size-buttonSmall)] shrink-0 place-items-center rounded-[var(--radius-button)] border border-[var(--color-border)] bg-[var(--color-surface)]"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 5-7 7 7 7"/></svg></button>;
}
function Field({ label, type = 'text', value, onChange, autoComplete }) {
  const id = label.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return <label htmlFor={id} className="flex flex-col gap-[6px] text-[var(--size-small)] text-[var(--color-muted)]">{label}<input id={id} type={type} value={value} onChange={onChange} autoComplete={autoComplete} className="h-[var(--size-button)] w-full rounded-[var(--radius-button)] border border-[var(--color-borderStrong)] bg-[var(--color-surface)] px-[14px] text-[var(--size-body)] text-[var(--color-text)]" /></label>;
}
function BookCover({ book, className = '' }) {
  const index = Math.abs(Number(book?.id || 1) - 1) % 4;
  const gradients = [
    'linear-gradient(160deg,var(--color-cover1Start),var(--color-cover1End))',
    'linear-gradient(160deg,var(--color-cover2Start),var(--color-cover2End))',
    'linear-gradient(160deg,var(--color-cover3Start),var(--color-cover3End))',
    'linear-gradient(160deg,var(--color-cover4Start),var(--color-cover4End))',
  ];
  return <div className={cx('relative flex items-end overflow-hidden rounded-[var(--radius-cover)] p-[10px] font-bold leading-tight text-[var(--color-onAccent)]', className)} style={{ background: gradients[index] }}>{book?.cover_url ? <img src={apiUrl(book.cover_url)} crossOrigin="use-credentials" alt={`Cover of ${book.title || 'book'}`} onError={() => request('/api/auth/session').catch(() => {})} className="absolute inset-0 h-full w-full object-contain"/> : book?.title}</div>;
}
function ErrorLine({ children }) {
  return children ? <div role="alert" className="flex items-start gap-[6px] text-[var(--size-small)]"><b aria-hidden="true">!</b><span>{children}</span></div> : null;
}

function EncryptedPageCanvas({ bookId, pageNumber, bookKey, fullName, phone }) {
  const canvasRef=useRef(null);
  const [message,setMessage]=useState('');
  useEffect(()=>{
    let cancelled=false, bitmap=null;
    setMessage('');
    (async()=>{
      const record=await readBookPage(bookId,pageNumber);
      if(!record)throw new Error('This page is not saved on this device. Connect to the internet and open the book again.');
      const encrypted=await record.blob.arrayBuffer();
      const plaintext=await decryptEnvelope(encrypted,bookKey);
      bitmap=await createImageBitmap(new Blob([plaintext],{type:'image/png'}));
      if(cancelled)return bitmap.close();
      const canvas=canvasRef.current;
      const context=canvas?.getContext('2d',{alpha:false});
      if(!canvas||!context)throw new Error('This browser cannot open the protected page.');
      canvas.width=bitmap.width; canvas.height=bitmap.height;
      context.drawImage(bitmap,0,0);
      context.save();
      context.globalAlpha=0.2; context.fillStyle='#ffffff';
      context.font=`bold ${Math.max(24,Math.floor(bitmap.width*0.035))}px sans-serif`;
      context.textAlign='center'; context.translate(bitmap.width/2,bitmap.height/2); context.rotate(-Math.PI/6);
      const watermark=`${fullName || 'Learnly reader'}  ${phone || ''}`.trim();
      for(let y=-bitmap.height;y<bitmap.height;y+=Math.max(130,Math.floor(bitmap.height*0.22)))context.fillText(watermark,0,y,bitmap.width*1.4);
      context.restore(); bitmap.close(); bitmap=null;
    })().catch(error=>{if(!cancelled)setMessage(error.message || 'Could not decrypt this page.');});
    return()=>{cancelled=true; if(bitmap)bitmap.close();};
  },[bookId,pageNumber,bookKey,fullName,phone]);
  return <div className="relative grid min-h-[420px] flex-1 place-items-center"><canvas ref={canvasRef} aria-label={`Page ${pageNumber}`} onContextMenu={event=>event.preventDefault()} className="block max-h-[78vh] max-w-full select-none"/><span role="status" className="absolute px-4 text-center text-sm text-[var(--color-muted)]">{message}</span></div>;
}

export default function App() {
  const initialPath = window.location.pathname;
  const [screen, setScreen] = useState(initialPath.startsWith('/admin') ? 'admin-login' : initialPath === '/signup' ? 'signup' : initialPath === '/get-app' ? 'app-download' : 'login');
  const [user, setUser] = useState(null);
  const [books, setBooks] = useState([]);
  const [purchases, setPurchases] = useState([]);
  const [book, setBook] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [catalogError, setCatalogError] = useState(false);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [hasPin, setHasPin] = useState(false);
  const [pin, setPin] = useState('');
  const [pinSubmitting, setPinSubmitting] = useState(false);
  const [openingBook, setOpeningBook] = useState(false);
  const [pinFirst, setPinFirst] = useState('');
  const [pinStep, setPinStep] = useState(1);
  const [tries, setTries] = useState(5);
  const [lockedUntil, setLockedUntil] = useState(0);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState([]);
  const [readerKey, setReaderKey] = useState(null);
  const [readerPdfData, setReaderPdfData] = useState(null);
  const [readerFallbackError, setReaderFallbackError] = useState('');
  const [sessionReplaced, setSessionReplaced] = useState(false);
  const [offlineReconnect, setOfflineReconnect] = useState(false);
  const retryPinRef = useRef(null);
  const [pageCount, setPageCount] = useState(0);
  const [blurred, setBlurred] = useState(false);
  const [dialog, setDialog] = useState('');
  const [downloadReady, setDownloadReady] = useState(false);
  const [purchaseRef, setPurchaseRef] = useState(null);
  const [paymentChannel, setPaymentChannel] = useState(() => new URLSearchParams(location.search).get('payment_mode') === 'card' ? 'card' : 'bank_transfer');
  const [transfer, setTransfer] = useState(null);
  const [transferExpiresAt, setTransferExpiresAt] = useState(null);
  const [transferDeadline, setTransferDeadline] = useState(null);
  const [transferSecondsLeft, setTransferSecondsLeft] = useState(0);
  const [values, setValues] = useState({ full_name: '', email: '', phone: '', password: '' });
  const [adminValues, setAdminValues] = useState({ email: '', password: '' });
  const [adminSession, setAdminSession] = useState(false);
  const [adminBooks, setAdminBooks] = useState([]);
  const [editingBookId, setEditingBookId] = useState(null);
  const [buys, setBuys] = useState([]);
  const [bookForm, setBookForm] = useState({ title: '', author: '', description: '', price: '' });
  const [coverFile, setCoverFile] = useState(null);
  const [pdfFile, setPdfFile] = useState(null);
  const [supportUrl, setSupportUrl] = useState('');
  const price = useMemo(() => money(book?.price_kobo), [book]);

  const go = useCallback((next, path) => {
    setScreen(next); setError(''); setDialog('');
    if (path) history.pushState({}, '', path);
  }, []);

  const loadBooks = useCallback(async () => {
    setCatalogLoading(true); setCatalogError(false);
    try { const result = await request('/api/books'); setBooks(result.books || []); }
    catch { setCatalogError(true); setError('Check your connection and try again.'); }
    finally { setCatalogLoading(false); }
  }, []);

  const loadPurchases = useCallback(async () => {
    try { const result = await request('/api/purchases'); setPurchases(result.purchases || []); localStorage.setItem('learnly-offline-purchases', JSON.stringify(result.purchases || [])); }
    catch { setPurchases(JSON.parse(localStorage.getItem('learnly-offline-purchases') || '[]')); }
    go('library', '/library');
  }, [go]);

  useEffect(() => {
    const onSessionReplaced = () => {
      retryPinRef.current=null;
      setSessionReplaced(true);setOfflineReconnect(false);setReaderPdfData(null);setReaderKey(null);setPin('');setUser(null);setScreen('login');setError('');
      history.replaceState({},'','/login');
    };
    window.addEventListener('learnly-session-replaced',onSessionReplaced);
    return () => window.removeEventListener('learnly-session-replaced',onSessionReplaced);
  }, []);

  useEffect(() => {
    const onPop = async () => {
      const path = location.pathname;
      if (path.startsWith('/admin')) {
        try {
          await request('/api/admin/session'); setAdminSession(true);
          if (path === '/admin/books/new') { setEditingBookId(null); setScreen('admin-add'); }
          else if (path === '/admin/buys') { await loadBuys(); setScreen('admin-buys'); }
          else if (/^\/admin\/books\/[^/]+\/edit$/.test(path)) { const list=await loadAdminBooks(); const id=decodeURIComponent(path.split('/')[3] || ''); const item=list.find(entry=>String(entry.id)===id); if(item){prepareBookEdit(item);setScreen('admin-add');}else setScreen('admin-books'); }
          else { await loadAdminBooks(); setScreen('admin-books'); }
        } catch { setAdminSession(false); setScreen('admin-login'); history.replaceState({},'', '/admin'); }
        return;
      }
      if (path === '/signup') setScreen('signup');
      else if (path === '/get-app') setScreen('app-download');
      else if (path === '/login') setScreen('login');
      else if (path === '/library') loadPurchases();
      else if (path === '/') { setScreen('store'); loadBooks(); }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [loadBooks, loadPurchases]);

  useEffect(() => {
    (async () => {
      if (location.pathname.startsWith('/admin')) {
        try {
          await request('/api/admin/session');
          setAdminSession(true);
          if (location.pathname === '/admin/books/new') { setEditingBookId(null); setScreen('admin-add'); }
          else if (location.pathname === '/admin/buys') { await loadBuys(); setScreen('admin-buys'); }
          else if (/^\/admin\/books\/[^/]+\/edit$/.test(location.pathname)) { const list=await loadAdminBooks(); const id=decodeURIComponent(location.pathname.split('/')[3] || ''); const item=list.find(entry=>String(entry.id)===id); if(item){prepareBookEdit(item);setScreen('admin-add');}else setScreen('admin-books'); }
          else { await loadAdminBooks(); setScreen('admin-books'); }
        } catch { setAdminSession(false); setScreen('admin-login'); }
        return;
      }
      try {
        const session = await request('/api/auth/session');
        setUser(session.user); setHasPin(Boolean(session.has_pin));
        localStorage.removeItem(`learnly-offline-pin:${session.user.id}`);
        localStorage.setItem('learnly-offline-user', JSON.stringify(session.user));
        const result = await request('/api/books'); setBooks(result.books || []); localStorage.setItem('learnly-offline-books', JSON.stringify(result.books || []));
        const ref = new URLSearchParams(location.search).get('reference');
        if (ref) {
          setPurchaseRef(ref);
          await waitForPayment(ref);
        } else if (location.pathname === '/signup') setScreen('signup');
        else if (location.pathname === '/get-app') setScreen('app-download');
        else if (location.pathname === '/library') {
          const list = await request('/api/purchases'); setPurchases(list.purchases || []); setScreen('library');
        } else setScreen('store');
      } catch {
        const savedUser = JSON.parse(localStorage.getItem('learnly-offline-user') || 'null');
        if (savedUser) {
          setUser(savedUser); setHasPin(Boolean(localStorage.getItem(offlineReadyKey(savedUser.id))));
          localStorage.removeItem(`learnly-offline-pin:${savedUser.id}`);
          setBooks(JSON.parse(localStorage.getItem('learnly-offline-books') || '[]'));
          setPurchases(JSON.parse(localStorage.getItem('learnly-offline-purchases') || '[]'));
          setScreen('library');
        } else if (location.pathname === '/get-app') setScreen('app-download');
        else if (location.pathname !== '/signup') setScreen('login');
      }
    })();
  }, []);

  useEffect(() => {
    if (screen !== 'pin-enter' && screen !== 'pin-create') return undefined;
    const onKey = (event) => {
      if (event.target instanceof HTMLInputElement) return;
      if (/^\d$/.test(event.key)) enterDigit(event.key);
      else if (event.key === 'Backspace') eraseDigit();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  useEffect(() => {
    if (screen !== 'reader') return undefined;
    const onVisibility = () => setBlurred(document.hidden);
    const onBlur = () => setBlurred(true);
    const onFocus = () => setBlurred(document.hidden);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', onBlur); window.addEventListener('focus', onFocus);
    return () => { document.removeEventListener('visibilitychange', onVisibility); window.removeEventListener('blur', onBlur); window.removeEventListener('focus', onFocus); };
  }, [screen]);

  useEffect(() => {
    if (screen !== 'reader') return undefined;
    const checkSession = () => request('/api/auth/session').catch(() => {});
    const timer = window.setInterval(checkSession,60_000);
    return () => window.clearInterval(timer);
  }, [screen]);

  useEffect(() => {
    if (screen !== 'reader') return undefined;
    const preventReaderActions = event => {
      if ((event.ctrlKey || event.metaKey) && ['p','s'].includes(event.key.toLowerCase())) event.preventDefault();
    };
    window.addEventListener('keydown', preventReaderActions);
    return () => window.removeEventListener('keydown', preventReaderActions);
  }, [screen]);


  useEffect(() => {
    if (screen !== 'payment-wait' || transferDeadline === null) return undefined;
    const tick = () => {
      const seconds = Math.max(0, Math.ceil((transferDeadline - performance.now()) / 1000));
      setTransferSecondsLeft(current => current === seconds ? current : seconds);
      if (seconds === 0) {
        setTransferDeadline(null);
        const reference = new URLSearchParams(location.search).get('reference') || purchaseRef;
        if (!reference) return;
        setBusy(true);
        request(`/api/payments/${encodeURIComponent(reference)}`).then(payment => {
          setBook(payment.book);
          if (payment.transfer) setTransfer(payment.transfer);
          if (payment.status === 'paid') {
            setScreen('done'); setDownloadReady(true); history.replaceState({}, '', '/');
          } else if (payment.status === 'expired' || payment.status === 'failed') {
            setError(payment.status === 'expired' ? 'This transfer account has expired. Start again to get a new account.' : 'Payment did not go through. Try again.');
            setScreen('pay');
          } else if (payment.expires_at && payment.server_now) {
            const remainingMs = Math.max(0, Date.parse(payment.expires_at) - Date.parse(payment.server_now));
            setTransferExpiresAt(payment.expires_at);
            setTransferDeadline(performance.now() + remainingMs);
            setTransferSecondsLeft(Math.ceil(remainingMs / 1000));
            setError('Checking the transfer account with the server...');
          }
        }).catch(() => setError('Could not confirm expiry yet. Check your connection and try again.')).finally(() => setBusy(false));
      }
    };
    tick();
    const timer = window.setInterval(tick, 250);
    return () => window.clearInterval(timer);
  }, [screen, transferDeadline, purchaseRef]);

  function setValue(key, value) { setValues(current => ({ ...current, [key]: value })); }
  function changeScreen(next, path) { go(next, path); }
  async function submitAccount(kind) {
    setError('');
    if (kind === 'signup') {
      if (!values.full_name.trim()) return setError('Enter your full name.');
      if (!/^\S+@\S+\.\S+$/.test(values.email)) return setError('Enter a valid email address.');
      if (!/^\+?\d{10,14}$/.test(values.phone)) return setError('Enter a valid phone number.');
      if (values.password.length < 6) return setError('Password must be at least 6 characters.');
    } else if (!/^\S+@\S+\.\S+$/.test(values.email) || values.password.length < 6) return setError('Email or password is wrong.');
    setBusy(true);
    try {
      const result = await request(`/api/auth/${kind}`, { method: 'POST', body: JSON.stringify(values) });
      setUser(result.user); setHasPin(Boolean(result.has_pin)); await loadBooks();
      if(kind==='signup')go('app-download','/get-app');
      else go('store', '/');
    } catch (e) { setError(e.status === 401 ? 'Email or password is wrong.' : e.message || 'Check your connection and try again.'); }
    finally { setBusy(false); }
  }
  async function submitAdminLogin() {
    setError(''); setBusy(true);
    try {
      await request('/api/admin/auth/login', { method: 'POST', body: JSON.stringify(adminValues) });
      setAdminSession(true); go('admin-books', '/admin');
      try { await loadAdminBooks(); } catch { setAdminBooks([]); }
    } catch { setError('Email or password is wrong.'); }
    finally { setBusy(false); }
  }
  async function loadAdminBooks() {
    const result = await request('/api/admin/books');
    setAdminBooks(result.books || []);
    return result.books || [];
  }
  function prepareBookEdit(item) {
    setEditingBookId(String(item.id));
    setBookForm({title:item.title || '',author:item.author || '',description:item.description || '',price:(Number(item.price_kobo || 0)/100).toFixed(2).replace(/\.?0+$/,'')});
    setCoverFile(null); setPdfFile(null); setError('');
  }
  function openBookEditor(item) {
    prepareBookEdit(item);
    go('admin-add',`/admin/books/${encodeURIComponent(item.id)}/edit`);
  }
  async function loadBuys() {
    const result = await request('/api/admin/buys');
    const ordered = (result.buys || []).slice().sort((a,b) => new Date(b.created_at) - new Date(a.created_at));
    setBuys(ordered);
  }
  async function showAdminBooks(path = '/admin') {
    try { await loadAdminBooks(); setError(''); go('admin-books',path); }
    catch { setAdminSession(false); go('admin-login','/admin'); }
  }
  async function showAdminBuys() {
    try { await loadBuys(); setError(''); go('admin-buys','/admin/buys'); }
    catch { setAdminSession(false); go('admin-login','/admin'); }
  }
  async function adminLogout() {
    try { await request('/api/admin/auth/logout', { method: 'POST', body: JSON.stringify({}) }); } catch { /* Clear the client session view either way. */ }
    setAdminSession(false); setAdminValues({ email:'', password:'' }); go('admin-login','/admin');
  }
  async function publishBook() {
    setError('');
    if (!bookForm.title.trim()) return setError('Enter the title.');
    if (!bookForm.author.trim()) return setError('Enter the author.');
    if (!/^\d+(?:\.\d{1,2})?$/.test(bookForm.price.trim())) return setError('Enter the price.');
    if (!editingBookId && !coverFile) return setError('Choose a cover picture.');
    if (!editingBookId && !pdfFile) return setError('Choose the book file.');
    const payload = new FormData();
    payload.set('title', bookForm.title.trim());
    payload.set('author', bookForm.author.trim());
    payload.set('description', bookForm.description.trim());
    payload.set('price_naira', bookForm.price.trim());
    if (coverFile) payload.set('cover', coverFile);
    if (pdfFile) payload.set('book_pdf', pdfFile);
    setBusy(true);
    try {
      if(editingBookId) await request(`/api/admin/books/${encodeURIComponent(editingBookId)}`,{method:'PUT',body:payload});
      else await request('/api/admin/books', { method:'POST', body:payload });
      const updated = await loadAdminBooks();
      setEditingBookId(null); setBookForm({ title:'', author:'', description:'', price:'' }); setCoverFile(null); setPdfFile(null);
      setScreen('admin-books'); history.pushState({},'','/admin');
      setAdminBooks(updated);
    } catch (e) { setError(e.message || 'Something went wrong. Try again.'); }
    finally { setBusy(false); }
  }
  async function deleteAdminBook() {
    if(!editingBookId || !window.confirm('Delete this book from Learnly? It will disappear from the Store and connected My Books. Existing offline copies may remain readable until their 7-day offline period expires.'))return;
    setError(''); setBusy(true);
    try {
      await request(`/api/admin/books/${encodeURIComponent(editingBookId)}`,{method:'DELETE'});
      setEditingBookId(null); setBookForm({title:'',author:'',description:'',price:''}); setCoverFile(null); setPdfFile(null);
      const updated=await loadAdminBooks(); setAdminBooks(updated); setScreen('admin-books'); history.pushState({},'','/admin');
    } catch(e) { setError(e.message || 'Could not delete this book. Try again.'); }
    finally { setBusy(false); }
  }

  function syncTransferTimer(expiresAt, serverNow) {
    const expiryMs = Date.parse(expiresAt);
    const serverMs = Date.parse(serverNow);
    if (!Number.isFinite(expiryMs) || !Number.isFinite(serverMs)) return;
    const remainingMs = Math.max(0, expiryMs - serverMs);
    setTransferExpiresAt(expiresAt);
    setTransferDeadline(performance.now() + remainingMs);
    setTransferSecondsLeft(Math.ceil(remainingMs / 1000));
  }

  function setAdminValue(key, value) { setAdminValues(current => ({ ...current, [key]:value })); }
  function setBookValue(key, value) { setBookForm(current => ({ ...current, [key]:value })); }
  async function startPayment() {
    setBusy(true); setError('');
    try {
      const result = await request('/api/payments/initialize', { method: 'POST', body: JSON.stringify({ book_id: book.id }) });
      const reference = result.reference || result.purchase_id;
      if (result.mode === 'card') {
        if (!result.authorization_url) throw new Error('Paystack did not return a card checkout link. Try again.');
        window.location.assign(result.authorization_url);
        return;
      }
      setPaymentChannel('bank_transfer');
      setPurchaseRef(reference); setTransfer(result.transfer || null);
      if (result.expires_at && result.server_now) syncTransferTimer(result.expires_at, result.server_now);
      history.pushState({}, '', `/?reference=${encodeURIComponent(reference)}`);
      await waitForPayment(reference);
    } catch (e) { setError(e.message || 'Payment did not go through. Try again.'); setBusy(false); }
  }
  const waitForPayment = useCallback(async (reference) => {
    setScreen('payment-wait'); setBusy(true); setError('');
    let channel='bank_transfer';
    try {
      for (let attempt = 0; attempt < 45; attempt += 1) {
        const payment = await request(`/api/payments/${encodeURIComponent(reference)}`);
        channel=payment.payment_channel || channel; setPaymentChannel(channel);
        setBook(payment.book);
        if (payment.transfer) setTransfer(payment.transfer);
        if (payment.expires_at && payment.server_now) syncTransferTimer(payment.expires_at, payment.server_now);
        if (payment.status === 'paid') { setScreen('done'); setDownloadReady(true); history.replaceState({}, '', '/'); return; }
        if (['failed','expired','review'].includes(payment.status)) {
          setError(payment.status === 'expired' ? 'This transfer account has expired. Start again to get a new account.' : payment.status === 'review' ? 'Your payment arrived late. Contact support so we can help.' : 'Payment did not go through. Try again.');
          if (payment.status !== 'review') setScreen('pay');
          return;
        }
        await new Promise(resolve => window.setTimeout(resolve, 2000));
      }
      setError(channel === 'card' ? 'Paystack has not confirmed this card payment yet. Check again in a moment.' : 'We have not seen the transfer yet. This account is still active; check again after you pay.');
    } catch (paymentError) { setError(paymentError.message || 'Could not check your payment. Check your connection and try again.'); }
    finally { setBusy(false); }
  }, []);

  function retryPaymentCheck() {
    const reference = new URLSearchParams(location.search).get('reference') || purchaseRef;
    if (reference) waitForPayment(reference);
  }

  function openBook(item) {
    setBook(item); setError('');
    if (purchases.some(p => String(p.book_id) === String(item.id))) go('pin-enter', '/pin/enter');
    else go('book', `/book/${encodeURIComponent(item.id)}`);
  }
  const setReaderPage = useCallback(number => setPage(current => current === number ? current : number), []);
  const openImageFallback = useCallback(async () => {
    try {
      setReaderFallbackError('');
      const id=String(book?.id || '');
      const keyRecord=await readOfflineBookKey(id);
      const manifest=await request(`/api/books/${encodeURIComponent(id)}/pages`);
      const cached=await readBookPages(id);
      const cachedNumbers=new Set(cached.map(item=>item.page_number));
      for(const item of manifest.pages || []){
        if(cachedNumbers.has(item.page_number))continue;
        const response=await fetch(apiUrl(item.url),{credentials:'include'});
        if(!response.ok){const data=await response.json().catch(()=>({}));notifySessionReplacement(data);throw new Error(data.message||'Could not load the page-image backup. Connect to the internet and try again.');}
        await saveBookPages(id,[{page_number:item.page_number,blob:await response.blob()}],keyRecord);
      }
      setPages((manifest.pages || []).map(item=>({page_number:item.page_number})));
      setPageCount(Number(manifest.page_count||manifest.pages?.length||0));
      setPage(1);setReaderPdfData(null);
    } catch(error) { setReaderFallbackError(error.message || 'Could not open the page-image backup.'); }
  }, [book]);
  function enterDigit(digit) {
    if (pinSubmitting || openingBook) return;
    const savedLock = user?.id ? JSON.parse(localStorage.getItem(offlineLockKey(user.id)) || '{"until":0}') : { until:0 };
    const lockUntil = Math.max(lockedUntil, Number(savedLock.until || 0));
    if (lockUntil > Date.now()) { setLockedUntil(lockUntil); return; }
    if (pin.length >= 4 || Date.now() < lockedUntil) return;
    const updated = pin + digit;
    setPin(updated);
    if (updated.length === 4) {
      setError('');
      if (screen === 'pin-enter') setPinSubmitting(true);
      else setPin('');
      handlePin(updated);
    }
  }
  function eraseDigit() { if (!pinSubmitting && !openingBook) setPin(current => current.slice(0, -1)); }
  async function handlePin(value) {
    if (screen === 'pin-create') {
      if (pinStep === 1) { setPinFirst(value); setPinStep(2); return; }
      if (pinStep === 2) {
        if (value !== pinFirst) { setPinStep(1); setPinFirst(''); return setError('The PINs do not match. Try again.'); }
        try {
          await request('/api/pin', { method:'PUT', body:JSON.stringify({ pin:value }) });
          setHasPin(true); await loadPurchases();
        } catch (e) { setError(e.message || 'Check your connection and try again.'); }
        return;
      }
    }
    try {
      await downloadPurchasedBook(value, () => {
        setPinSubmitting(false);
        setOpeningBook(true);
      });
      retryPinRef.current=null;setOfflineReconnect(false);
      if(user?.id){localStorage.removeItem(offlineLockKey(user.id));setTries(5);setLockedUntil(0);}
    } catch (e) {
      setPinSubmitting(false);setOpeningBook(false);setPin('');
      if(e.code==='SESSION_REPLACED')return;
      if(e.code==='OFFLINE_RECONNECT'){retryPinRef.current=null;setOfflineReconnect(false);setError('Could not open the book. Try again.');return;}
      if(e.offlineWrongPin && user?.id){
        const lockKey=offlineLockKey(user.id), now=Date.now();
        const saved=JSON.parse(localStorage.getItem(lockKey) || '{"tries":5,"until":0}');
        if(saved.until && saved.until<=now){saved.tries=5;saved.until=0;}
        if(saved.until>now){setLockedUntil(saved.until);setError('Too many tries. Try again in 15 minutes.');return;}
        saved.tries=Math.max(0,Number(saved.tries ?? 5)-1);
        if(!saved.tries)saved.until=now+15*60*1000;
        localStorage.setItem(lockKey,JSON.stringify(saved));setTries(saved.tries);setLockedUntil(saved.until || 0);
        setError(saved.tries?`Wrong PIN. ${saved.tries} tries left.`:'Too many tries. Try again in 15 minutes.');return;
      }
      if(e.data?.tries_left!==undefined){
        const left=e.data.tries_left;setTries(left);
        if(!left)setLockedUntil(Date.now()+15*60*1000);
        setError(left?`Wrong PIN. ${left} tries left.`:'Too many tries. Try again in 15 minutes.');return;
      }
      setError('Could not open the book. Try again.');
    }
  }
  async function downloadPurchasedBook(pinValue, onPinAccepted = () => {}) {
    if(!book?.id)throw new Error('Choose a book from My Books first.');
    const id=String(book.id);
    let keyRecord, online=true;
    try{
      keyRecord=await request(`/api/books/${encodeURIComponent(id)}/unlock`,{method:'POST',body:JSON.stringify({pin:pinValue})});
      onPinAccepted();
      await saveOfflineBookKey(id,keyRecord);
      if(user?.id){localStorage.setItem(offlineReadyKey(user.id),'1');localStorage.setItem(`learnly-last-clock:${id}`,String(Date.now()));}
    }catch(error){
      if(error.status)throw error;
      keyRecord=await readOfflineBookKey(id);
      if(!keyRecord)throw offlineReconnectError();
      const now=Date.now();
      const checkpoints=[keyRecord.last_clock_seen,localStorage.getItem(`learnly-last-clock:${id}`)].map(Number).filter(Number.isFinite);
      const lastSeen=checkpoints.length?Math.max(...checkpoints):0;
      if(lastSeen && now<lastSeen)throw offlineReconnectError();
      const estimatedServerNow=Date.parse(keyRecord.server_now)+(now-Number(keyRecord.device_saved_at));
      const savedExpiry=Date.parse(keyRecord.offline_expires_at);
      if(!Number.isFinite(estimatedServerNow)||!Number.isFinite(savedExpiry)||estimatedServerNow>=savedExpiry)throw offlineReconnectError();
      const pdfCopy=await readOfflineBookPdf(id);
      const pdfExpiry=Date.parse(pdfCopy?.offline_expires_at || '');
      if(Number.isFinite(pdfExpiry)&&estimatedServerNow>=pdfExpiry)throw offlineReconnectError();
      try{await saveOfflineBookClock(id,now);}catch{throw offlineReconnectError();}
      localStorage.setItem(`learnly-last-clock:${id}`,String(now));online=false;
    }
    let bookKey;
    try{bookKey=await unwrapBookKey(pinValue,keyRecord);}
    catch(error){if(!online&&error.name==='OperationError')throw Object.assign(new Error('Wrong PIN.'),{offlineWrongPin:true});throw error;}
    if(!online)onPinAccepted();
    const cachedPdf=await readOfflineBookPdf(id);
    let encryptedPdf=null;
    if(online){
      try{
        const response=await fetch(apiUrl(`/api/books/${encodeURIComponent(id)}/pdf`),{credentials:'include'});
        if(response.ok){
          const blob=await response.blob();
          await saveOfflineBookPdf(id,blob,keyRecord);
          encryptedPdf=await blob.arrayBuffer();
        }else if(response.status!==404&&response.status!==410){
          const data=await response.json().catch(()=>({}));notifySessionReplacement(data);
          throw Object.assign(new Error(data.message||'Could not prepare the protected PDF. Check your connection and try again.'),{status:response.status});
        }
      }catch(error){if(error.status)throw error; if(cachedPdf)encryptedPdf=await cachedPdf.encrypted_blob.arrayBuffer();}
    }else if(cachedPdf) encryptedPdf=await cachedPdf.encrypted_blob.arrayBuffer();
    if(encryptedPdf){
      const plaintext=await decryptEnvelope(encryptedPdf,bookKey);
      setReaderPdfData(new Uint8Array(plaintext));
      setPages([]);setReaderKey(bookKey);setPageCount(Number(book.page_count||0));setPage(1);go('reader',`/reader/${encodeURIComponent(id)}`);return;
    }
    let pageList, pageCount=Number(book.page_count||0);
    if(online){
      let manifest;
      try{manifest=await request(`/api/books/${encodeURIComponent(id)}/pages`);}
      catch(error){
        const cached=await readBookPages(id);
        if(error.status||cached.length<pageCount)throw error;
        pageList=cached.map(item=>({page_number:item.page_number}));
      }
      if(manifest){
        pageCount=Number(manifest.page_count||manifest.pages?.length||0);
        const cached=await readBookPages(id),cachedNumbers=new Set(cached.map(item=>item.page_number));
        for(const item of manifest.pages){
          if(cachedNumbers.has(item.page_number))continue;
          const response=await fetch(apiUrl(item.url),{credentials:'include'});
          if(!response.ok){const data=await response.json().catch(()=>({}));notifySessionReplacement(data);throw new Error(data.message||'Could not save the book for offline reading. Check your connection and try again.');}
          await saveBookPages(id,[{page_number:item.page_number,blob:await response.blob()}],keyRecord);
        }
        pageList=manifest.pages.map(item=>({page_number:item.page_number}));
      }
    }else{
      const cached=await readBookPages(id);
      if(!pageCount)pageCount=cached.length;
      if(!cached.length||cached.length<pageCount)throw new Error('Some pages are not saved on this device. Connect to the internet and open the book again.');
      pageList=cached.map(item=>({page_number:item.page_number}));
    }
    if(!pageList?.length)throw new Error('This book has no saved pages yet.');
    setReaderPdfData(null);setPages(pageList);setReaderKey(bookKey);setPageCount(pageCount||pageList.length);setPage(1);go('reader',`/reader/${encodeURIComponent(id)}`);
  }

  async function retryOfflineRead() {
    if (!retryPinRef.current) { setOfflineReconnect(false); return go('pin-enter','/pin/enter'); }
    setBusy(true);setOfflineReconnect(false);
    try {
      await downloadPurchasedBook(retryPinRef.current, () => {
        setPinSubmitting(false);
        setOpeningBook(true);
      });
      retryPinRef.current=null;
    } catch(error) {
      setPinSubmitting(false);setOpeningBook(false);setPin('');
      if(error.code==='OFFLINE_RECONNECT') { setOfflineReconnect(false);setError('Could not open the book. Try again.');go('pin-enter','/pin/enter'); }
      else if(error.code!=='SESSION_REPLACED') { setOfflineReconnect(false);setError('Could not open the book. Try again.');go('pin-enter','/pin/enter'); }
    } finally { setBusy(false); }
  }

  async function beginReset() {
    try { const result = await request('/api/config/support'); setSupportUrl(result.url || ''); go('forgot', '/pin/forgot'); }
    catch { setSupportUrl(''); go('forgot', '/pin/forgot'); }
  }
  async function contactSupport() {
    let target = supportUrl;
    if (!target) { try { const result = await request('/api/config/support'); target = result.url; } catch { return; } }
    if (target) window.location.assign(target);
  }

  const label = 'text-[var(--color-muted)] text-[var(--size-small)]';
  const title = 'text-[var(--size-h1)] leading-tight font-bold tracking-[-.3px]';
  const card = 'rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface)]';
  const coverGrid = books.length ? <div className="grid grid-cols-2 gap-[var(--size-gap)]">{books.map(item => <button key={item.id} onClick={() => openBook(item)} className="cursor-pointer border-0 bg-transparent p-0 text-left"> <BookCover book={item} className="h-[180px] text-[15px]"/><div className="mt-2 text-[15px] font-semibold">{item.title}</div><div className={label}>{item.author}</div><div className="text-[var(--size-small)] font-semibold">{money(item.price_kobo)}</div></button>)}</div> : <p className={label}>No books yet.</p>;
  const pinBoxes = <div className="my-3 flex justify-center gap-3" aria-label="PIN entry">{[0,1,2,3].map(i => <div key={i} className={cx('grid h-[var(--size-pinBox)] w-[var(--size-pinBox)] place-items-center rounded-[var(--radius-pinBox)] border bg-[var(--color-surface)] text-2xl', i === pin.length ? 'border-[var(--color-accentStart)]' : 'border-[var(--color-borderStrong)]')} aria-hidden="true">{i < pin.length ? '•' : ''}</div>)}</div>;
  const pinOpeningStatus = openingBook && screen === 'pin-enter' ? <><p role="status" className={cx(label,'text-center')}>Opening your book...</p><div role="progressbar" aria-label="Opening your book" aria-valuemin="0" aria-valuemax="100" className="pin-opening-progress"/></> : null;
  const keypad = <div className="mt-auto grid grid-cols-3 gap-[10px]">{['1','2','3','4','5','6','7','8','9','','0','⌫'].map((digit, i) => digit ? <Secondary key={`${digit}-${i}`} onClick={() => digit === '⌫' ? eraseDigit() : enterDigit(digit)} className="h-[var(--size-key)] min-h-0 px-1 text-[22px]" disabled={pinSubmitting || openingBook || Date.now() < lockedUntil}>{digit}</Secondary> : <span key={i}/>)}</div>;
  const nav = (active) => <nav className="mt-auto grid grid-cols-2 gap-[10px]" aria-label="Main navigation">{active === 'store' ? <Primary onClick={() => { go('store','/'); loadBooks(); }} className="min-h-[var(--size-nav)]">Store</Primary> : <Secondary onClick={() => { go('store','/'); loadBooks(); }} className="min-h-[var(--size-nav)]">Store</Secondary>}{active === 'library' ? <Primary onClick={loadPurchases} className="min-h-[var(--size-nav)]">My Books</Primary> : <Secondary onClick={loadPurchases} className="min-h-[var(--size-nav)]">My Books</Secondary>}</nav>;
  const adminNav = (active) => <nav className="mt-auto grid grid-cols-2 gap-[10px]" aria-label="Admin navigation">{active === 'books' ? <Primary onClick={() => showAdminBooks()} className="min-h-[var(--size-nav)]">Books</Primary> : <Secondary onClick={() => showAdminBooks()} className="min-h-[var(--size-nav)]">Books</Secondary>}{active === 'buys' ? <Primary onClick={showAdminBuys} className="min-h-[var(--size-nav)]">Buys</Primary> : <Secondary onClick={showAdminBuys} className="min-h-[var(--size-nav)]">Buys</Secondary>}</nav>;

  let content;
  if (screen === 'signup') content = <><Logo/><h1 className={title}>Create your account</h1><Field label="Full name" value={values.full_name} onChange={e => setValue('full_name',e.target.value)} autoComplete="name"/><Field label="Email" type="email" value={values.email} onChange={e => setValue('email',e.target.value)} autoComplete="email"/><Field label="Phone number" type="tel" value={values.phone} onChange={e => setValue('phone',e.target.value)} autoComplete="tel"/><Field label="Password" type="password" value={values.password} onChange={e => setValue('password',e.target.value)} autoComplete="new-password"/><ErrorLine>{error}</ErrorLine><button onClick={() => go('app-download','/get-app')} className="min-h-11 self-start text-left underline underline-offset-4">Get the Learnly Android app</button><div className="grow"/><Primary onClick={() => submitAccount('signup')} disabled={busy}>{busy ? 'Please wait...' : 'Create account'}</Primary><button onClick={() => go('login','/login')} className="min-h-11 self-start text-left underline underline-offset-4">I already have an account</button></>;
  else if (screen === 'login') content = <><Logo/><h1 className={title}>Welcome back</h1><Field label="Email" type="email" value={values.email} onChange={e => setValue('email',e.target.value)} autoComplete="email"/><Field label="Password" type="password" value={values.password} onChange={e => setValue('password',e.target.value)} autoComplete="current-password"/><ErrorLine>{error}</ErrorLine><button onClick={() => go('app-download','/get-app')} className="min-h-11 self-start text-left underline underline-offset-4">Get the Learnly Android app</button><div className="grow"/><Primary onClick={() => submitAccount('login')} disabled={busy}>{busy ? 'Please wait...' : 'Log in'}</Primary><button onClick={() => go('signup','/signup')} className="min-h-11 self-start text-left underline underline-offset-4">Create an account</button></>;
  else if (screen === 'app-download') content = <><Logo/><h1 className={title}>Get the Learnly app</h1><p className={label}>Read your books in the Learnly Android app.</p><a href="/app-debug.apk" download className="flex min-h-[var(--size-button)] w-full items-center justify-center rounded-[var(--radius-button)] bg-[image:var(--gradient-accent)] px-4 font-bold text-[var(--color-onAccent)]">Download for Android</a><div className={cx(card,'p-4 text-center text-[var(--color-muted)]')}>iPhone app coming soon</div><div className="grow"/><Primary onClick={() => { if(user){go('store','/');loadBooks();}else go('login','/login'); }}>{user ? 'Continue to Learnly' : 'Back to log in'}</Primary></>;
  else if (screen === 'store') content = <><Logo/><div><h1 className={title}>Books</h1><p className={cx(label,'mt-1')}>Pick a book to read.</p></div>{catalogLoading ? <div className="grid grid-cols-2 gap-4">{[0,1,2,3].map(i => <div key={i} className={cx(card,'h-[230px] animate-pulse')}/>)}</div> : catalogError ? <div className="flex flex-col gap-4"><ErrorLine>Check your connection and try again.</ErrorLine><Secondary onClick={loadBooks}>Try again</Secondary></div> : coverGrid}{nav('store')}</>;
  else if (screen === 'book') content = <><Back onClick={() => go('store','/')}/>{book && <BookCover book={book} className="h-[300px] p-[18px] text-[26px]"/>}<div><h1 className={title}>{book?.title}</h1><p className={cx(label,'mt-1')}>Written by {book?.author}</p>{book?.description && <p className="mt-4">{book.description}</p>}</div><div className="grow"/><div className="flex items-center justify-between"><span className={label}>Price</span><strong className="text-[22px]">{price}</strong></div><Primary onClick={() => purchases.some(p => String(p.book_id) === String(book?.id)) ? loadPurchases() : go('pay',`/pay/${book?.id}`)}>{purchases.some(p => String(p.book_id) === String(book?.id)) ? 'Open in My Books' : 'Buy book'}</Primary></>;
  else if (screen === 'pay') content = <><Back onClick={() => go('book',`/book/${book?.id}`)}/><h1 className={title}>Pay to download</h1><div className={cx(card,'flex items-center gap-3 p-[14px]')}>{book && <BookCover book={book} className="h-[88px] w-16 shrink-0 p-1.5 text-[11px]"/>}<div><strong>{book?.title}</strong><div className={label}>Written by {book?.author}</div></div></div><div className={cx(card,'flex flex-col gap-3 p-4')}><div className="flex justify-between"><span className={label}>Book</span><span>{price}</span></div><div className="h-px w-full bg-[var(--color-border)]"/><div className="flex justify-between text-lg font-bold"><span>Total</span><span>{price}</span></div></div><p className={label}>Pay once by bank transfer. Paystack will give you a temporary account for this book.</p><ErrorLine>{error}</ErrorLine><div className="grow"/><Primary onClick={startPayment} disabled={busy}>{busy ? 'Please wait...' : `Pay ${price}`}</Primary></>;
  else if (screen === 'payment-wait') content = paymentChannel === 'card' ? <><Logo/><div><h1 className={title}>Confirming card payment</h1><p className={cx(label,'mt-1')}>Learnly will open your book after Paystack confirms your payment.</p></div><ErrorLine>{error}</ErrorLine><div className="grow"/><Secondary onClick={retryPaymentCheck} disabled={busy}>{busy ? 'Checking...' : 'Check payment'}</Secondary></> : <><Logo/><div><h1 className={title}>Transfer to this account</h1><p className={cx(label,'mt-1')}>Use your bank app to send exactly {price}. This account is only for this book purchase.</p></div>{transfer && <div className={cx(card,'flex flex-col gap-3 p-4')}><div className="flex justify-between gap-3"><span className={label}>Bank</span><strong>{transfer.bank_name}</strong></div><div className="flex justify-between gap-3"><span className={label}>Account name</span><strong className="text-right">{transfer.account_name}</strong></div><div className="flex justify-between gap-3"><span className={label}>Account number</span><strong className="select-all text-right text-lg">{transfer.account_number}</strong></div>{transferExpiresAt && <p className={label}>Time remaining: <strong className="text-[var(--color-text)]">{formatCountdown(transferSecondsLeft)}</strong><span className="block">Account expires at {new Date(transferExpiresAt).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})}.</span></p>}</div>}<p className={label}>After you transfer, Learnly will confirm it and open your book here. Do not send money to a different account.</p><ErrorLine>{error}</ErrorLine><div className="grow"/><Secondary onClick={retryPaymentCheck} disabled={busy}>{busy ? 'Checking...' : 'I have paid - check again'}</Secondary></>;
  else if (screen === 'done') content = <><div className="grow"/><div className="grid h-[72px] w-[72px] place-items-center rounded-[var(--radius-card)] bg-[image:var(--gradient-accent)] text-3xl text-[var(--color-onAccent)]">✓</div><div><h1 className={title}>Payment received</h1><p className={cx(label,'mt-1')}>Your book is ready to read inside Learnly.</p></div><div className={cx(card,'flex items-center gap-3 p-4')}><strong>{book?.title}</strong><span className={cx(label,'ml-auto')}>Purchased</span></div><div className="grow"/><Primary onClick={async () => { if (!hasPin) { setPinStep(1); go('pin-create','/pin/create'); } else await loadPurchases(); }}>Continue to My Books</Primary></>;
  else if (screen === 'pin-create') content = <><Logo/><div><h1 className={title}>{pinStep === 1 ? 'Create your PIN' : 'Confirm your PIN'}</h1><p className={cx(label,'mt-1')}>{pinStep === 1 ? 'You will use this PIN to open all your books.' : 'Enter it again to confirm.'}</p></div>{pinBoxes}<ErrorLine>{error}</ErrorLine>{keypad}</>;
  else if (screen === 'pin-enter') content = <><Logo/><div><h1 className={title}>Enter your PIN</h1><p className={cx(label,'mt-1')}>Open {book?.title}.</p></div>{pinBoxes}{pinOpeningStatus}<ErrorLine>{error}</ErrorLine>{Date.now() < lockedUntil ? <p className={label}>Too many tries. Try again in 15 minutes.</p> : <button onClick={beginReset} disabled={pinSubmitting || openingBook} className="min-h-11 self-start underline underline-offset-4">Forgot PIN?</button>}{keypad}</>;
  else if (screen === 'forgot') content = <><Back onClick={() => go('pin-enter','/pin/enter')}/><h1 className={title}>Reset your PIN</h1><div className={cx(card,'p-[14px]')}>Contact us and we will help you reset your PIN.</div><div className="grow"/><Primary onClick={contactSupport}>Contact support</Primary></>;
  else if (screen === 'library') content = <><Logo/><div><h1 className={title}>My Books</h1><p className={cx(label,'mt-1')}>Read them anytime, even without data.</p></div>{purchases.length ? <div className="flex flex-col gap-4">{purchases.map(p => { const item = p.book || books.find(b => String(b.id) === String(p.book_id)); if (!item) return null; return <div key={p.id || item.id} className={cx(card,'flex items-center gap-3 p-3')}><BookCover book={item} className="h-[76px] w-14 shrink-0 p-1.5 text-[10px]"/><div className="min-w-0 flex-1"><strong>{item.title}</strong><div className={label}>{item.author}</div><div className="text-xs text-[var(--color-muted)]">Read inside Learnly</div></div><Primary onClick={() => { setBook(item); setPin(''); setPinSubmitting(false); setOpeningBook(false); setTries(5); setLockedUntil(0); go('pin-enter','/pin/enter'); }} className="h-11 min-h-11 w-[84px] px-2 text-[var(--size-small)]">Open</Primary></div>; })}</div> : <><p className={label}>You have no books yet.</p><Secondary onClick={() => { go('store','/'); loadBooks(); }}>Go to Store</Secondary></>}{nav('library')}</>;
  else if (screen === 'reader') {
    content = <><header className="grid h-14 shrink-0 grid-cols-[44px_1fr_auto] items-center gap-[10px] px-3" style={{paddingTop:'env(safe-area-inset-top)'}}><Back onClick={() => { setReaderPdfData(null); setReaderKey(null); loadPurchases(); }}/><strong className="truncate text-center">{book?.title}</strong><span className={label}>{page} / {pageCount || book?.page_count || 0}</span></header><section className={cx('min-h-0 flex-1 overflow-hidden',blurred && 'reader-blurred')} onContextMenu={event=>event.preventDefault()}>{readerFallbackError && <div role="alert" className="absolute z-20 bg-[var(--color-bg)] px-3 py-2 text-sm">{readerFallbackError}</div>}{readerPdfData ? <ProtectedPdfReader encryptedPdf={readerPdfData} bookKey={readerKey} fullName={user?.full_name} phone={user?.phone} onPageChange={setReaderPage} onFallback={openImageFallback}/> : <div className={cx(card,'relative flex min-h-full flex-col gap-[14px] overflow-hidden p-[22px]')} onTouchStart={e => { e.currentTarget.dataset.x = String(e.touches[0].clientX); }} onTouchEnd={e => { const delta = Number(e.currentTarget.dataset.x) - e.changedTouches[0].clientX; if (delta > 40) setPage(p => Math.min(pageCount,p+1)); if (delta < -40) setPage(p => Math.max(1,p-1)); }}><EncryptedPageCanvas bookId={String(book?.id)} pageNumber={pages[page-1]?.page_number || page} bookKey={readerKey} fullName={user?.full_name} phone={user?.phone}/><button aria-label="Previous page" onClick={() => setPage(p => Math.max(1,p-1))} className="absolute inset-y-0 left-0 w-1/4"/><button aria-label="Next page" onClick={() => setPage(p => Math.min(pageCount,p+1))} className="absolute inset-y-0 right-0 w-1/4"/></div>}</section></>;
  }
  else if (screen === 'admin-login') content = <><Logo/><h1 className={title}>Admin</h1><Field label="Email" type="email" value={adminValues.email} onChange={e => setAdminValue('email',e.target.value)} autoComplete="username"/><Field label="Password" type="password" value={adminValues.password} onChange={e => setAdminValue('password',e.target.value)} autoComplete="current-password"/><ErrorLine>{error}</ErrorLine><div className="grow"/><Primary onClick={submitAdminLogin} disabled={busy}>{busy ? 'Please wait...' : 'Log in'}</Primary></>;
  else if (screen === 'admin-books') content = <><header className="flex items-center justify-between"><h1 className={title}>Books</h1><Secondary onClick={adminLogout} className="h-11 min-h-11 w-auto px-4">Log out</Secondary></header>{adminBooks.length ? <div className="flex flex-col gap-4">{adminBooks.map(item => <button type="button" key={item.id} onClick={() => openBookEditor(item)} className={cx(card,'flex w-full items-center gap-3 p-3 text-left')}><BookCover book={item} className="h-[76px] w-14 shrink-0 p-1.5 text-[10px]"/><div className="min-w-0 flex-1"><strong>{item.title}</strong><div className={label}>{item.author}</div><div className="text-[var(--size-small)] font-semibold">{money(item.price_kobo)}</div></div></button>)}</div> : <p className={label}>No books yet.</p>}<div className="mt-auto"><Primary onClick={() => { setEditingBookId(null); setError(''); setBookForm({title:'',author:'',description:'',price:''}); setCoverFile(null); setPdfFile(null); go('admin-add','/admin/books/new'); }}>Add book</Primary></div>{adminNav('books')}</>;
  else if (screen === 'admin-add') content = <><Back onClick={() => showAdminBooks()}/><h1 className={title}>{editingBookId ? 'Edit book' : 'Add book'}</h1><Field label="Title" value={bookForm.title} onChange={e => setBookValue('title',e.target.value)}/><Field label="Author" value={bookForm.author} onChange={e => setBookValue('author',e.target.value)}/><label className="flex flex-col gap-[6px] text-[var(--size-small)] text-[var(--color-muted)]">Description (optional)<textarea value={bookForm.description} onChange={e => setBookValue('description',e.target.value)} className="min-h-[104px] w-full resize-y rounded-[var(--radius-button)] border border-[var(--color-borderStrong)] bg-[var(--color-surface)] p-[14px] text-[var(--size-body)] text-[var(--color-text)]"/></label><Field label="Price in naira" value={bookForm.price} onChange={e => { if (/^\d*(?:\.\d{0,2})?$/.test(e.target.value)) setBookValue('price',e.target.value); }}/><label className="flex flex-col gap-[6px] text-[var(--size-small)] text-[var(--color-muted)]">Cover picture{editingBookId ? ' (optional; leave blank to keep current)' : ''}<input type="file" accept="image/*" onChange={e => setCoverFile(e.target.files?.[0] || null)} className="min-h-[var(--size-button)] w-full rounded-[var(--radius-button)] border border-[var(--color-borderStrong)] bg-[var(--color-surface)] p-[10px] text-[var(--color-text)]"/></label><label className="flex flex-col gap-[6px] text-[var(--size-small)] text-[var(--color-muted)]">Book file{editingBookId ? ' (optional; leave blank to keep current)' : ''}<input type="file" accept="application/pdf,.pdf" onChange={e => setPdfFile(e.target.files?.[0] || null)} className="min-h-[var(--size-button)] w-full rounded-[var(--radius-button)] border border-[var(--color-borderStrong)] bg-[var(--color-surface)] p-[10px] text-[var(--color-text)]"/></label><ErrorLine>{error}</ErrorLine><div className="mt-auto flex flex-col gap-2"><Primary onClick={publishBook} disabled={busy}>{busy ? 'Please wait...' : editingBookId ? 'Save changes' : 'Publish book'}</Primary>{editingBookId && <Secondary onClick={deleteAdminBook} disabled={busy}>Delete book</Secondary>}</div></>;
  else if (screen === 'admin-buys') content = <><header className="flex items-center justify-between"><h1 className={title}>Buys</h1><Secondary onClick={adminLogout} className="h-11 min-h-11 w-auto px-4">Log out</Secondary></header>{buys.length ? <div className="flex flex-col gap-4">{buys.map((purchase,index) => <article key={purchase.id || index} className={cx(card,'flex flex-col gap-1 p-4')}><strong>{purchase.student_name}</strong><span className={label}>{purchase.student_phone}</span><span>{purchase.book_title}</span><strong>{money(purchase.price_paid_kobo)}</strong><span className={label}>{new Date(purchase.created_at).toLocaleDateString()}</span></article>)}</div> : <p className={label}>No buys yet.</p>}{adminNav('buys')}</>;
  else content = <><Logo/><h1 className={title}>Books</h1></>;

  return <main className={screen === 'reader' ? 'fixed inset-0 z-30 flex h-[100dvh] w-full flex-col gap-0 overflow-hidden bg-[var(--color-bg)] text-[var(--color-text)] print:hidden' : 'learnly-shell text-[var(--color-text)]'}>{content}{dialog === 'app-only' && <div className="fixed inset-0 z-50 grid place-items-center bg-black/70 p-6"><section className={cx(card,'flex w-full max-w-[350px] flex-col gap-4 p-[22px]')} role="dialog" aria-modal="true"><p>Open this book in the Learnly app.</p><Primary onClick={() => setDialog('')}>Download the app</Primary><Secondary onClick={() => { setDialog(''); go('library','/library'); }}>Close</Secondary></section></div>}{sessionReplaced ? <div className="fixed inset-0 z-[70] grid place-items-center bg-black/70 p-6"><section className={cx(card,'flex w-full max-w-[350px] flex-col gap-4 p-[22px]')} role="alertdialog" aria-modal="true"><p>You were logged out because your account was opened on another phone.</p><Primary onClick={() => { setSessionReplaced(false);setOfflineReconnect(false);setUser(null);setPin('');go('login','/login'); }}>Log in</Primary></section></div> : offlineReconnect ? <div className="fixed inset-0 z-[70] grid place-items-center bg-black/70 p-6"><section className={cx(card,'flex w-full max-w-[350px] flex-col gap-4 p-[22px]')} role="alertdialog" aria-modal="true"><p>Connect to the internet to keep reading.</p><Primary onClick={retryOfflineRead} disabled={busy}>Try again</Primary></section></div> : null}</main>;
}
