// 仅为 Expo Web 本地验收补 COOP/COEP 头，生产服务不使用此代理。
import { createServer } from 'node:http';

const target = 'http://127.0.0.1:19090';
const server = createServer(async (req, res) => {
  try {
    const response = await fetch(`${target}${req.url}`, {
      method: req.method,
      headers: {
        accept: req.headers.accept ?? '*/*',
        'accept-encoding': 'identity',
        'if-none-match': req.headers['if-none-match'] ?? '',
        'if-modified-since': req.headers['if-modified-since'] ?? '',
      },
      body: ['GET', 'HEAD'].includes(req.method ?? 'GET') ? undefined : req,
      duplex: 'half',
    });
    const headers = new Headers(response.headers);
    headers.set('Cross-Origin-Opener-Policy', 'same-origin');
    headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
    headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
    res.writeHead(response.status, Object.fromEntries(headers));
    if (req.method === 'HEAD') return res.end();
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    res.writeHead(502).end(String(error));
  }
});
server.listen(19091, '127.0.0.1', () => console.log('Expo COOP/COEP preview: http://127.0.0.1:19091'));
