// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import HolidayDecorations from './HolidayDecorations';

describe('Holiday decorations', () => {
  const host = document.createElement('div');
  const frames = new Map<number, FrameRequestCallback>();
  let root: ReturnType<typeof createRoot>;
  let preference: EventTarget & { matches: boolean };
  let visibility: (entries: { isIntersecting: boolean }[]) => void;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    root = createRoot(host);
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(390);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(102);
    preference = Object.assign(new EventTarget(), { matches: false });
    vi.stubGlobal('matchMedia', () => preference);
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: typeof visibility) { visibility = callback; }
      observe() {}
      disconnect() {}
    });
    let id = 0;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.set(++id, callback);
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (key: number) => frames.delete(key));
  });

  afterEach(() => {
    act(() => root.unmount());
    frames.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function nextFrame(time: number) {
    expect(frames.size).toBe(1);
    const [id, callback] = Array.from(frames)[0];
    frames.delete(id);
    callback(time);
  }

  it('moves individual flakes and staggers bulb brightness on both edges by default', () => {
    act(() => root.render(createElement(HolidayDecorations)));
    const flakes = Array.from(host.querySelectorAll('img'));
    const edges = Array.from(host.querySelectorAll('div')).filter(el => el.firstElementChild?.tagName === 'SPAN');
    expect(flakes.length).toBeGreaterThan(10);
    expect(edges).toHaveLength(2);
    const positions = () => flakes.map(flake => flake.style.transform);
    const lights = () => edges.map(edge => Array.from(edge.querySelectorAll('span'), bulb => bulb.style.opacity));
    const start = performance.now();
    nextFrame(start + 100);
    const initial = positions();
    const brightness = lights();
    nextFrame(start + 1100);
    expect(positions()).not.toEqual(initial);
    lights().forEach((values, i) => {
      expect(new Set(values).size).toBeGreaterThan(1);
      expect(values).not.toEqual(brightness[i]);
    });
  });

  it('renders a still frame under reduced motion and follows preference changes', () => {
    preference.matches = true;
    act(() => root.render(createElement(HolidayDecorations)));
    expect(host.querySelector('img')?.style.transform).toContain('translate');
    expect(frames.size).toBe(0);
    preference.matches = false;
    preference.dispatchEvent(new Event('change'));
    expect(frames.size).toBe(1);
    preference.matches = true;
    preference.dispatchEvent(new Event('change'));
    expect(frames.size).toBe(0);
  });

  it('stops offscreen, respects the latest crossing and cancels the loop on removal', () => {
    act(() => root.render(createElement(HolidayDecorations)));
    visibility([{ isIntersecting: false }]);
    expect(frames.size).toBe(0);
    visibility([{ isIntersecting: false }, { isIntersecting: true }]);
    expect(frames.size).toBe(1);
    act(() => root.render(null));
    visibility([{ isIntersecting: true }]);
    expect(frames.size).toBe(0);
  });
});
