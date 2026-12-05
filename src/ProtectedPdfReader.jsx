import { useCallback, useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf';

pdfjsLib.GlobalWorkerOptions.workerSrc = `${process.env.PUBLIC_URL}/pdf.worker.min.js`;

function distance(touches) {
  const dx = touches[0].clientX - touches[1].clientX;
  const dy = touches[0].clientY - touches[1].clientY;
  return Math.hypot(dx, dy);
}

function PdfPage({ pdf, number, width, zoom, fullName, phone, scrollRef, onFailure, onRendered }) {
  const slotRef = useRef(null);
  const canvasRef = useRef(null);
  const [nearView, setNearView] = useState(false);

  useEffect(() => {
    const slot = slotRef.current;
    if (!slot || !('IntersectionObserver' in window)) { setNearView(true); return undefined; }
    const observer = new IntersectionObserver(entries => setNearView(entries.some(entry => entry.isIntersecting)), { root: scrollRef.current, rootMargin: '900px 0px' });
    observer.observe(slot);
    return () => observer.disconnect();
  }, [scrollRef]);

  useEffect(() => {
    let cancelled = false;
    let renderTask;
    let page;
    let slowTimer;
    const canvas = canvasRef.current;
    if (!nearView || !canvas || !pdf || !width) return undefined;
    (async () => {
      page = await pdf.getPage(number);
      if (cancelled) return;
      slowTimer = window.setTimeout(() => { if (!cancelled) onFailure('This PDF page is taking too long to render.', number); }, 15_000);
      const unitViewport = page.getViewport({ scale: 1 });
      const cssWidth = Math.max(1, width * zoom);
      const viewport = page.getViewport({ scale: cssWidth / unitViewport.width });
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      const areaScale = Math.min(1, Math.sqrt(16_000_000 / (viewport.width * viewport.height * dpr * dpr)));
      const renderScale = dpr * areaScale;
      canvas.width = Math.max(1, Math.ceil(viewport.width * renderScale));
      canvas.height = Math.max(1, Math.ceil(viewport.height * renderScale));
      canvas.style.width = `${Math.ceil(viewport.width)}px`;
      canvas.style.height = `${Math.ceil(viewport.height)}px`;
      const context = canvas.getContext('2d', { alpha: false });
      if (!context) throw new Error('This browser cannot draw the protected PDF page.');
      renderTask = page.render({ canvasContext: context, viewport, transform: [renderScale, 0, 0, renderScale, 0, 0] });
      await renderTask.promise;
      window.clearTimeout(slowTimer);
      if (cancelled) return;
      onRendered(number);
      context.save();
      context.globalAlpha = 0.19;
      context.fillStyle = '#777777';
      context.font = `bold ${Math.max(18, Math.floor(canvas.width * 0.025))}px sans-serif`;
      context.textAlign = 'center';
      context.translate(canvas.width / 2, canvas.height / 2);
      context.rotate(-Math.PI / 6);
      const mark = `${fullName || 'Learnly reader'}  ${phone || ''}`.trim();
      for (let y = -canvas.height; y < canvas.height; y += Math.max(100, Math.floor(canvas.height * 0.2))) context.fillText(mark, 0, y, canvas.width * 1.5);
      context.restore();
    })().catch(error => {
      if (!cancelled && error?.name !== 'RenderingCancelledException') { console.error('Learnly PDF page render failed:', error); onFailure('This PDF page could not render.', number); }
    });
    return () => {
      cancelled = true;
      window.clearTimeout(slowTimer);
      renderTask?.cancel();
      page?.cleanup();
      if (canvas) { canvas.width = 0; canvas.height = 0; }
    };
  }, [fullName, nearView, number, onFailure, onRendered, pdf, phone, width, zoom]);

  return <div ref={slotRef} className="w-full select-none" onContextMenu={event => event.preventDefault()} style={{ minHeight: width ? `${Math.round(width * 1.42 * zoom)}px` : '70vh' }}><canvas ref={canvasRef} aria-label={`Page ${number}`} className="block select-none" draggable="false" /></div>;
}

export default function ProtectedPdfReader({ encryptedPdf, bookKey, fullName, phone, onPageChange, onFallback }) {
  const scrollRef = useRef(null);
  const pinchRef = useRef({ distance: 0, zoom: 1 });
  const [pdf, setPdf] = useState(null);
  const [message, setMessage] = useState('Opening book…');
  const [width, setWidth] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [count, setCount] = useState(0);
  const [failed, setFailed] = useState(false);
  const slowPageRef = useRef(null);
  const handleFailure = useCallback((reason, number) => { if (reason.includes('taking too long')) slowPageRef.current = number; setMessage(reason); setFailed(true); }, []);
  const handleRendered = useCallback(number => { if (slowPageRef.current === number) { slowPageRef.current = null; setMessage(''); setFailed(false); } }, []);

  useEffect(() => {
    let cancelled = false;
    let task;
    let loadTimer;
    setPdf(null);
    setFailed(false);
    setMessage('Opening book…');
    try {
      task = pdfjsLib.getDocument({ data: new Uint8Array(encryptedPdf), isEvalSupported: false, useSystemFonts: true });
      loadTimer = window.setTimeout(() => { if (!cancelled) { slowPageRef.current = 'load'; setMessage('This PDF is taking too long to open.'); setFailed(true); } }, 15_000);
      task.promise.then(document => {
        window.clearTimeout(loadTimer);
        if (cancelled) { document.destroy(); return; }
        if (slowPageRef.current === 'load') { slowPageRef.current = null; setFailed(false); }
        setPdf(document);
        setCount(document.numPages);
        onPageChange(1);
        setMessage('');
      }).catch(error => { window.clearTimeout(loadTimer); if (!cancelled) { setMessage(error?.message || 'Could not open this PDF.'); setFailed(true); } });
    } catch (error) { window.clearTimeout(loadTimer); setMessage(error?.message || 'Could not open this PDF.'); setFailed(true); }
    return () => { cancelled = true; window.clearTimeout(loadTimer); task?.destroy(); };
  }, [encryptedPdf, onPageChange]);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return undefined;
    const measure = () => setWidth(Math.max(1, element.clientWidth));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return undefined;
    const start = event => {
      if (event.touches.length === 2) pinchRef.current = { distance: distance(event.touches), zoom };
    };
    const move = event => {
      if (event.touches.length !== 2 || !pinchRef.current.distance) return;
      event.preventDefault();
      const next = Math.max(1, Math.min(3, pinchRef.current.zoom * distance(event.touches) / pinchRef.current.distance));
      setZoom(Math.round(next * 20) / 20);
    };
    const end = () => { pinchRef.current.distance = 0; };
    element.addEventListener('touchstart', start, { passive: true });
    element.addEventListener('touchmove', move, { passive: false });
    element.addEventListener('touchend', end, { passive: true });
    element.addEventListener('touchcancel', end, { passive: true });
    return () => {
      element.removeEventListener('touchstart', start);
      element.removeEventListener('touchmove', move);
      element.removeEventListener('touchend', end);
      element.removeEventListener('touchcancel', end);
    };
  }, [zoom]);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element || !pdf || !('IntersectionObserver' in window)) return undefined;
    const observer = new IntersectionObserver(entries => {
      const visible = entries.filter(entry => entry.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
      const number = Number(visible?.target?.dataset?.pageNumber);
      if (number) onPageChange(number);
    }, { root: element, threshold: [0.2, 0.5, 0.8] });
    element.querySelectorAll('[data-page-number]').forEach(slot => observer.observe(slot));
    return () => observer.disconnect();
  }, [onPageChange, pdf]);

  return <div ref={scrollRef} className="h-full w-full overflow-auto overscroll-contain bg-[var(--color-bg)]" onContextMenu={event => event.preventDefault()} style={{ touchAction: 'pan-y', WebkitUserSelect: 'none', userSelect: 'none' }}>
    {message && <div role="status" className="sticky top-0 z-10 bg-[var(--color-bg)] px-3 py-4 text-center text-sm text-[var(--color-muted)]">{message}{failed && <button type="button" onClick={onFallback} className="ml-2 underline underline-offset-4">Open page-image backup</button>}</div>}
    {pdf && Array.from({ length: count }, (_, index) => <div key={index + 1} data-page-number={index + 1}><PdfPage pdf={pdf} number={index + 1} width={width} zoom={zoom} fullName={fullName} phone={phone} scrollRef={scrollRef} onFailure={handleFailure} onRendered={handleRendered} /></div>)}
  </div>;
}
