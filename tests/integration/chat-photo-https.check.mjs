// Run before Deno starts. nginx must reject these requests without its upstream.
// The only destination is the disposable TLS listener. Never follow redirects.
import { readFileSync } from 'node:fs';
import { request } from 'node:https';

const hostname = '127.0.0.1', port = 54989;
const host = hostname + ':' + port, origin = 'https://' + host;
const upload = '/event-chat-photos/abcde012-3456-4abc-8123-abcde0123456/photo.webp';
const cases = [
  ['foreign host', 421, { host: 'other.invalid' }],
  ['foreign origin', 403, { origin: 'https://other.invalid' }],
  ['absent origin', 403, { origin: null }],
  ['read upload endpoint', 405, { method: 'GET' }],
  ['query string', 404, { path: upload + '?alias=1' }],
  ['malformed suffix', 404, { path: upload + '.html' }],
  ['encoded alias', 404, { path: upload.replace('/photo.', '/%70hoto.') }],
  ['gallery upload', 404, { path: upload.replace('event-chat-photos', 'event-photos') }],
  ['server source', 404, { method: 'GET', path: '/Zazimo/supabase/chat-photos/server.mjs' }],
  ['database migration', 404, { method: 'GET', path: '/Zazimo/supabase/chat-photos/install.sql' }],
  ['upload service', 404, { method: 'GET', path: '/Zazimo/supabase/drafts/event-attachment-upload/photo-gateway.mjs' }],
  ['test settings', 404, { method: 'GET', path: '/Zazimo/tests/integration/staging-config.mjs' }],
  ['git metadata', 404, { method: 'GET', path: '/Zazimo/.git/config' }],
  ['oversized body', 413, { oversized: true }],
  ['encoded body', 415, { gzip: true }],
  ['application build', 200, { method: 'GET', path: '/Zazimo/', mime: 'text/html', checkApp: true }],
  ...[
    ['activity-photo-preview.js', 'text/javascript'], ['homepage-shortcuts.js', 'text/javascript'],
    ['push-worker.js', 'text/javascript'], ['push-config.json', 'application/json'],
    ['data/interest-catalog.json', 'application/json'], ['zazimo-icon.svg', 'image/svg+xml'],
    ['manifest.webmanifest', 'application/manifest+json'],
    ...['gallery-photo-client', 'photo-preflight', 'photo-privacy'].map(name =>
      ['supabase/drafts/event-attachment-upload/' + name + '.mjs', 'text/javascript']),
  ].map(([file, mime]) => [file, 200, { method: 'GET', path: '/Zazimo/' + file, mime }]),
];

function probe(ca, expected, options) {
  const { method = 'POST', path = upload, oversized, gzip, checkApp } = options;
  const headers = { host: options.host ?? host };
  if (options.origin !== null) headers.origin = options.origin ?? origin;
  const body = method === 'POST' ? Buffer.alloc(oversized ? 1_572_865 : 1) : null;
  if (body) {
    headers['content-type'] = 'image/webp';
    headers['content-length'] = String(body.length);
    headers['x-zazimo-request-id'] = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    headers.authorization = 'Bearer synthetic.test.only';
    if (gzip) headers['content-encoding'] = 'gzip';
    if (oversized) headers.expect = '100-continue';
  }

  return new Promise((resolve, reject) => {
    // The certificate must identify the loopback IP, even for the invalid
    // HTTP Host probe. Disable SNI derived from Host, keep TLS verification.
    const req = request({
      hostname, port, path, method, headers, ca, servername: '', rejectUnauthorized: true,
      agent: false, signal: AbortSignal.timeout(6000),
    }, res => {
      if (res.statusCode !== expected) {
        reject(Error('unexpected status'));
        res.destroy();
        return;
      }
      if (options.mime) {
        const length = Number(res.headers['content-length']);
        if (res.headers['content-type']?.split(';')[0] !== options.mime ||
            !Number.isSafeInteger(length) || length < 1 || length > 2 * 1024 * 1024) {
          reject(Error('unexpected asset type or size'));
          res.destroy();
          return;
        }
      }
      if (!checkApp) {
        resolve();
        res.destroy();
        return;
      }
      const chunks = [];
      let size = 0;
      res.on('error', reject);
      res.on('data', chunk => {
        size += chunk.length;
        if (size > 2 * 1024 * 1024) return res.destroy(Error('oversized HTML'));
        chunks.push(chunk);
      });
      res.on('end', () => {
        const html = Buffer.concat(chunks).toString('utf8');
        if (!html.includes('const eventChatPhotoGatewayOrigin="' + origin + '";') ||
            !html.includes('location.protocol==="https:"') ||
            !html.includes('const eventPhotoGatewayEnabled=false;')) {
          reject(Error('unexpected application settings'));
        } else resolve();
      });
    });
    req.on('error', reject);
    if (oversized) {
      // nginx may reject Content-Length immediately, before reading bytes.
      req.once('continue', () => req.end(body));
      req.flushHeaders();
    } else req.end(body);
  });
}

let stage = 'certificate setup';
try {
  if (process.argv.length !== 3) throw Error('temporary certificate path required');
  const ca = readFileSync(process.argv[2]);
  for (const [label, expected, options] of cases) {
    stage = label + ' (expected HTTP ' + expected + ')';
    await probe(ca, expected, options);
  }
  console.log('Loopback HTTPS checks passed:', cases.length);
} catch {
  // Avoid leaking request headers, response bodies, certificate details or paths.
  console.error('Loopback HTTPS check failed:', stage);
  process.exitCode = 1;
}
