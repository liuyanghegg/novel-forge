import { createServer } from 'node:http';
import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline, env } from '@huggingface/transformers';

const host = process.env.NF_EMBEDDING_HOST ?? '127.0.0.1';
const port = Number(process.env.NF_EMBEDDING_PORT ?? 8789);
const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const localModelDir = resolve(projectRoot, '.cache/models/bge-small-zh-v1.5');
const modelName =
  process.env.NF_EMBEDDING_MODEL ??
  (existsSync(resolve(localModelDir, 'config.json')) ? localModelDir : 'Xenova/bge-small-zh-v1.5');
const cacheDir = resolve(process.env.NF_EMBEDDING_CACHE ?? resolve(projectRoot, '.cache/transformers'));
if (process.env.NF_EMBEDDING_REMOTE) {
  process.env.HF_ENDPOINT = process.env.NF_EMBEDDING_REMOTE;
}
mkdirSync(cacheDir, { recursive: true });
env.cacheDir = cacheDir;
env.allowLocalModels = true;
env.allowRemoteModels = true;

let extractorPromise = null;
let ready = false;
let lastError = null;

function getExtractor() {
  if (!extractorPromise) {
    extractorPromise = pipeline('feature-extraction', modelName, {
      dtype: process.env.NF_EMBEDDING_DTYPE ?? 'q8',
      device: 'cpu',
    })
      .then((extractor) => {
        ready = true;
        lastError = null;
        console.log(`[embedding] ready model=${modelName} cache=${cacheDir}`);
        return extractor;
      })
      .catch((error) => {
        lastError = error instanceof Error ? error.message : String(error);
        extractorPromise = null;
        throw error;
      });
  }
  return extractorPromise;
}

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) throw new Error('请求体超过 2MB');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const server = createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/health') {
      return json(res, ready ? 200 : 503, {
        ok: ready,
        model: modelName,
        cacheDir,
        error: lastError,
      });
    }
    if (req.method === 'POST' && (req.url === '/v1/embeddings' || req.url === '/embeddings')) {
      const body = JSON.parse(await readBody(req));
      const input = Array.isArray(body.input) ? body.input.map(String) : [String(body.input ?? '')];
      if (input.length === 0 || input.length > 64 || input.some((item) => item.length > 20_000)) {
        return json(res, 400, { error: 'input 必须为 1-64 条且单条不超过 20000 字符' });
      }
      const extractor = await getExtractor();
      const output = await extractor(input, { pooling: 'mean', normalize: true });
      const rows = output.tolist();
      return json(res, 200, {
        object: 'list',
        model: modelName,
        data: rows.map((embedding, index) => ({
          object: 'embedding',
          index,
          embedding,
        })),
        usage: {
          prompt_tokens: input.reduce((sum, item) => sum + item.length, 0),
          total_tokens: input.reduce((sum, item) => sum + item.length, 0),
        },
      });
    }
    json(res, 404, { error: 'not found' });
  } catch (error) {
    lastError = error instanceof Error ? error.message : String(error);
    json(res, 500, { error: lastError });
  }
});

server.listen(port, host, () => {
  console.log(`[embedding] listening http://${host}:${port}/v1 model=${modelName}`);
  void getExtractor().catch((error) => {
    console.error(`[embedding] model load failed: ${error instanceof Error ? error.message : String(error)}`);
  });
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}
