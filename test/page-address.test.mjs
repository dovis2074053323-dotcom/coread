// 阅读页的地址带着问号（Morrow 的壳开的是 /coread/?book=3&note=16）。这一条要真的起服务去问：
// 2026-12-31 上线时服务只认正好等于 `/` 的首页，带问号的一律 404，书一本都打不开，别的检查却全是绿的。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(tmpdir(), 'coread-pages-'));
const freePort = () => new Promise((done) => {
  const probe = createServer();
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => done(port)); });
});

let child;
let base;
const page = async (path) => {
  const res = await fetch(base + path);
  return { status: res.status, type: res.headers.get('content-type') ?? '', body: await res.text() };
};

test.before(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const { PATH, HOME } = process.env;
  child = spawn(process.execPath, ['server.mjs'], {
    cwd: repoRoot,
    env: { PATH, HOME, COREAD_PORT: String(port), COREAD_DB: join(dir, 'coread.db') },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve, reject) => {
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; if (out.includes('coread server running')) resolve(); });
    child.on('exit', (code) => reject(new Error(`coread server exited early (code ${code})`)));
  });
});

test.after(() => { child?.kill(); rmSync(dir, { recursive: true, force: true }); });

test('the reading page opens at every address the shell uses', async () => {
  for (const path of ['/', '/?book=3', '/?book=3&note=16', '/index.html?book=3']) {
    const { status, type, body } = await page(path);
    assert.equal(status, 200, path);
    assert.match(type, /text\/html/, path);
    assert.match(body, /id="root"/, path);
  }
});

test('the files that page asks for are there, and a missing one is a 404', async () => {
  const { body } = await page('/index.html');
  const files = [...body.matchAll(/(?:src|href)="\.(\/assets\/[^"]+)"/g)].map((match) => match[1]);
  assert.ok(files.length >= 2);
  for (const file of files) {
    const { status, type } = await page(file);
    assert.equal(status, 200, file);
    assert.doesNotMatch(type, /html/, file);
  }
  assert.equal((await page('/assets/gone.js')).status, 404);
});
