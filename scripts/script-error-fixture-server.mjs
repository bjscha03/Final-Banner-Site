import http from 'node:http';

// Two real HTTP origins: inspector route.fulfill can add CORS headers itself,
// so it cannot establish how a response WITHOUT CORS behaves in WebKit.
const app = http.createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' });
  res.end(`<!doctype html><script>
    window.captured=[]; window.resources=[];
    addEventListener('error',event=>{
      if(event instanceof ErrorEvent) captured.push({message:event.message,filename:event.filename,line:event.lineno,column:event.colno,error:event.error?.message||null});
      else if(event.target instanceof HTMLScriptElement) resources.push(event.target.src);
    },true);
  </script>`);
});
const scripts = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1:4189');
  res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store',
    ...(url.searchParams.get('cors') === '1' ? { 'access-control-allow-origin': '*' } : {}) });
  res.end('// Controlled, synthetic failure; no vendor code.\nthrow new Error("BOF controlled attribution failure");');
});
await Promise.all([[app, 4188], [scripts, 4189]].map(([server, port]) => new Promise(resolve => server.listen(port, '127.0.0.1', resolve))));
