import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.js';

async function withServer(fn, opts = {}) {
  const uploadDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'drive-test-'));
  const server = createApp({ uploadDir, ...opts });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await fn({ baseUrl, uploadDir });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fsp.rm(uploadDir, { recursive: true, force: true });
  }
}

test('health and empty file list', async () => {
  await withServer(async ({ baseUrl }) => {
    const health = await fetch(`${baseUrl}/api/health`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true });

    const list = await fetch(`${baseUrl}/api/files`);
    assert.equal(list.status, 200);
    assert.deepEqual(await list.json(), { files: [] });
  });
});

test('upload, list, download with Cyrillic filename, and delete', async () => {
  await withServer(async ({ baseUrl }) => {
    const payload = Buffer.from('hello from phone!');
    const filename = 'Отчёт с телефона.txt';

    const uploadRes = await fetch(`${baseUrl}/api/files`, {
      method: 'POST',
      headers: {
        'X-File-Name': encodeURIComponent(filename),
        'Content-Type': 'text/plain; charset=utf-8',
      },
      body: payload,
    });

    assert.equal(uploadRes.status, 201);
    const { file } = await uploadRes.json();
    assert.equal(file.name, filename);
    assert.equal(file.size, payload.length);
    assert.ok(file.id);

    const listRes = await fetch(`${baseUrl}/api/files`);
    const { files } = await listRes.json();
    assert.equal(files.length, 1);
    assert.equal(files[0].id, file.id);

    const dlRes = await fetch(`${baseUrl}/api/files/${file.id}/download`);
    assert.equal(dlRes.status, 200);
    const disposition = dlRes.headers.get('content-disposition');
    assert.ok(disposition.includes("filename*=UTF-8''"));
    const downloaded = Buffer.from(await dlRes.arrayBuffer());
    assert.deepEqual(downloaded, payload);

    const delRes = await fetch(`${baseUrl}/api/files/${file.id}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);

    const afterList = await (await fetch(`${baseUrl}/api/files`)).json();
    assert.deepEqual(afterList, { files: [] });
  });
});

test('enforces max file size limit', async () => {
  await withServer(
    async ({ baseUrl }) => {
      const tooBig = Buffer.alloc(1024, 1);
      const res = await fetch(`${baseUrl}/api/files`, {
        method: 'POST',
        headers: {
          'X-File-Name': 'big.bin',
          'Content-Type': 'application/octet-stream',
        },
        body: tooBig,
      });
      assert.equal(res.status, 413);
    },
    { maxFileSizeBytes: 512 }
  );
});
