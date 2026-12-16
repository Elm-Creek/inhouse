import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, afterEach, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseConfig } from '../src/config.ts';
import { clean } from '../src/job.ts';
import { matchesPattern } from '../src/policy.ts';
import { quoteFound } from '../src/quote.ts';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '../src/cli.ts');
type Reply = { status?: number; content?: string; finish?: string; promptTokens?: number; drop?: boolean; hang?: boolean };
let base: string, dir: string, server: Server, url: string;
let requests: any[] = [];
let reply: (body: any, n: number) => Reply;
let onChat: (() => void) | undefined;
const dirs: string[] = [];

beforeEach(async () => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'inhouse-')));
  dirs.push(base);
  dir = join(base, 'project');
  mkdirSync(dir);
  requests = [];
  onChat = undefined;
  reply = () => ({ content: 'fine' });
  server = createServer((req, res) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      if (req.url === '/v1/models') return void res.end(JSON.stringify({ data: [{ id: 'small:latest' }] }));
      const body = JSON.parse(data);
      requests.push(body);
      const r = reply(body, requests.length);
      onChat?.();
      if (r.hang) return;
      if (r.drop) return void req.socket.destroy();
      if (r.status) { res.statusCode = r.status; return void res.end(JSON.stringify({ error: { message: r.content } })); }
      res.end(JSON.stringify({ choices: [{ message: { content: r.content }, finish_reason: r.finish ?? 'stop' }], usage: { prompt_tokens: r.promptTokens ?? 2000, completion_tokens: 5 } }));
    });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  config();
});
afterEach(() => { server.closeAllConnections(); server.close(); });
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function config(extra: object = {}, model: object = {}) {
  writeFileSync(join(base, 'config.json'), JSON.stringify({ endpoints: { box: { url, models: { small: { purpose: 'testing', ...model } } } }, ...extra }));
}
function put(name: string, text = `text of ${name}`) {
  const p = join(dir, name);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
}
const get = (name: string) => readFileSync(join(dir, name), 'utf8');
function start(args: string[]) {
  const child = spawn(process.execPath, [CLI, ...args], { cwd: dir, env: { ...process.env, INHOUSE_CONFIG: join(base, 'config.json'), XDG_STATE_HOME: join(base, 'state') } });
  let out = '', err = '';
  child.stdout.on('data', (c) => (out += c));
  child.stderr.on('data', (c) => (err += c));
  const ended = new Promise<{ code: number | null; out: string; err: string }>((ok) => child.on('close', (code) => ok({ code, out, err })));
  child.stdin.end();
  return { child, ended };
}
const cli = (...args: string[]) => start(args).ended;
const run = (...args: string[]) => cli('run', '--prompt', 'summarise', '--out', 'out', ...args);

test('writes one result per file, with a short report and a log without contents', async () => {
  put('a.ts'); put('src/b.ts');
  const r = await run('a.ts', 'src/b.ts');
  assert.equal(r.code, 0, r.err);
  assert.equal(get('out/a.ts.md'), 'fine\n');
  assert.equal(get('out/src/b.ts.md'), 'fine\n');
  assert.match(r.out, /2 done/);
  const log = readFileSync(join(base, 'state/inhouse/log.jsonl'), 'utf8');
  assert.deepEqual(JSON.parse(log).inputs, ['a.ts', 'src/b.ts']);
  assert.doesNotMatch(log, /summarise|text of|fine/);
});

test('with no files, runs the prompt once', async () => {
  reply = () => ({ content: '```ts\nconst a = 1;\n```' });
  const r = await run('--ext', '.ts');
  assert.equal(r.code, 0, r.err);
  assert.equal(get('out/result.ts'), 'const a = 1;\n');
});

for (const name of ['.env', '.env.local', 'keys/id_rsa', 'server.pem', '.git/config'])
  test(`refuses ${name} before sending anything`, async () => {
    put('a.ts'); put(name);
    const r = await run('a.ts', name);
    assert.equal(r.code, 4);
    assert.equal(requests.length, 0);
    assert.ok(r.err.includes(name));
  });

