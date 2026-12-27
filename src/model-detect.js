import { spawnSync } from 'node:child_process';
import { existsSync, closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import path from 'node:path';

// Advisory signals only. A match cannot confer consent, and an empty result
// cannot establish that the app works without a model.
const signals = {
  openai: /\b(?:OPENAI_API_KEY|api\.openai\.com|openai\s*\(|from\s+openai\b|import\s+openai\b)|['"](?:openai|@openai\/[^'"]+?)['"]/i,
  anthropic: /\b(?:ANTHROPIC_API_KEY|api\.anthropic\.com|anthropic\s*\(|from\s+anthropic\b|import\s+anthropic\b)|['"](?:anthropic|@anthropic-ai\/[^'"]+?)['"]/i,
};
const exclude = /(?:^|[\/_.-])(?:tests?|testing|specs?|examples?|samples?|fixtures?|mocks?|docs?|configs?|settings|credentials?|secrets?|passwords?|tokens?|keys?|dotenv|env|generated|dist|build|coverage|vendor|third_party|node_modules|openspec)(?:[\/_.-]|$)/i;
const source = /\.(?:[mc]?[jt]sx?|py|java|kt|go|rs|rb|php|cs|swift|vue|svelte)$/i;

export function modelHints(repo) {
  const root = realpathSync(repo);
  const windows = process.platform === 'win32';
  const git = windows ? (process.env.PATH ?? '').split(';').filter((dir) => /^[a-z]:[\\/]/i.test(dir))
    .map((dir) => path.join(dir, 'git.exe')).find((file) => existsSync(file) && !file.toLowerCase().startsWith(root.toLowerCase() + path.sep)) : '/usr/bin/git';
  if (!git) return [];
  const listing = spawnSync(git, ['-C', root, '-c', 'core.fsmonitor=false', 'ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
    cwd: path.parse(root).root, encoding: 'utf8', timeout: 2000, maxBuffer: 2 << 20,
    env: { ...(windows ? { SystemRoot: process.env.SystemRoot, PATH: path.dirname(git) } : { PATH: '/usr/bin:/bin' }),
      GIT_CEILING_DIRECTORIES: path.dirname(root), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: windows ? 'NUL' : '/dev/null' },
  });
  if (listing.status !== 0) return [];
  const found = new Set();
  const providers = Object.keys(signals);
  const buffer = Buffer.alloc(64 << 10);
  let budget = 4 << 20, files = 512;
  for (const name of listing.stdout.split('\0')) {
    if (!source.test(name) || exclude.test(name) || /(?:^|\/)\.|^\/|\.min\./.test(name)) continue;
    if (!files-- || !budget || found.size === providers.length) break;
    const file = path.join(root, name);
    let fd;
    try {
      if (realpathSync(file) !== file || !lstatSync(file).isFile()) continue;
      fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const info = fstatSync(fd);
      if (!info.isFile() || info.nlink !== 1) continue;
      const bytes = readSync(fd, buffer, 0, Math.min(buffer.length, budget), 0);
      budget -= bytes;
      const code = buffer.toString('utf8', 0, bytes);
      if (/\b[A-Z][A-Z0-9_]*_(?:BASE_URL|API_BASE|ENDPOINT)\b/.test(code) &&
          /\b[A-Z][A-Z0-9_]*_(?:API_KEY|TOKEN)\b/.test(code) && /\/chat\/completions\b/.test(code)) found.add('openai');
      for (const provider of providers) if (signals[provider].test(code)) found.add(provider);
    } catch {
      // Missing, unreadable and replaced entries give no signal.
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }
  return providers.filter(provider => found.has(provider));
}
