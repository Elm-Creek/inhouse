import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { InhouseError } from './errors.ts';

export type ModelConfig = {
  purpose: string;
  contextTokens: number;
  maxOutputTokens: number;
  reasoningEffort?: string;
};
export type Endpoint = { url: string; models: Record<string, ModelConfig> };
export type Config = {
  endpoints: Record<string, Endpoint>;
  defaultModel?: string;
  allow: string[];
  block: string[];
  concurrency: number;
  timeoutSeconds: number;
};
export type Target = { ref: string; machine: string; url: string; model: string; settings: ModelConfig };

export function configPath(): string {
  return (
    process.env.INHOUSE_CONFIG ??
    join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'inhouse', 'config.json')
  );
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function loadConfig(path = configPath()): Config {
  if (!existsSync(path)) throw new InhouseError(`No config file at ${path}. See the README for an example.`);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new InhouseError(`Config ${path} is not valid JSON: ${(e as Error).message}`);
  }
  return parseConfig(raw, path);
}

export function parseConfig(raw: unknown, path = 'config'): Config {
  const bad = (what: string): never => {
    throw new InhouseError(`Config ${path}: ${what}`);
  };
  const only = (o: Record<string, unknown>, keys: string[], where: string) => {
    // A misspelt "block" must not silently mean "nothing is blocked".
    for (const k of Object.keys(o)) if (!keys.includes(k)) bad(`unknown setting "${k}" in ${where}`);
  };
  const strings = (v: unknown, name: string): string[] => {
    if (v === undefined) return [];
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !x.trim())) bad(`"${name}" must be a list of strings`);
    return v as string[];
  };
  const positive = (v: unknown, name: string, fallback: number): number => {
    if (v === undefined) return fallback;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) bad(`"${name}" must be a whole number above 0`);
    return v as number;
  };

  if (!isObject(raw)) return bad('must be a JSON object');
  only(raw, ['endpoints', 'defaultModel', 'allow', 'block', 'concurrency', 'timeoutSeconds'], 'the config');
  if (!isObject(raw.endpoints) || !Object.keys(raw.endpoints).length) return bad('"endpoints" must name at least one machine');

  const endpoints: Record<string, Endpoint> = {};
  for (const [name, e] of Object.entries(raw.endpoints)) {
    if (!isObject(e)) return bad(`endpoint "${name}" must be an object`);
    only(e, ['url', 'models'], `endpoint "${name}"`);
    if (typeof e.url !== 'string' || !/^https?:\/\//.test(e.url) || !URL.canParse(e.url)) return bad(`endpoint "${name}" needs an http(s) "url"`);
    if (!isObject(e.models) || !Object.keys(e.models).length) return bad(`endpoint "${name}" needs at least one entry in "models"`);
    const models: Record<string, ModelConfig> = {};
    for (const [id, m] of Object.entries(e.models)) {
      const where = `model "${name}/${id}"`;
      if (!isObject(m)) return bad(`${where} must be an object`);
      only(m, ['purpose', 'contextTokens', 'maxOutputTokens', 'reasoningEffort'], where);
      if (typeof m.purpose !== 'string' || !m.purpose.trim()) return bad(`${where} needs a "purpose" line`);
      if (m.reasoningEffort !== undefined && typeof m.reasoningEffort !== 'string') return bad(`${where}: "reasoningEffort" must be text`);
      models[id] = {
        purpose: m.purpose,
        contextTokens: positive(m.contextTokens, 'contextTokens', 32768),
        maxOutputTokens: positive(m.maxOutputTokens, 'maxOutputTokens', 4096),
        ...(m.reasoningEffort ? { reasoningEffort: m.reasoningEffort } : {}),
      };
    }
    endpoints[name] = { url: e.url.replace(/\/+$/, '').replace(/\/v1$/, ''), models };
  }
  if (raw.defaultModel !== undefined && typeof raw.defaultModel !== 'string') bad('"defaultModel" must be text');
  const config: Config = {
    endpoints,
    ...(raw.defaultModel ? { defaultModel: raw.defaultModel as string } : {}),
    allow: strings(raw.allow, 'allow'),
    block: strings(raw.block, 'block'),
    concurrency: positive(raw.concurrency, 'concurrency', 1),
    timeoutSeconds: positive(raw.timeoutSeconds, 'timeoutSeconds', 600),
  };
  if (config.defaultModel) pickTarget(config, config.defaultModel);
  return config;
}

export function listTargets(config: Config): Target[] {
  return Object.entries(config.endpoints).flatMap(([machine, e]) =>
    Object.entries(e.models).map(([model, settings]) => ({ ref: `${machine}/${model}`, machine, url: e.url, model, settings })),
  );
}

export function pickTarget(config: Config, wanted?: string): Target {
  const all = listTargets(config);
  const want = wanted ?? config.defaultModel;
  const names = all.map((t) => t.ref).join(', ');
  if (!want) {
    if (all.length === 1) return all[0]!;
    throw new InhouseError(`Choose a model with --model, or set "defaultModel". Configured: ${names}`);
  }
  const hits = all.filter((t) => t.ref === want || t.model === want);
  if (hits.length === 1) return hits[0]!;
  throw new InhouseError(
    hits.length ? `"${want}" is on more than one machine. Use one of: ${hits.map((t) => t.ref).join(', ')}` : `"${want}" is not in the config. Configured: ${names}`,
  );
}
