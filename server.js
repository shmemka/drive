import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PUBLIC_DIR = path.join(__dirname, 'public');
const DEFAULT_UPLOAD_DIR = process.env.UPLOAD_DIR
  ? path.resolve(process.env.UPLOAD_DIR)
  : path.join(__dirname, 'uploads');
const DEFAULT_MAX_BYTES = 500 * 1024 * 1024; // 500 MB

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

function sanitizeFilename(rawName) {
  let decoded = 'file';
  if (typeof rawName === 'string' && rawName.trim()) {
    try {
      decoded = decodeURIComponent(rawName);
    } catch {
      decoded = rawName;
    }
  }
  const base = path.basename(decoded).replace(/[\x00-\x1f<>:"/\\|?*]/g, '_').trim();
  return base || 'file';
}

function encodeContentDisposition(disposition, filename) {
  const asciiFallback = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encodedUtf8 = encodeURIComponent(filename).replace(/['()*]/g, (c) =>
    `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`;
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

export function createApp({
  uploadDir = DEFAULT_UPLOAD_DIR,
  publicDir = DEFAULT_PUBLIC_DIR,
  maxFileSizeBytes = DEFAULT_MAX_BYTES,
} = {}) {
  const metaPath = path.join(uploadDir, '.metadata.json');
  let metaQueue = Promise.resolve();

  async function ensureStorage() {
    await fsp.mkdir(uploadDir, { recursive: true });
  }

  async function readMetadata() {
    await ensureStorage();
    try {
      const raw = await fsp.readFile(metaPath, 'utf8');
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
  }

  function withMetadataLock(fn) {
    const next = metaQueue.then(fn, fn);
    metaQueue = next.catch(() => {});
    return next;
  }

  async function writeMetadata(items) {
    await ensureStorage();
    const tmp = `${metaPath}.${crypto.randomUUID()}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(items, null, 2), 'utf8');
    await fsp.rename(tmp, metaPath);
  }

  async function handleUpload(req, res) {
    await ensureStorage();
    const rawName = req.headers['x-file-name'];
    const name = sanitizeFilename(Array.isArray(rawName) ? rawName[0] : rawName);
    const mimeType =
      (typeof req.headers['content-type'] === 'string' && req.headers['content-type']) ||
      'application/octet-stream';

    const contentLength = Number(req.headers['content-length']);
    if (Number.isFinite(contentLength) && contentLength > maxFileSizeBytes) {
      req.resume();
      return sendJson(res, 413, { error: 'Файл превышает допустимый размер (500 МБ).' });
    }

    const id = crypto.randomUUID();
    const tmpPath = path.join(uploadDir, `.upload-${id}.tmp`);
    const finalPath = path.join(uploadDir, id);

    let receivedBytes = 0;
    let aborted = false;

    const writeStream = fs.createWriteStream(tmpPath);

    const cleanup = async () => {
      try {
        await fsp.unlink(tmpPath);
      } catch {
        // ignore missing temp file
      }
    };

    req.on('aborted', () => {
      aborted = true;
      writeStream.destroy();
    });

    req.on('data', (chunk) => {
      receivedBytes += chunk.length;
      if (receivedBytes > maxFileSizeBytes) {
        aborted = true;
        req.destroy(new Error('LIMIT_EXCEEDED'));
        writeStream.destroy();
      }
    });

    try {
      await new Promise((resolve, reject) => {
        writeStream.on('finish', resolve);
        writeStream.on('error', reject);
        req.on('error', reject);
        req.pipe(writeStream);
      });

      if (aborted) {
        await cleanup();
        if (!res.headersSent) {
          sendJson(res, 413, { error: 'Превышен максимальный размер файла.' });
        }
        return;
      }

      await fsp.rename(tmpPath, finalPath);

      const entry = {
        id,
        name,
        size: receivedBytes,
        mimeType,
        createdAt: new Date().toISOString(),
      };

      await withMetadataLock(async () => {
        const items = await readMetadata();
        items.unshift(entry);
        await writeMetadata(items);
      });

      sendJson(res, 201, { file: entry });
    } catch (err) {
      await cleanup();
      if (!res.headersSent) {
        const status = err.message === 'LIMIT_EXCEEDED' ? 413 : 500;
        sendJson(res, status, {
          error: status === 413 ? 'Превышен максимальный размер файла.' : 'Не удалось сохранить файл.',
        });
      }
    }
  }

  async function handleFileTransfer(req, res, id, disposition) {
    const items = await readMetadata();
    const entry = items.find((item) => item.id === id);
    if (!entry) {
      return sendJson(res, 404, { error: 'Файл не найден.' });
    }

    const filePath = path.join(uploadDir, entry.id);
    let stat;
    try {
      stat = await fsp.stat(filePath);
    } catch {
      return sendJson(res, 404, { error: 'Файл отсутствует на диске.' });
    }

    res.writeHead(200, {
      'Content-Type': entry.mimeType || 'application/octet-stream',
      'Content-Length': stat.size,
      'Content-Disposition': encodeContentDisposition(disposition, entry.name),
      'Cache-Control': 'no-store',
    });

    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
      if (!res.headersSent) sendJson(res, 500, { error: 'Ошибка чтения файла.' });
      else res.destroy();
    });
    stream.pipe(res);
  }

  async function handleDelete(res, id) {
    const removed = await withMetadataLock(async () => {
      const items = await readMetadata();
      const index = items.findIndex((item) => item.id === id);
      if (index === -1) return null;
      const [entry] = items.splice(index, 1);
      await writeMetadata(items);
      return entry;
    });

    if (!removed) {
      return sendJson(res, 404, { error: 'Файл не найден.' });
    }

    try {
      await fsp.unlink(path.join(uploadDir, removed.id));
    } catch {
      // ignore if already removed from disk
    }

    sendJson(res, 200, { ok: true });
  }

  async function serveStatic(res, pathname) {
    const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const resolvedPublic = path.resolve(publicDir);
    const targetPath = path.resolve(resolvedPublic, relative);

    if (!targetPath.startsWith(resolvedPublic + path.sep) && targetPath !== resolvedPublic) {
      return sendJson(res, 403, { error: 'Forbidden' });
    }

    try {
      const stat = await fsp.stat(targetPath);
      if (!stat.isFile()) throw new Error('Not a file');

      const ext = path.extname(targetPath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Content-Length': stat.size,
        'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
      });
      fs.createReadStream(targetPath).pipe(res);
    } catch {
      sendJson(res, 404, { error: 'Not found' });
    }
  }

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const { pathname } = url;

      if (req.method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, { ok: true });
      }

      if (req.method === 'GET' && pathname === '/api/files') {
        const files = await withMetadataLock(() => readMetadata());
        return sendJson(res, 200, { files });
      }

      if (req.method === 'POST' && pathname === '/api/files') {
        return await handleUpload(req, res);
      }

      const fileActionMatch = pathname.match(/^\/api\/files\/([a-f0-9-]+)(?:\/(download|preview))?$/i);
      if (fileActionMatch) {
        const [, id, action] = fileActionMatch;
        if (req.method === 'GET' && action === 'download') {
          return await handleFileTransfer(req, res, id, 'attachment');
        }
        if (req.method === 'GET' && action === 'preview') {
          return await handleFileTransfer(req, res, id, 'inline');
        }
        if (req.method === 'DELETE' && !action) {
          return await handleDelete(res, id);
        }
      }

      if (req.method === 'GET' || req.method === 'HEAD') {
        return await serveStatic(res, pathname);
      }

      sendJson(res, 405, { error: 'Method not allowed' });
    } catch (err) {
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'Внутренняя ошибка сервера.' });
      }
    }
  });
}

function getLocalNetworkUrls(port) {
  const interfaces = os.networkInterfaces();
  const urls = [];
  for (const entries of Object.values(interfaces)) {
    for (const info of entries || []) {
      if (info.family === 'IPv4' && !info.internal) {
        urls.push(`http://${info.address}:${port}`);
      }
    }
  }
  return urls;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT) || 3000;
  const server = createApp();
  server.listen(port, '0.0.0.0', () => {
    console.log(`Drive running at http://localhost:${port}`);
    for (const url of getLocalNetworkUrls(port)) {
      console.log(`Phone / LAN:     ${url}`);
    }
  });
}