test('the block list beats the allow list, for inputs, context and links', async () => {
  const client = join(base, 'client');
  mkdirSync(client);
  writeFileSync(join(client, 'x.txt'), 'private');
  config({ allow: [base], block: [client, '*.secret.md'] });
  put('a.ts'); put('n.secret.md');
  symlinkSync(join(client, 'x.txt'), join(dir, 'link.txt'));
  for (const args of [[join(client, 'x.txt')], ['link.txt'], ['n.secret.md'], ['a.ts', '--context', 'link.txt']]) {
    const r = await run(...args);
    assert.equal(r.code, 4, args.join(' '));
    assert.match(r.err, /block list/);
  }
  assert.equal(requests.length, 0);
});

test('refuses files and output outside the project unless allowed', async () => {
  writeFileSync(join(base, 'x.txt'), 'x');
  put('a.ts');
  symlinkSync(join(base, 'x.txt'), join(dir, 'link.txt'));
  assert.equal((await run('../x.txt')).code, 4);
  assert.equal((await run('link.txt')).code, 4);
  assert.equal((await cli('run', '--prompt', 'p', '--out', '../elsewhere', 'a.ts')).code, 4);
  assert.equal(requests.length, 0);
  config({ allow: [base] });
  assert.equal((await run('../x.txt')).code, 0);
});

test('a rerun skips finished files and redoes changed ones', async () => {
  put('a.ts'); put('b.ts');
  await run('a.ts', 'b.ts');
  assert.match((await run('a.ts', 'b.ts')).out, /0 done, 2 already done/);
  assert.equal(requests.length, 2);
  put('b.ts', 'new');
  assert.match((await run('a.ts', 'b.ts')).out, /1 done, 1 already done/);
  const r = await cli('run', '--prompt', 'other', '--out', 'out', 'a.ts', 'b.ts');
  assert.match(r.out, /2 done, 0 already done/);
});

test('an interrupted job keeps its results and continues', async () => {
  put('a.ts'); put('b.ts'); put('c.ts');
  reply = (_, n) => (n === 2 ? { hang: true } : { content: `r${n}` });
  const job = start(['run', '--prompt', 'p', '--out', 'out', 'a.ts', 'b.ts', 'c.ts']);
  onChat = () => { if (requests.length === 2) job.child.kill('SIGINT'); };
  const r = await job.ended;
  assert.equal(r.code, 130, r.err);
  assert.equal(get('out/a.ts.md'), 'r1\n');
  assert.match((await cli('status', 'out')).out, /1 done, 0 failed, 2 left, of 3/);
  assert.match((await cli('run', '--prompt', 'p', '--out', 'out', 'a.ts', 'b.ts', 'c.ts')).out, /2 done, 1 already done/);
});

test('a hard kill leaves a job that can continue', async () => {
  put('a.ts'); put('b.ts');
  reply = (_, n) => (n === 2 ? { hang: true } : { content: 'ok' });
  const job = start(['run', '--prompt', 'p', '--out', 'out', 'a.ts', 'b.ts']);
  onChat = () => { if (requests.length === 2) job.child.kill('SIGKILL'); };
  await job.ended;
  assert.match((await cli('run', '--prompt', 'p', '--out', 'out', 'a.ts', 'b.ts')).out, /1 done, 1 already done/);
});

test('two runs cannot share an output folder', async () => {
  put('a.ts');
  reply = () => ({ hang: true });
  const first = start(['run', '--prompt', 'p', '--out', 'out', 'a.ts']);
  await new Promise<void>((ok) => (onChat = ok));
  const second = await cli('run', '--prompt', 'p', '--out', 'out', 'a.ts');
  assert.equal(second.code, 4);
  assert.match(second.err, /Another Inhouse run/);
  first.child.kill('SIGINT');
  await first.ended;
});

