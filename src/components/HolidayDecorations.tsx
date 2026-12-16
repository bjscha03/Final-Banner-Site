import React, { useEffect, useRef, useState } from 'react';
import snowflake from './holiday-snow.svg';
import styles from './PromoBanner.module.css';

const TURN = 2 * Math.PI;

export default function HolidayDecorations() {
  const trim = useRef<HTMLDivElement>(null);
  const [{ width, height }, setSize] = useState({ width: 0, height: 0 });
  const flakeCount = Math.min(120, Math.ceil(width * height / 1250));
  const bulbsPerEdge = Math.min(96, Math.ceil(width / 30));

  useEffect(() => {
    const bar = trim.current!;
    const measure = () => setSize({ width: bar.clientWidth, height: bar.clientHeight });
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!width || !height) return;
    const bar = trim.current!;
    const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const flakes = Array.from(bar.querySelectorAll('img'), (element, i) => {
      const size = 11 + Math.random() * 11;
      element.style.width = element.style.height = size + 'px';
      element.style.opacity = String(0.58 + Math.random() * 0.42);
      return {
        element, size,
        x: (i + Math.random()) * width / flakeCount - size / 2,
        y: Math.random() * (height + size),
        speed: 22 + Math.random() * 22,
        phase: Math.random() * TURN,
      };
    });
    const lights = Array.from(bar.querySelectorAll('span'), (element, i) => ({
      element,
      phase: (i % bulbsPerEdge) * 2.4 + (i >= bulbsPerEdge ? 1.1 : 0),
      period: 1.5 + Math.random() * 0.45,
    }));

    // One clock for all elements. No layout reads or React renders during a frame.
    function paint(seconds: number) {
      for (const f of flakes) {
        const x = f.x + Math.sin(seconds * 1.6 + f.phase) * 9;
        const y = (f.y + seconds * f.speed) % (height + f.size) - f.size;
        f.element.style.transform = `translate3d(${x}px, ${y}px, 0) rotate(${f.phase + seconds * 0.32}rad)`;
      }
      for (const light of lights) {
        const pulse = Math.sin(seconds * TURN / light.period + light.phase);
        light.element.style.opacity = String(Math.max(0.07, Math.min(1, 0.54 + pulse * 0.74)));
      }
    }

    let frame = 0;
    let visible = true;
    let disposed = false;
    let lastPaint = -Infinity;
    function tick(now: number) {
      if (now - lastPaint >= 1000 / 30 - 1) {
        paint(now / 1000);
        lastPaint = now;
      }
      frame = requestAnimationFrame(tick);
    }
    function sync() {
      cancelAnimationFrame(frame);
      if (!visible) return;
      if (motion?.matches) paint(0);
      else tick(performance.now());
    }

    const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
      if (disposed) return;
      visible = entries[entries.length - 1].isIntersecting;
      sync();
    });
    observer?.observe(bar);
    motion?.addEventListener?.('change', sync);
    sync();
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      observer?.disconnect();
      motion?.removeEventListener?.('change', sync);
    };
  }, [width, height, flakeCount, bulbsPerEdge]);

  return (
    <div ref={trim} aria-hidden="true" className={styles.trim}>
      <div className={styles.snow}>
        {Array.from({ length: flakeCount }, (_, i) => (
          <img key={i} src={snowflake} alt="" draggable={false} />
        ))}
      </div>
      {['top', 'bottom'].map(edge => (
        <div className={styles.strand} key={edge}>
          {Array.from({ length: bulbsPerEdge }, (_, i) => <span key={i} className={styles.bulb} />)}
        </div>
      ))}
    </div>
  );
}
