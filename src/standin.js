// Local Docker gets one self-contained Python script. Only distribution
// sources are included. No code supplied by a fixture is imported.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from './project.js';

export function standinServer() {
  const assets = path.join(ROOT, 'skills/write-eval/assets');
  const engine = readFileSync(path.join(assets, 'standin.py'), 'utf8');
  const modules = path.join(assets, 'protocols');
  const parts = [readFileSync(path.join(assets, 'local_events.py'), 'utf8'), 'local_events = LocalEvents', 'PROTOCOLS = {}'];
  for (const file of readdirSync(modules).filter((name) => name.endsWith('.py')).sort()) {
    const name = path.basename(file, '.py');
    if (!/^[a-z][a-z0-9_]*$/.test(name)) throw new Error('Invalid protocol module name');
    const source = readFileSync(path.join(modules, file), 'utf8').trimEnd();
    parts.push('def _protocol_' + name + '():', source.replace(/^(.+)$/gm, '    $1'), '    return respond',
      "PROTOCOLS['" + name.replaceAll('_', '-') + "'] = _protocol_" + name + '()', '');
  }
  const marker = /# BEGIN protocol loader[\s\S]+?# END protocol loader/;
  if (!marker.test(engine)) throw new Error('The stand-in protocol loader is missing');
  return engine.replace(marker, () => parts.join('\n'));
}
