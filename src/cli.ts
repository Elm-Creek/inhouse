#!/usr/bin/env node
import { appendFileSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { hasModel, serverModels } from './client.ts';
import { listTargets, loadConfig, pickTarget } from './config.ts';
import { EXIT, InhouseError, UnreachableError } from './errors.ts';
import { jobStatus, type Report, runJob } from './job.ts';
import { Policy, projectRoot } from './policy.ts';

const HELP = `inhouse: hand bulk steps to a model on your own machine

  inhouse models [--json]
      List configured models, what each is for, and whether it can be reached.

  inhouse run --out <folder> (--prompt <text> | --prompt-file <file>) [files...]
      Run the prompt once per file and write one result each. With no files,
      run it once. Rerun the same command to continue an interrupted job.

      --inputs-from <file>   read more file names from a file, one per line (- for stdin)
      --context <file>       give every request this file as well (repeatable)
      --schema <file>        JSON schema each result must match
      --quote <property>     check that this property of each result, a quoted line,
                             really appears in the source file; report any that do not
      --ext <.ext>           extension for results without a schema (default .md)
      --model <name>         a configured model (default: "defaultModel")
      --concurrency <n>      requests at once (default: from the config)
      --no-sample            keep model output out of the report
      --force                replace results changed outside the job
      --json                 print the report as JSON

  inhouse status <folder> [--json]
      Show how many files are done, failed or left.

Exit codes: 0 done, 1 usage or config, 2 some files failed, 3 machine
unreachable, 4 refused by a safety limit, 130 interrupted.
`;

// Said here as well as in the skill, so every agent sees it when it matters.
const ASK_FIRST = 'The work is not finished. If you are an agent: do not do it yourself unless the user says yes. If you cannot ask, stop and report this.';

function log(report: Report, inputs: string[]): void {
  const path = join(process.env.XDG_STATE_HOME ?? join(homedir(), '.local', 'state'), 'inhouse', 'log.jsonl');
  const { model, output, seconds, promptTokens, outputTokens, total, done, skipped, left, exitCode } = report;
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    appendFileSync(path, `${JSON.stringify({ time: new Date().toISOString(), model, inputs, output, seconds, promptTokens, outputTokens, total, done, skipped, failed: report.failed.length, left, exitCode })}\n`, { mode: 0o600 });
  } catch (e) {
    console.error(`Could not write the log: ${(e as Error).message}`);
  }
}

function quoteLines(missing: string[] | undefined, out: string): string[] {
  if (!missing) return [];
  if (!missing.length) return ['Quotes: all found in the source files.'];
  const more = missing.length > 20 ? [`...and ${missing.length - 20} more. See: inhouse status ${out} --json`] : [];
  return [`Quotes: ${missing.length} not found in the source file. Check these results yourself:`, ...missing.slice(0, 20).map((m) => `  ${m}`), ...more];
}

function print(r: Report): void {
  const lines = [`${r.model}: ${r.done} done, ${r.skipped} already done, ${r.failed.length} failed, ${r.left} left, of ${r.total} (${r.seconds}s, ${r.promptTokens} tokens read, ${r.outputTokens} written)`, `Results: ${r.output}`];
  if (r.stopped) lines.push(`Stopped: ${r.stopped}`, 'Finished results are kept. Rerun the same command to continue.');
  if (r.exitCode === EXIT.unreachable) lines.push(ASK_FIRST);
  for (const f of r.failed.slice(0, 20)) lines.push(`Failed: ${f.input}: ${f.error}`);
  if (r.failed.length > 20) lines.push(`...and ${r.failed.length - 20} more. See: inhouse status ${r.output}`);
  lines.push(...quoteLines(r.quoteMissing, r.output));
  if (r.sample) lines.push('', `Sample (${r.sample.input}). Model output, unchecked:`, r.sample.text.trimEnd());
  console.log(lines.join('\n'));
}

async function models(args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { json: { type: 'boolean' } } });
  const config = loadConfig();
  const seen = new Map<string, Promise<string[] | Error>>();
  for (const e of Object.values(config.endpoints)) seen.set(e.url, serverModels(e.url).catch((x: Error) => x));
  const rows = await Promise.all(
    listTargets(config).map(async (t) => {
      const s = await seen.get(t.url)!;
      const status = s instanceof Error ? s.message : hasModel(s, t.model) ? 'ready' : 'not on this machine';
      return { model: t.ref, purpose: t.settings.purpose, default: !!config.defaultModel && pickTarget(config).ref === t.ref, status };
    }),
  );
  if (values.json) console.log(JSON.stringify(rows, null, 2));
  else for (const r of rows) console.log(`${r.model}${r.default ? ' (default)' : ''}\n  For: ${r.purpose}\n  Status: ${r.status}`);
  if (rows.some((r) => r.status === 'ready')) return EXIT.ok;
  console.error(ASK_FIRST);
  return EXIT.unreachable;
}

