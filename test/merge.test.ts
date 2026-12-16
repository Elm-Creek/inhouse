import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const MERGE = join(dirname(fileURLToPath(import.meta.url)), '../skill/inhouse/merge');
const JOB = '.inhouse/up';
const dirs: string[] = [];
let dir: string, base: string, next: string;

const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' }).trim();
const script = (name: string, ...args: string[]) => {
  const r = spawnSync('bash', [join(MERGE, name), ...args], { cwd: dir, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
function put(name: string, data: string | Buffer) {
  mkdirSync(dirname(join(dir, name)), { recursive: true });
  writeFileSync(join(dir, name), data);
}
const get = (name: string) => readFileSync(join(dir, JOB, name), 'utf8');
const lines = (name: string) => get(name).split('\n').filter(Boolean).sort();
function commit(): string {
  git('add', '-A', '-f');
  git('commit', '-qm', 'x');
  return git('rev-parse', 'HEAD');
}

// An upstream with two versions, and a fork still on the first.
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'inhouse-merge-')));
  dirs.push(dir);
  git('init', '-q');
  put('src/kit.ts', 'export const kit = 1;\n');
  put('src/both.ts', 'export const both = 1;\n');
  base = commit();
  put('src/kit.ts', 'export const kit = 2;\n');
  put('src/both.ts', 'export const both = 2;\n');
  put('src/with space.ts', 'export const a = 1;\n');
  put('src/kit.test.ts', 'test\n');
  put('docs/guide.md', 'guide\n');
  put('.env.example', 'KEY=upstream\n');
  put('logo.png', Buffer.from([0, 1, 2, 0]));
  next = commit();
  git('checkout', '-q', '--detach', base);
  put('src/both.ts', 'export const both = 3;\n');
  put('src/own.ts', 'export const own = 1;\n');
  put('src/own.test.ts', 'test\n');
  put('notes.md', 'notes\n');
  commit();
});
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

test('prepare.sh sorts upstream files and writes a diff for each one to send', () => {
  const r = script('prepare.sh', base, next, JOB);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(lines('inputs.txt'), ['both', 'kit', 'with space'].map((f) => `${JOB}/diffs/src/${f}.ts.diff`));
  assert.deepEqual(lines('docs-and-tests.txt'), ['docs/guide.md', 'src/kit.test.ts']);
  assert.deepEqual(lines('not-sent.txt'), ['.env.example', 'logo.png (binary)']);
  assert.deepEqual(lines('both-changed.txt'), ['src/both.ts']);
  assert.match(get('diffs/src/kit.ts.diff'), /^\+export const kit = 2;$/m);
  assert.ok(!existsSync(join(dir, JOB, 'diffs/.env.example.diff')));
  assert.match(r.out, /3 diffs to summarise, 2 not sent, 2 docs and tests listed only, 1 changed on both sides/);
  assert.match(r.out, /^inhouse run .*--inputs-from \.inhouse\/up\/inputs\.txt/m);
});

test('prepare.sh refuses a folder that is in use or outside the repository', () => {
  put(`${JOB}/mine.txt`, 'mine');
  assert.equal(script('prepare.sh', base, next, JOB).code, 1);
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'inhouse-out-')));
  dirs.push(outside);
  const r = script('prepare.sh', base, next, outside);
  assert.equal(r.code, 1);
  assert.match(r.err, /inside this repository/);
});

test('own-files.sh needs results, then lists changes, then our own code files', () => {
  assert.equal(script('prepare.sh', base, next, JOB).code, 0);
  assert.match(script('own-files.sh', base, JOB).err, /No results/);

  const result = (file: string, importance: string, effect: string) =>
    put(`${JOB}/results/${JOB}/diffs/src/${file}.diff.json`, JSON.stringify({ importance, effect }));
  result('kit.ts', 'medium', 'kit is\nnow 2');
  result('both.ts', 'high', 'both is now 2');
  result('with space.ts', 'low', 'nothing');
  const first = script('own-files.sh', base, JOB);
  assert.equal(first.code, 0, first.err);
  assert.equal(get('changes.md'), 'C1. (high, src/both.ts) both is now 2\nC2. (medium, src/kit.ts) kit is now 2\n');

  put(`${JOB}/changes.md`, 'C1. both is now 2\n');
  const second = script('own-files.sh', base, JOB);
  assert.equal(second.code, 0, second.err);
  assert.deepEqual(lines('own/inputs.txt'), ['src/both.ts', 'src/own.ts']);
  assert.match(second.out, /2 of our files to check against 1 changes/);
  assert.equal(get('changes.md'), 'C1. both is now 2\n');
});
