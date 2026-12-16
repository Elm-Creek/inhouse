import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import type { Config } from './config.ts';
import { EXIT, InhouseError } from './errors.ts';

/** Never sent, whatever the config says. */
export const SECRET_PATTERNS = [
  '.env', '.env.*', '*.env', '.envrc', '*.pem', '*.key', '*.p12', '*.pfx', '*.jks', '*.keystore', '*.kdbx',
  'id_rsa*', 'id_dsa*', 'id_ecdsa*', 'id_ed25519*', '.npmrc', '.netrc', '.pypirc', '.pgpass', '.git-credentials',
  'credentials.json', 'service-account*.json', '.git', '.ssh', '.aws', '.gnupg', '.kube', '*.keychain-db',
];

const expandHome = (p: string) => (p === '~' || p.startsWith('~/') ? join(homedir(), p.slice(1)) : p);

function globToRegex(glob: string): string {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === '*' && glob[i + 1] === '*') {
      i++;
      if (glob[i + 1] === '/') { i++; out += '(?:.*/)?'; } else out += '.*';
    } else if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return out;
}

/**
 * A pattern with no slash matches any file or folder name. One with a slash
 * matches a path: from the root if absolute, otherwise at any depth. A matched
 * folder covers everything in it. Case is ignored, as macOS does.
 */
export function matchesPattern(path: string, pattern: string): boolean {
  let p = expandHome(pattern.trim()).replace(/^\.\//, '').replace(/\/+$/, '');
  if (isAbsolute(p) && !/[*?]/.test(p)) p = realish(p);
  const body = globToRegex(p);
  const re = isAbsolute(p) ? `^${body}(?:/|$)` : `(?:^|/)${body}(?:/|$)`;
  return new RegExp(re, 'i').test(path.split(sep).join('/'));
}

/** Resolve links in the part of a path that exists, and keep the rest. */
export function realish(path: string): string {
  let at = resolve(path);
  const rest: string[] = [];
  while (!existsSync(at) && at !== parse(at).root) {
    rest.unshift(basename(at));
    at = dirname(at);
  }
  return join(realpathSync(at), ...rest);
}

export const isInside = (path: string, folder: string): boolean => {
  const r = relative(folder, path);
  return r === '' || (r !== '..' && !r.startsWith(`..${sep}`) && !isAbsolute(r));
};

export function projectRoot(cwd: string): string {
  let root = cwd;
  try {
    root = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || cwd;
  } catch {
    // Not a git repository: the current folder is the limit.
  }
  root = realpathSync(root);
  if (root === realpathSync(homedir()) || root === parse(root).root)
    throw new InhouseError(`Refusing to treat ${root} as a project. Run Inhouse from inside a project folder.`, EXIT.refused);
  return root;
}

export class Policy {
  readonly root: string;
  readonly allowed: string[];
  readonly block: string[];
  constructor(config: Pick<Config, 'allow' | 'block'>, root: string) {
    this.root = root;
    this.allowed = [root, ...config.allow.map((p) => realish(expandHome(p)))];
    this.block = config.block;
  }

  /** Returns the real path, or throws naming the file and the rule. */
  check(given: string, use: 'read' | 'write', cwd = process.cwd()): string {
    const asked = resolve(cwd, expandHome(given));
    const real = realish(asked);
    // The name asked for is checked too, so a blocked link name stays blocked.
    for (const path of new Set([real, asked])) {
      const secret = SECRET_PATTERNS.find((p) => matchesPattern(path, p));
      if (secret) throw new InhouseError(`Refused: ${given} looks like a secret or private file (${secret}). Nothing was sent.`, EXIT.refused);
      const blocked = this.block.find((p) => matchesPattern(path, p));
      if (blocked) throw new InhouseError(`Refused: ${given} is on your block list (${blocked}). Nothing was sent.`, EXIT.refused);
    }
    if (!this.allowed.some((a) => isInside(real, a)))
      throw new InhouseError(
        `Refused: ${given} is outside the current project and the folders allowed in your config. ${use === 'read' ? 'Nothing was sent.' : 'Nothing was written.'}`,
        EXIT.refused,
      );
    if (use === 'read') {
      if (!existsSync(real)) throw new InhouseError(`File not found: ${given}`);
      if (!statSync(real).isFile()) throw new InhouseError(`Not a file: ${given}. List files, not folders.`);
    }
    return real;
  }
}