async function run(args: string[]): Promise<number> {
  const { values: v, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      out: { type: 'string' }, prompt: { type: 'string' }, 'prompt-file': { type: 'string' }, 'inputs-from': { type: 'string' },
      context: { type: 'string', multiple: true }, schema: { type: 'string' }, quote: { type: 'string' }, ext: { type: 'string' }, model: { type: 'string' },
      concurrency: { type: 'string' }, 'no-sample': { type: 'boolean' }, force: { type: 'boolean' }, json: { type: 'boolean' },
    },
  });
  if (!v.out) throw new InhouseError('--out is required');
  if ((v.prompt === undefined) === (v['prompt-file'] === undefined)) throw new InhouseError('Give either --prompt or --prompt-file');
  if (v.ext && v.schema) throw new InhouseError('--ext has no effect with --schema: results are .json');
  const config = loadConfig();
  const policy = new Policy(config, projectRoot(process.cwd()));
  const prompt = v.prompt ?? readFileSync(policy.check(v['prompt-file']!, 'read'), 'utf8');
  if (!prompt.trim()) throw new InhouseError('The prompt is empty');
  const inputs = [...positionals];
  if (v['inputs-from']) {
    const list = v['inputs-from'] === '-' ? readFileSync(0, 'utf8') : readFileSync(policy.check(v['inputs-from'], 'read'), 'utf8');
    inputs.push(...list.split(/\r?\n/).filter((l) => l.trim()));
    // An empty list is a mistake upstream, not a request for plain generation.
    if (!inputs.length) throw new InhouseError('--inputs-from named no files');
  }
  const concurrency = v.concurrency === undefined ? config.concurrency : Number(v.concurrency);
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new InhouseError('--concurrency must be a whole number above 0');

  const abort = new AbortController();
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(s, () => abort.abort());
  const report = await runJob({
    target: pickTarget(config, v.model), policy, prompt, inputs, context: v.context ?? [], out: v.out,
    ...(v.schema ? { schemaPath: v.schema } : {}), ...(v.ext ? { ext: v.ext } : {}), ...(v.quote !== undefined ? { quote: v.quote } : {}),
    force: !!v.force, concurrency, timeoutSeconds: config.timeoutSeconds, signal: abort.signal,
    onProgress: (l) => { if (process.stderr.isTTY) console.error(l); },
  });
  log(report, inputs);
  if (v['no-sample']) {
    delete report.sample;
    // A server's error text can quote the input.
    for (const f of report.failed) f.error = f.error.replace(/^(HTTP \d+):.*?( \(tried twice\))?$/, '$1$2');
  }
  if (v.json) console.log(JSON.stringify(report, null, 2));
  else print(report);
  return report.exitCode;
}

function status(args: string[]): number {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { json: { type: 'boolean' } } });
  if (positionals.length !== 1) throw new InhouseError('Usage: inhouse status <folder>');
  const s = jobStatus(realpathSync(positionals[0]!));
  if (values.json) console.log(JSON.stringify(s, null, 2));
  else {
    console.log(`${s.model}: ${s.done} done, ${s.failed.length} failed, ${s.left} left, of ${s.total}`);
    for (const f of s.failed) console.log(`Failed: ${f.input}: ${f.error}`);
    if (s.quoteMissing.length) console.log(quoteLines(s.quoteMissing, s.output).join('\n'));
  }
  return EXIT.ok;
}

async function main(): Promise<number> {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === 'help' || command === '--help' || command === '-h' || rest.includes('--help')) {
    console.log(HELP);
    return command ? EXIT.ok : EXIT.usage;
  }
  if (command === 'models') return models(rest);
  if (command === 'run') return run(rest);
  if (command === 'status') return status(rest);
  throw new InhouseError(`Unknown command "${command}". Try: inhouse help`);
}

main().then(
  (code) => { process.exitCode = code; },
  (e: Error) => {
    const asked = e instanceof InhouseError || String((e as NodeJS.ErrnoException).code ?? '').startsWith('ERR_PARSE_ARGS');
    console.error(asked ? e.message : `Unexpected error: ${e.message}`);
    if (e instanceof UnreachableError) console.error(ASK_FIRST);
    process.exitCode = e instanceof InhouseError ? e.exitCode : EXIT.usage;
  },
);