test('never overwrites files it did not write, or results edited since', async () => {
  put('a.ts'); put('out/notes.md', 'mine');
  assert.equal((await run('a.ts')).code, 4);
  rmSync(join(dir, 'out'), { recursive: true });
  await run('a.ts');
  put('out/a.ts.md', 'edited'); put('a.ts', 'changed');
  assert.equal((await run('a.ts')).code, 4);
  assert.equal(get('out/a.ts.md'), 'edited');
  assert.equal((await run('--force', 'a.ts')).code, 0);
  assert.equal(get('out/a.ts.md'), 'fine\n');
});

const schema = JSON.stringify({ type: 'object', required: ['n'], properties: { n: { type: 'number' } } });
test('checks the schema, retries once, and reports what still fails', async () => {
  put('s.json', schema); put('a.ts'); put('b.ts');
  reply = (_, n) => ({ content: n === 1 ? '{"n":"one"}' : n === 2 ? '```json\n{"n":1}\n```' : 'nope' });
  const r = await run('--schema', 's.json', 'a.ts', 'b.ts');
  assert.equal(r.code, 2);
  assert.deepEqual(JSON.parse(get('out/a.ts.json')), { n: 1 });
  assert.match(requests[1].messages.at(-1).content, /must be number/);
  assert.equal(requests.length, 4);
  assert.match(r.out, /Failed: b\.ts: was not valid JSON \(tried twice\)/);
  assert.ok(!existsSync(join(dir, 'out/b.ts.json')));
});

test('fails large, cut-short and silently trimmed files without saving them', async () => {
  config({}, { contextTokens: 10000, maxOutputTokens: 1000 });
  put('big.ts', 'x'.repeat(40000)); put('cut.ts'); put('trim.ts', 'y '.repeat(5000));
  reply = (b) => (b.messages[1].content.includes('y y') ? { content: 'ok', promptTokens: 50 } : { content: 'half', finish: 'length' });
  const r = await run('big.ts', 'cut.ts', 'trim.ts');
  assert.equal(r.code, 2);
  assert.match(r.out, /big\.ts: too large/);
  assert.match(r.out, /cut\.ts: the answer was cut short/);
  assert.match(r.out, /trim\.ts: the server appears to have cut the input/);
  assert.equal(requests.length, 2);
  assert.ok(!existsSync(join(dir, 'out/cut.ts.md')));
});

test('an unreachable machine fails at once with its own code', async () => {
  put('a.ts');
  server.close(); server.closeAllConnections();
  const r = await run('a.ts');
  assert.equal(r.code, 3);
  assert.match(r.err, /Cannot reach .*sandbox/);
  assert.match(r.err, /unless the user says yes/);
  assert.ok(!existsSync(join(dir, 'out')));
  assert.equal((await cli('models')).code, 3);
});

test('losing the machine mid-job stops, keeping finished files', async () => {
  put('a.ts'); put('b.ts'); put('c.ts');
  reply = (_, n) => { if (n === 2) { server.close(); return { drop: true }; } return { content: 'ok' }; };
  const r = await run('a.ts', 'b.ts', 'c.ts');
  assert.equal(r.code, 3, r.out + r.err);
  assert.match(r.out, /1 done, 0 already done, 0 failed, 2 left/);
  assert.equal(requests.length, 2);
});

test('one dropped request fails that file only', async () => {
  put('a.ts'); put('b.ts');
  reply = (_, n) => (n === 1 ? { drop: true } : { content: 'ok' });
  const r = await run('a.ts', 'b.ts');
  assert.equal(r.code, 2);
  assert.match(r.out, /1 done, 0 already done, 1 failed, 0 left/);
});

test('a wrong model name fails once, before any file is sent', async () => {
  writeFileSync(join(base, 'config.json'), JSON.stringify({ endpoints: { box: { url, models: { absent: { purpose: 'x' } } } } }));
  put('a.ts'); put('b.ts');
  const r = await run('a.ts', 'b.ts');
  assert.equal(r.code, 1);
  assert.match(r.err, /does not have the model "absent"\. It has: small:latest/);
  assert.equal(requests.length, 0);
});

