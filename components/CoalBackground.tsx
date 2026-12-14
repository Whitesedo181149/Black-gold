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
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = width * dpr;
      canvas.height = height * dpr;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const particles: EmberParticle[] = [];
    const count = Math.min(85, Math.max(38, Math.floor((width * height) / 22000)));
    for (let i = 0; i < count; i++) {
      const x = Math.random() * width;
      const y = Math.random() * height;
      const isEmber = i % 3 !== 0;
      particles.push({
        x,
        y,
        baseX: x,
        baseY: y,
        vx: (Math.random() - 0.5) * 0.25,
        vy: isEmber ? -(0.12 + Math.random() * 0.28) : (Math.random() - 0.5) * 0.14,
        size: isEmber ? 1.2 + Math.random() * 2.4 : 4 + Math.random() * 8,
        alpha: isEmber ? 0.25 + Math.random() * 0.45 : 0.12 + Math.random() * 0.2,
        phase: Math.random() * Math.PI * 2,
        kind: isEmber ? 'ember' : 'shard',
      });
    }

    const onPointerMove = (e: PointerEvent) => {
      pointerRef.current.targetX = e.clientX / Math.max(1, width);
      pointerRef.current.targetY = e.clientY / Math.max(1, height);
      pointerRef.current.active = true;
    };

    const onPointerLeave = () => {
      pointerRef.current.active = false;
      pointerRef.current.targetX = 0.5;
      pointerRef.current.targetY = 0.5;
    };

    window.addEventListener('resize', resize);
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerleave', onPointerLeave);

    let frameId = 0;
    let tick = 0;

    const render = () => {
      tick += 0.016;
      const ptr = pointerRef.current;
      ptr.x += (ptr.targetX - ptr.x) * 0.06;
      ptr.y += (ptr.targetY - ptr.y) * 0.06;

      // Smooth GPU-composited parallax movement of the cracked coal stone backdrop
      if (textureRef.current) {
        const offsetX = (ptr.x - 0.5) * -28;
        const offsetY = (ptr.y - 0.5) * -22;
        const tiltX = (ptr.y - 0.5) * 2.2;
        const tiltY = (ptr.x - 0.5) * -2.2;
        textureRef.current.style.transform = `translate3d(${offsetX.toFixed(2)}px, ${offsetY.toFixed(
          2,
        )}px, 0) scale(1.08) perspective(1100px) rotateX(${tiltX.toFixed(2)}deg) rotateY(${tiltY.toFixed(2)}deg)`;
      }

      ctx.clearRect(0, 0, width, height);

      const px = ptr.x * width;
      const py = ptr.y * height;

      // Warm golden coal-fissure glow following cursor movement
      const glowRadius = ptr.active ? 260 : 180;
      const radial = ctx.createRadialGradient(px, py, 0, px, py, glowRadius);
      radial.addColorStop(0, ptr.active ? 'rgba(243, 198, 79, 0.15)' : 'rgba(212, 175, 55, 0.06)');
      radial.addColorStop(0.45, 'rgba(196, 128, 22, 0.05)');
      radial.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = radial;
      ctx.fillRect(0, 0, width, height);

      for (const p of particles) {
        p.x += p.vx;
        p.y += p.vy;

        // Coal shards and embers react organically when cursor roams nearby
        const dx = p.x - px;
        const dy = p.y - py;
        const dist = Math.hypot(dx, dy);
        if (dist < 170 && dist > 1) {
          const force = ((170 - dist) / 170) * (p.kind === 'shard' ? 0.65 : 0.95);
          p.x += (dx / dist) * force;
          p.y += (dy / dist) * force;
        }

        if (p.y < -20) p.y = height + 20;
        if (p.y > height + 20) p.y = -20;
        if (p.x < -20) p.x = width + 20;
        if (p.x > width + 20) p.x = -20;

        const proximityBoost = dist < 210 ? ((210 - dist) / 210) * 0.55 : 0;
        const pulse = 0.7 + 0.3 * Math.sin(tick * 2 + p.phase);

        if (p.kind === 'ember') {
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.size * (1 + proximityBoost * 0.5), 0, Math.PI * 2);
          ctx.fillStyle = `rgba(245, 198, 69, ${Math.min(0.9, p.alpha * pulse + proximityBoost)})`;
          ctx.fill();
        } else {
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(p.phase + tick * 0.15);
          ctx.fillStyle = `rgba(24, 24, 28, ${Math.min(0.85, 0.55 + proximityBoost)})`;
          ctx.strokeStyle = `rgba(212, 175, 55, ${0.12 + proximityBoost * 0.45})`;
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
