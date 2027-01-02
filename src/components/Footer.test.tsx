// @vitest-environment jsdom
import React, { act } from 'react';
import { hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import Footer from './Footer';

let root: Root | undefined;

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([
  ['2026-12-31T23:59:00', '2027-01-01T00:01:00'],
  ['2027-01-01T00:01:00', '2026-12-31T23:59:00'],
  ['2027-01-01T00:01:00', '2027-01-01T07:55:43'],
])('hydrates the /products footer built at %s and opened at %s', async (built, opened) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['Date'] });
  const page = <StaticRouter location="/products"><Footer /></StaticRouter>;
  const container = document.createElement('div');
  vi.setSystemTime(new Date(built));
  container.innerHTML = renderToString(page);
  const footer = container.querySelector('footer');

  vi.setSystemTime(new Date(opened));
  const onRecoverableError = vi.fn();
  await act(async () => {
    root = hydrateRoot(container, page, { onRecoverableError });
  });

  expect(onRecoverableError).not.toHaveBeenCalled();
  expect(container.querySelector('footer')).toBe(footer);
  expect(footer?.textContent).toContain(`© ${new Date(opened).getFullYear()}. All rights reserved.`);
});
