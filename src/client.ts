import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { Target } from './config.ts';
import { InhouseError, UnreachableError } from './errors.ts';

const CONNECT_MS = 5000;
const MAX_BODY = 50 * 1024 * 1024;

/** The server answered, but not with success. */
export class ServerError extends Error {
  readonly status: number;
  constructor(status: number, detail: string) {
    super(`HTTP ${status}${detail ? `: ${detail}` : ''}`);
    this.status = status;
  }
}
export class ItemTimeout extends Error {}

// node:http and not fetch: fetch gives up after five minutes without headers,
// and a slow model can take longer than that to answer.
function call(method: string, url: string, body: unknown, timeoutMs: number, signal?: AbortSignal): Promise<string> {
  return new Promise((done, fail) => {
    const u = new URL(url);
    const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const req = (u.protocol === 'https:' ? httpsRequest : httpRequest)(u, {
      method,
      agent: false,
      ...(signal ? { signal } : {}),
      headers: data ? { 'content-type': 'application/json', 'content-length': data.length } : {},
    });
    const connect = setTimeout(() => req.destroy(Object.assign(new Error('no answer'), { code: 'ETIMEDOUT' })), CONNECT_MS);
    const total = setTimeout(() => req.destroy(new ItemTimeout(`No result after ${Math.round(timeoutMs / 1000)} seconds`)), timeoutMs);
    const clear = () => { clearTimeout(connect); clearTimeout(total); };
    const stop = (e: Error) => {
      clear();
      if (e instanceof ItemTimeout || signal?.aborted) return fail(e);
      const code = (e as NodeJS.ErrnoException).code ?? e.message;
      fail(new UnreachableError(`Cannot reach ${u.host} (${code}). Is the machine awake and on your private network? If this agent runs in a sandbox, it may be blocking network access.`));
    };
    req.on('socket', (s) => s.once('connect', () => clearTimeout(connect)));
    req.on('error', stop);
    req.on('response', (res) => {
      const parts: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => {
        size += c.length;
        if (size > MAX_BODY) return void req.destroy(new Error('answer too large'));
        parts.push(c);
      });
      res.on('error', stop);
      res.on('end', () => {
        clear();
        const text = Buffer.concat(parts).toString('utf8');
        const status = res.statusCode ?? 0;
        if (status >= 200 && status < 300) return done(text);
        let detail = text;
        try {
          const e = JSON.parse(text).error;
          detail = typeof e === 'string' ? e : (e?.message ?? text);
        } catch { /* not JSON */ }
        fail(new ServerError(status, String(detail).replace(/\s+/g, ' ').slice(0, 200)));
      });
    });
    req.end(data);
  });
}

export async function serverModels(url: string): Promise<string[]> {
  const text = await call('GET', `${url}/v1/models`, undefined, 15000);
  try {
    return (JSON.parse(text).data as { id: string }[]).map((m) => String(m.id));
  } catch {
    throw new InhouseError(`${url} answered, but not like an OpenAI-compatible model server.`);
  }
}

export const hasModel = (available: string[], model: string): boolean =>
  available.includes(model) || available.includes(`${model}:latest`);

/** One check before a job, so a wrong name fails once and not once per file. */
export async function preflight(t: Target): Promise<void> {
  let available: string[];
  try {
    available = await serverModels(t.url);
  } catch (e) {
    if (e instanceof ServerError) throw new InhouseError(`${t.machine} refused the model list: ${e.message}`);
    throw e;
  }
  if (!hasModel(available, t.model))
    throw new InhouseError(`${t.machine} does not have the model "${t.model}". It has: ${available.join(', ') || 'none'}`);
}

export type Message = { role: 'system' | 'user' | 'assistant'; content: string };
export type Answer = { text: string; promptTokens: number; outputTokens: number; cutShort: boolean };

export async function chat(t: Target, messages: Message[], schema: object | undefined, timeoutMs: number, signal?: AbortSignal): Promise<Answer> {
  const text = await call(
    'POST',
    `${t.url}/v1/chat/completions`,
    {
      model: t.model,
      messages,
      temperature: 0.2,
      stream: false,
      max_tokens: t.settings.maxOutputTokens,
      ...(t.settings.reasoningEffort ? { reasoning_effort: t.settings.reasoningEffort } : {}),
      ...(schema ? { response_format: { type: 'json_schema', json_schema: { name: 'result', strict: true, schema } } } : {}),
    },
    timeoutMs,
    signal,
  );
  let r: any;
  try {
    r = JSON.parse(text);
  } catch {
    throw new ServerError(200, 'the answer was not JSON');
  }
  const choice = r?.choices?.[0];
  if (!choice) throw new ServerError(200, 'the answer held no result');
  return {
    text: String(choice.message?.content ?? ''),
    promptTokens: Number(r.usage?.prompt_tokens ?? 0),
    outputTokens: Number(r.usage?.completion_tokens ?? 0),
    cutShort: choice.finish_reason === 'length',
  };
}
