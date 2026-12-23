import { useEffect, useRef, useState } from 'react';
import { Play, Ticket } from 'lucide-react';

type CursorMode = 'default' | 'trailer' | 'book' | 'pointer';

interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  color: string;
}

export function CustomCursor() {
  const [enabled, setEnabled] = useState(false);
  const [mode, setMode] = useState<CursorMode>('default');
  const [visible, setVisible] = useState(false);
  const cursorRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const finePointer = window.matchMedia?.('(pointer: fine) and (hover: hover)').matches ?? false;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    const hasTouch = 'ontouchstart' in window && navigator.maxTouchPoints > 0 && !finePointer;
    if (!finePointer || hasTouch || reduced) {
      return;
    }

    setEnabled(true);
    document.body.classList.add('mm-custom-cursor');

    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d') || null;
    const sparks: Spark[] = [];
    const target = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    const current = { x: target.x, y: target.y };
    let lastEmit = 0;
    let rafId = 0;

    const resize = () => {
      if (!canvas) return;
      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
    };
    resize();
    window.addEventListener('resize', resize);

    const resolveMode = (el: EventTarget | null): CursorMode => {
      if (!(el instanceof Element)) return 'default';
      if (el.closest('[data-cursor="trailer"]')) return 'trailer';
      if (el.closest('[data-cursor="book"]')) return 'book';
      if (el.closest('button, a, [role="button"], input, select')) return 'pointer';
      return 'default';
    };

    const onMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      target.x = e.clientX;
      target.y = e.clientY;
      setVisible(true);
      setMode(resolveMode(e.target));

      const now = performance.now();
      if (now - lastEmit > 24 && sparks.length < 48) {
        lastEmit = now;
        sparks.push({
          x: e.clientX,
          y: e.clientY,
          vx: (Math.random() - 0.5) * 1.4,
          vy: (Math.random() - 0.7) * 1.6,
          life: 1,
          maxLife: 0.45 + Math.random() * 0.25,
          size: 1.5 + Math.random() * 2.2,
          color: Math.random() > 0.42 ? '#f02aa6' : '#f4c44e',
        });
      }
    };

    const onLeave = () => setVisible(false);
    window.addEventListener('pointermove', onMove, { passive: true });
    document.addEventListener('mouseleave', onLeave);

    let lastTime = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;

      current.x += (target.x - current.x) * 0.28;
      current.y += (target.y - current.y) * 0.28;

      if (cursorRef.current) {
        cursorRef.current.style.transform = `translate3d(${current.x}px, ${current.y}px, 0) translate(-50%, -50%)`;
      }

      if (ctx && canvas) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        for (let i = sparks.length - 1; i >= 0; i -= 1) {
          const s = sparks[i];
          s.x += s.vx;
          s.y += s.vy;
          s.life -= dt / s.maxLife;
          if (s.life <= 0) {
            sparks.splice(i, 1);
            continue;
          }
          ctx.globalAlpha = s.life * 0.85;
          ctx.fillStyle = s.color;
          ctx.beginPath();
          ctx.arc(s.x, s.y, s.size * s.life, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
      }

      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(rafId);
      document.body.classList.remove('mm-custom-cursor');
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', onMove);
      document.removeEventListener('mouseleave', onLeave);
    };
  }, []);

  if (!enabled) return null;

  const isSpecial = mode === 'trailer' || mode === 'book';

  return (
    <>
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className="fixed inset-0 z-[90] pointer-events-none no-print"
      />
      <div
        ref={cursorRef}
        aria-hidden="true"
        className={`fixed top-0 left-0 z-[91] pointer-events-none transition-[opacity,width,height,background-color,border-color] duration-150 flex items-center justify-center rounded-full no-print ${
          visible ? 'opacity-100' : 'opacity-0'
        } ${
          isSpecial
            ? mode === 'trailer'
              ? 'w-14 h-14 bg-[#f02aa6]/90 text-white border border-white/50 shadow-[0_0_28px_rgba(240,42,166,0.75)]'
              : 'w-14 h-14 bg-[#f4c44e]/95 text-[#120820] border border-white/60 shadow-[0_0_28px_rgba(244,196,78,0.7)]'
            : mode === 'pointer'
              ? 'w-9 h-9 bg-[#f02aa6]/20 border border-[#f4c44e]/85 shadow-[0_0_22px_rgba(240,42,166,0.55)]'
              : 'w-6 h-6 bg-[#f02aa6]/15 border border-[#f02aa6]/75 shadow-[0_0_18px_rgba(240,42,166,0.5)]'
        }`}
      >
        {mode === 'trailer' && <Play className="w-5 h-5 fill-current ml-0.5" />}
        {mode === 'book' && <Ticket className="w-5 h-5" />}
        {!isSpecial && <span className="w-1.5 h-1.5 rounded-full bg-[#f4c44e]" />}
      </div>
    </>
  );
}
