'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {createEditorHealthCheck} = require('./supervisor.cjs');
const readyHtml = '<script id="vscode-workbench-web-configuration"></script>';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function serve(t, handler) {
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  return server.address().port;
}
function login(res) { res.writeHead(302, {'Set-Cookie': ['session=opaque; HttpOnly; SameSite=Lax'], Location: '/'}); res.end(); }
test('slow authentication and delayed workbench share one login across concurrent callers', async t => {
  let logins = 0, pages = 0;
  const port = await serve(t, async (req, res) => {
    if (req.url === '/login') { logins++; await sleep(90); return login(res); }
    pages++; assert.equal(req.headers.cookie, 'session=opaque'); await sleep(110); res.end(readyHtml);
  });
  const health = createEditorHealthCheck('random-machine-secret', {port, loginTimeoutMs: 500, workbenchTimeoutMs: 500});
  assert.deepEqual(await Promise.all(Array.from({length: 20}, () => health())), Array(20).fill(true));
  assert.equal(logins, 1); assert.equal(pages, 1);
  assert.equal(await health(), true); assert.equal(logins, 1); assert.equal(pages, 2);
});
test('a timed-out page retry retains its authenticated session', async t => {
  let logins = 0, pages = 0;
  const port = await serve(t, async (req, res) => {
    if (req.url === '/login') { logins++; return login(res); }
    pages++; assert.equal(req.headers.cookie, 'session=opaque'); if (pages === 1) await sleep(140); res.end(readyHtml);
  });
  const health = createEditorHealthCheck('random-machine-secret', {port, workbenchTimeoutMs: 50});
  assert.equal(await health(), false); assert.equal(await health(), true); assert.equal(logins, 1);
});
test('an explicitly rejected session authenticates again', async t => {
  let logins = 0, pages = 0;
  const port = await serve(t, (req, res) => {
    if (req.url === '/login') { logins++; return login(res); }
    if (++pages === 1) { res.writeHead(401); return res.end(); } res.end(readyHtml);
  });
  const health = createEditorHealthCheck('random-machine-secret', {port});
  assert.equal(await health(), false); assert.equal(await health(), true); assert.equal(logins, 2);
});
test('readiness follows same-origin redirects without reauthenticating', async t => {
  let logins = 0;
  const port = await serve(t, (req, res) => {
    if (req.url === '/login') { logins++; return login(res); }
    assert.equal(req.headers.cookie, 'session=opaque');
    if (req.url === '/') { res.writeHead(302, {Location: '/editor?folder=%2Fhome'}); return res.end(); }
    res.end(readyHtml);
  });
  assert.equal(await createEditorHealthCheck('random-machine-secret', {port})(), true); assert.equal(logins, 1);
});
test('a cross-origin redirect never receives the session cookie', async t => {
  let foreignCalls = 0;
  const other = await serve(t, (_req, res) => { foreignCalls++; res.end(readyHtml); });
  const port = await serve(t, (req, res) => {
    if (req.url === '/login') return login(res);
    res.writeHead(302, {Location: 'http://127.0.0.1:' + other + '/'}); res.end();
  });
  assert.equal(await createEditorHealthCheck('random-machine-secret', {port})(), false); assert.equal(foreignCalls, 0);
});
test('overall deadline bounds a continuously streaming page', async t => {
  const port = await serve(t, (req, res) => {
    if (req.url === '/login') return login(res);
    res.writeHead(200); const timer = setInterval(() => res.write(' '), 5); res.on('close', () => clearInterval(timer));
  });
  const start = Date.now();
  assert.equal(await createEditorHealthCheck('random-machine-secret', {port, deadlineMs: start + 80, workbenchTimeoutMs: 1000})(), false);
  assert.ok(Date.now() - start < 700);
});
