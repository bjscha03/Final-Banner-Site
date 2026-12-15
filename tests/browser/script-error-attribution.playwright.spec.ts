import { expect, test } from '@playwright/test';

for (const [name, crossOrigin, cors] of [
  ['classic no-CORS', false, false],
  ['CORS response without script opt-in', false, true],
  ['anonymous CORS', true, true],
  ['unsupported anonymous CORS', true, false],
] as const) {
  test(`real browser attribution: ${name}`, async ({ page, browser }, info) => {
    const source = 'https://vendor.example.test/controlled.js';
    await page.route('https://page.example.test/**', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><script>
      window.captured=[]; window.resources=[];
      addEventListener('error',event=>{
        if(event instanceof ErrorEvent) captured.push({message:event.message,filename:event.filename,line:event.lineno,column:event.colno,error:event.error?.message||null});
        else if(event.target instanceof HTMLScriptElement) resources.push(event.target.src);
      },true);
    </script>` }));
    await page.route(source, route => route.fulfill({ contentType: 'text/javascript',
      headers: cors ? { 'access-control-allow-origin': '*' } : {},
      body: '// Controlled, synthetic failure; no vendor code.\nthrow new Error("BOF controlled attribution failure");' }));
    await page.goto('https://page.example.test/google-ads-banner');
    await page.evaluate(({ source, crossOrigin }) => {
      const script = document.createElement('script');
      if (crossOrigin) script.crossOrigin = 'anonymous'; // Set before src (Safari).
      script.src = source;
      document.head.appendChild(script);
    }, { source, crossOrigin });
    if (crossOrigin && !cors) {
      await expect.poll(() => page.evaluate(() => (window as any).resources)).toEqual([source]);
      expect(await page.evaluate(() => (window as any).captured)).toEqual([]);
    } else {
      await expect.poll(() => page.evaluate(() => (window as any).captured.length)).toBe(1);
      const error = await page.evaluate(() => (window as any).captured[0]);
      if (crossOrigin && cors) {
        expect(error.message).toContain('BOF controlled attribution failure');
        expect(error.filename).toBe(source);
        expect(error.line).toBe(2);
        expect(error.column).toBeGreaterThan(0);
      } else {
        expect(error).toMatchObject({ message: 'Script error.', filename: '', line: 0, column: 0, error: null });
      }
    }
    console.log(JSON.stringify({ scenario: name, browser: info.project.name, version: browser.version() }));
  });
}
