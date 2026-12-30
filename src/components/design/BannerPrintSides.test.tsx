// @vitest-environment jsdom
import React, { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import BannerPrintSides from './BannerPrintSides';
import { useBannerPrinting } from '@/hooks/useBannerPrinting';
import type { MaterialKey } from '@/store/quote';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function Builder({ savedMaterial }: { savedMaterial?: MaterialKey }) {
  const { material, setMaterial, setDoubleSided } = useBannerPrinting();
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => { if (savedMaterial) setMaterial(savedMaterial); }, [savedMaterial, setMaterial]);
  return <>
    <BannerPrintSides doubleSided={material === '18oz_double'} onChange={setDoubleSided} />
    <output data-material>{material}</output>
    <output data-query>{location.search}</output>
    <button onClick={() => setMaterial('mesh')}>Choose mesh</button>
    <button onClick={() => navigate('/design?product=banner&material=18oz')}>Open premium link</button>
    <button onClick={() => navigate('/design?product=banner&sides=double')}>Open double-sided link</button>
  </>;
}

function mount(path = '/design', savedMaterial?: MaterialKey) {
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  act(() => root.render(<MemoryRouter initialEntries={[path]}><Builder savedMaterial={savedMaterial} /></MemoryRouter>));
  return {
    container,
    choose: (value: string) => act(() => (container.querySelector(`input[value="${value}"]`) as HTMLInputElement).click()),
    button: (label: string) => act(() => Array.from(container.querySelectorAll('button')).find(b => b.textContent === label)!.click()),
    material: () => container.querySelector('[data-material]')!.textContent,
    params: () => new URLSearchParams(container.querySelector('[data-query]')!.textContent!),
    close: () => { act(() => root.unmount()); container.remove(); },
  };
}

describe('unified banner printing choice', () => {
  it.each(['13oz', '15oz', '18oz', 'mesh'])('opens a %s material link and remembers it across side changes', (key) => {
    const page = mount(`/design?product=banner&material=${key}`);
    try {
      expect(page.material()).toBe(key);
      page.choose('double');
      expect(page.material()).toBe('18oz_double');
      page.choose('single');
      expect(page.material()).toBe(key);
    } finally { page.close(); }
  });

  it.each(['unknown', '18oz_double', ''])('ignores unsupported single-sided material %s', (key) => {
    const page = mount(`/design?material=${key}`);
    try { expect(page.material()).toBe('13oz'); } finally { page.close(); }
  });

  it('respects double-sided links, manual overrides and later material navigation', () => {
    const page = mount('/design?product=banner&material=15oz&sides=double');
    try {
      expect(page.material()).toBe('18oz_double');
      page.choose('single');
      expect(page.material()).toBe('15oz');
      page.button('Choose mesh');
      page.choose('double');
      page.choose('single');
      expect(page.material()).toBe('mesh');
      page.button('Open premium link');
      expect(page.material()).toBe('18oz');
    } finally { page.close(); }
  });

  it('restores saved artwork material ahead of a conflicting material link', () => {
    const page = mount('/design?material=mesh&editItem=saved-banner', '18oz');
    try { expect(page.material()).toBe('18oz'); } finally { page.close(); }
  });

  it('defaults to single-sided and restores the prior single-sided material when toggled back', () => {
    const page = mount('/design?width=48&height=24&utm_source=email');
    try {
      expect(page.material()).toBe('13oz');
      expect((page.container.querySelector('[value="single"]') as HTMLInputElement).checked).toBe(true);
      page.button('Choose mesh');
      page.choose('double');
      expect(page.material()).toBe('18oz_double');
      expect(page.container.textContent).toContain('$7.00/sq. ft. includes both sides');
      expect(page.params().get('width')).toBe('48');
      expect(page.params().get('utm_source')).toBe('email');
      page.choose('single');
      expect(page.material()).toBe('mesh');
      expect(page.params().has('sides')).toBe(false);
    } finally { page.close(); }
  });

  it.each(['/design', '/google-ads-banner', '/large-banners-fast'])('opens double-sided directly on %s', (path) => {
    const page = mount(`${path}?sides=double`);
    try { expect(page.material()).toBe('18oz_double'); } finally { page.close(); }
  });

  it('handles a double-sided link while the existing designer is already mounted', () => {
    const page = mount();
    try {
      page.button('Open double-sided link');
      expect(page.material()).toBe('18oz_double');
    } finally { page.close(); }
  });

  it('restores old double-sided cart items without a sides parameter and preserves their edit ID', () => {
    const page = mount('/design?editItem=saved-banner', '18oz_double');
    try {
      expect(page.material()).toBe('18oz_double');
      page.choose('single');
      expect(page.material()).toBe('13oz');
      expect(page.params().get('editItem')).toBe('saved-banner');
      page.choose('double');
      expect(page.material()).toBe('18oz_double');
    } finally { page.close(); }
  });

  it('lets saved single-sided cart material override an outdated double-sided URL', () => {
    const page = mount('/design?sides=double&editItem=saved-banner', '15oz');
    try { expect(page.material()).toBe('15oz'); } finally { page.close(); }
  });
});
