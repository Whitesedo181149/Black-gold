'use client';

import { useEffect, useRef } from 'react';
import { usePlatform } from './PlatformProvider';
import { DEFAULT_COAL_BG_URL } from '@/lib/default-cms';

interface EmberParticle {
  x: number;
  y: number;
  baseX: number;
  baseY: number;
  vx: number;
  vy: number;
  size: number;
  alpha: number;
  phase: number;
  kind: 'shard' | 'ember';
}

export function CoalBackground() {
  const { settings } = usePlatform();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textureRef = useRef<HTMLDivElement | null>(null);
  const pointerRef = useRef({ x: 0.5, y: 0.5, targetX: 0.5, targetY: 0.5, active: false });

  const bgUrl = settings.backgroundImageUrl || DEFAULT_COAL_BG_URL;

  useEffect(() => {
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) return;

    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return;

    const isTouchOrSmall =
      window.matchMedia('(pointer: coarse)').matches || window.innerWidth < 768;

    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, isTouchOrSmall ? 1.25 : 1.5);

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      const smallNow = window.matchMedia('(pointer: coarse)').matches || width < 768;
      dpr = Math.min(window.devicePixelRatio || 1, smallNow ? 1.25 : 1.5);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const particles: EmberParticle[] = [];
    const count = isTouchOrSmall
      ? 22
      : Math.min(64, Math.max(32, Math.floor((width * height) / 28000)));
    for (let i = 0; i < count; i++) {
      const x = Math.random() * width;
      const y = Math.random() * height;
      const isEmber = i % 3 !== 0;
      particles.push({
        x,
        y,
        baseX: x,
        baseY: y,
        vx: (Math.random() - 0.5) * 0.22,
        vy: isEmber ? -(0.1 + Math.random() * 0.24) : (Math.random() - 0.5) * 0.12,
        size: isEmber ? 1.2 + Math.random() * 2.2 : 4 + Math.random() * 7,
        alpha: isEmber ? 0.25 + Math.random() * 0.45 : 0.12 + Math.random() * 0.18,
        phase: Math.random() * Math.PI * 2,
        kind: isEmber ? 'ember' : 'shard',
      });
    }

    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      pointerRef.current.targetX = e.clientX / Math.max(1, width);
      pointerRef.current.targetY = e.clientY / Math.max(1, height);
      pointerRef.current.active = true;
    };

    const onPointerLeave = () => {
      pointerRef.current.active = false;
      pointerRef.current.targetX = 0.5;
      pointerRef.current.targetY = 0.5;
    };

    let frameId = 0;
    let tick = 0;
    let lastTime = 0;
    const minFrameInterval = isTouchOrSmall ? 33 : 16; // ~30fps smooth ambient on mobile, 60fps desktop

    const render = (now: number) => {
      if (document.hidden) {
        frameId = requestAnimationFrame(render);
        return;
      }
      if (now - lastTime < minFrameInterval) {
        frameId = requestAnimationFrame(render);
        return;
      }
      lastTime = now;
      tick += 0.016;

      const ptr = pointerRef.current;
      ptr.x += (ptr.targetX - ptr.x) * 0.06;
      ptr.y += (ptr.targetY - ptr.y) * 0.06;

      // Smooth GPU-composited parallax movement only on non-touch desktop screens
      if (textureRef.current && !isTouchOrSmall) {
        const offsetX = (ptr.x - 0.5) * -24;
        const offsetY = (ptr.y - 0.5) * -18;
        const tiltX = (ptr.y - 0.5) * 1.8;
        const tiltY = (ptr.x - 0.5) * -1.8;
        textureRef.current.style.transform = `translate3d(${offsetX.toFixed(2)}px, ${offsetY.toFixed(
          2,
        )}px, 0) scale(1.06) perspective(1100px) rotateX(${tiltX.toFixed(2)}deg) rotateY(${tiltY.toFixed(2)}deg)`;
      }

      ctx.clearRect(0, 0, width, height);

      const px = ptr.x * width;
      const py = ptr.y * height;

      if (!isTouchOrSmall) {
        const glowRadius = ptr.active ? 240 : 170;
        const radial = ctx.createRadialGradient(px, py, 0, px, py, glowRadius);
        radial.addColorStop(0, ptr.active ? 'rgba(243, 198, 79, 0.14)' : 'rgba(212, 175, 55, 0.06)');
        radial.addColorStop(0.45, 'rgba(196, 128, 22, 0.04)');
        radial.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = radial;
        ctx.fillRect(0, 0, width, height);
      }

      for (const p of particles) {
        p.x += p.vx;
        p.y += p.vy;

        let dist = 9999;
        if (!isTouchOrSmall) {
          const dx = p.x - px;
          const dy = p.y - py;
          dist = Math.hypot(dx, dy);
          if (dist < 160 && dist > 1) {
            const force = ((160 - dist) / 160) * (p.kind === 'shard' ? 0.6 : 0.9);
            p.x += (dx / dist) * force;
            p.y += (dy / dist) * force;
          }
        }

        if (p.y < -20) p.y = height + 20;
        if (p.y > height + 20) p.y = -20;
        if (p.x < -20) p.x = width + 20;
        if (p.x > width + 20) p.x = -20;

        const proximityBoost = !isTouchOrSmall && dist < 200 ? ((200 - dist) / 200) * 0.5 : 0;
        const pulse = 0.7 + 0.3 * Math.sin(tick * 2 + p.phase);

        if (p.kind === 'ember') {
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.size * (1 + proximityBoost * 0.45), 0, Math.PI * 2);
          ctx.fillStyle = `rgba(245, 198, 69, ${Math.min(0.9, p.alpha * pulse + proximityBoost)})`;
          ctx.fill();
        } else {
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(p.phase + tick * 0.15);
          ctx.fillStyle = `rgba(24, 24, 28, ${Math.min(0.85, 0.55 + proximityBoost)})`;
          ctx.strokeStyle = `rgba(212, 175, 55, ${0.12 + proximityBoost * 0.4})`;
          ctx.lineWidth = 0.8;
          ctx.beginPath();
          ctx.moveTo(-p.size, -p.size * 0.4);
          ctx.lineTo(p.size * 0.5, -p.size * 0.8);
          ctx.lineTo(p.size, p.size * 0.5);
          ctx.lineTo(-p.size * 0.4, p.size * 0.7);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        }
      }

      frameId = requestAnimationFrame(render);
    };

    window.addEventListener('resize', resize, { passive: true });
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerleave', onPointerLeave, { passive: true });

    frameId = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(frameId);
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerleave', onPointerLeave);
    };
  }, []);

  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-0 overflow-hidden bg-[#060608]">
      {/* Cracked Coal & Glowing Golden Vein Base Layer */}
      <div
        ref={textureRef}
        className="coal-motion-layer absolute inset-0 opacity-55 will-change-transform"
      >
        <img
          src={bgUrl}
          alt=""
          className="h-full w-full object-cover object-center"
        />
      </div>
      {/* Deep Obsidian Contrast Vignette for Legibility */}
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_50%_20%,rgba(14,14,18,0.45)_0%,rgba(6,6,8,0.86)_75%,rgba(5,5,7,0.96)_100%)]" />
      {/* Interactive Reactive Coal Shards & Golden Embers Canvas */}
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />
    </div>
  );
}
