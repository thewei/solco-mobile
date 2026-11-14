// A throwaway self-signed HTTPS + WebSocket server for PinnedClient's checks (`run.sh` starts it).
// Prints one JSON line on stdout: { port, fingerprint } (leaf DER SHA-256, the pin), then serves until killed.
import { createHash, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import https from 'node:https';

const require = createRequire(import.meta.url);
const { WebSocketServer } = require(process.env.WS_PATH);

const [, , keyPath, certPath] = process.argv;
const cert = readFileSync(certPath);
const fingerprint = createHash('sha256').update(new X509Certificate(cert).raw).digest('hex');

let requests = 0;
const server = https.createServer({ key: readFileSync(keyPath), cert }, (req, res) => {
  const url = new URL(req.url, 'https://x');
  if (url.pathname === '/count') {
    res.writeHead(200).end(String(requests));
    return;
  }
  requests += 1;
  if (url.pathname === '/ok') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'X-Probe': 'one' }).end('{"ok":true}');
  } else if (url.pathname === '/echo') {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () =>
      res
        .writeHead(200, { 'Content-Type': 'text/plain', 'X-Method': req.method, 'X-Auth': req.headers.authorization ?? '', 'X-Type': req.headers['content-type'] ?? '' })
        .end(Buffer.concat(chunks)));
  } else if (url.pathname === '/redirect') {
    res.writeHead(302, { Location: '/ok' }).end();
  } else if (url.pathname === '/big') {
    res.writeHead(200).end(Buffer.alloc(4 * 1024 * 1024 + 1, 0x61));
  } else if (url.pathname === '/slow') {
    setTimeout(() => res.writeHead(200).end('late'), Number(url.searchParams.get('ms') ?? 3000));
  } else {
    res.writeHead(404).end('nope');
  }
});

const wss = new WebSocketServer({
  server,
  handleProtocols: (protocols) => [...protocols][0] ?? false,
});
wss.on('connection', (socket, req) => {
  requests += 1;
  socket.send(`proto:${socket.protocol}`);
  socket.on('message', (data, isBinary) => {
    const text = isBinary ? null : data.toString();
    if (text === 'bye') socket.close(4001, 'done');
    else socket.send(data, { binary: isBinary });
  });
});

server.listen(0, '127.0.0.1', () => {
  console.log(JSON.stringify({ port: server.address().port, fingerprint }));
});