test('--no-sample keeps model output and server text out of the report', async () => {
  put('a.ts'); put('b.ts');
  reply = (_, n) => (n === 1 ? { content: 'PRIVATE' } : { status: 400, content: 'PRIVATE echoed' });
  const r = await run('--no-sample', 'a.ts', 'b.ts');
  assert.doesNotMatch(r.out + r.err, /PRIVATE/);
  assert.match(r.out, /HTTP 400/);
});

test('--quote reports made-up quotes, also for results from an earlier run', async () => {
  put('q.json', JSON.stringify({ type: 'object', required: ['ev'], properties: { ev: { type: 'string' } } }));
  put('a.diff', '-old line\n+  const a = 1;\n'); put('b.diff', '+const b = 2;\n');
  reply = (_, n) => ({ content: JSON.stringify({ ev: n === 1 ? '+ const a  = 1;' : 'const b = 3;' }) });
  const r = await run('--schema', 'q.json', '--quote', 'ev', 'a.diff', 'b.diff');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Quotes: 1 not found[\s\S]*\n  b\.diff/);
  assert.doesNotMatch(r.out, /\n  a\.diff/);
  const again = await run('--json', '--schema', 'q.json', '--quote', 'ev', 'a.diff', 'b.diff');
  assert.deepEqual(JSON.parse(again.out).quoteMissing, ['b.diff']);
  assert.equal(requests.length, 2);
  assert.match((await cli('status', 'out')).out, /Quotes: 1 not found/);
});

test('--quote needs a property the schema has', async () => {
  put('s.json', schema); put('a.ts');
  assert.equal((await run('--quote', 'n', 'a.ts')).code, 1);
  assert.match((await run('--schema', 's.json', '--quote', 'nope', 'a.ts')).err, /no top-level property "nope"/);
  assert.equal(requests.length, 0);
});

test('quoteFound', () => {
  const src = '@@ -1 +1 @@\n-  first(old);\n   kept();\n+  first(new);\n+  last();';
  assert.ok(quoteFound('-first(old);\n+first(new);', src));
  assert.ok(quoteFound('first(new); last();', src));
  assert.ok(quoteFound(['kept();', 'last();'], src));
  assert.ok(quoteFound([], src));
  for (const q of ['', '-', '}', undefined, [''], 'first(other);', '-first(old);\n+invented();']) assert.ok(!quoteFound(q, src), String(q));
});

test('an empty --inputs-from list is an error, not a plain prompt', async () => {
  put('list', '\n');
  assert.equal((await run('--inputs-from', 'list')).code, 1);
  put('a.ts'); put('list', 'a.ts\n');
  assert.equal((await run('--inputs-from', 'list')).code, 0);
});

test('models shows purpose and status', async () => {
  const r = await cli('models');
  assert.equal(r.code, 0);
  assert.match(r.out, /box\/small[\s\S]*testing[\s\S]*ready/);
});

test('config rejects misspelt settings', () => {
  assert.throws(() => parseConfig({ endpoints: { a: { url: 'http://x', models: { m: { purpose: 'p' } } } }, blocked: ['x'] }), /unknown setting "blocked"/);
});

test('patterns', () => {
  assert.ok(matchesPattern('/r/clients/acme/a.ts', 'acme'));
  assert.ok(matchesPattern('/r/clients/acme/a.ts', 'clients/*/a.ts'));
  assert.ok(matchesPattern('/r/Clients/a.ts', 'clients/'));
  assert.ok(matchesPattern('/r/x/y/z.sql', 'x/**/*.sql'));
  assert.ok(!matchesPattern('/r/acme-two/a.ts', 'acme'));
  assert.ok(!matchesPattern('/r/environment.ts', '.env'));
});

test('clean removes thinking and whole-answer fences only', () => {
  assert.equal(clean('<think>\nhm\n</think>\nyes', false), 'yes');
  assert.throws(() => clean('<think>\nhm', false), /only its thinking/);
  assert.equal(clean('a\n```\nb\n```', true), 'a\n```\nb\n```');
});
