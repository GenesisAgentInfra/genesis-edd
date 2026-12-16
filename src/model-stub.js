// Assemble only shipped Python sources. Uninstrumented kits keep the original
// bytes and digests; no project paths, strings or binding names enter code.
import { readFileSync } from 'node:fs';

const source = (file) => readFileSync(new URL(`./harbor/${file}.py`, import.meta.url), 'utf8');
// Refuse a changed template instead of silently shipping a broken observer.
function insert(code, marker, replacement) {
  if (code.split(marker).length !== 2) throw new Error('Unexpected model stub template.');
  return code.replace(marker, () => replacement);
}

const base = source('model_stub');
const report = source('model_report');
export function modelStub(record) {
  if (!record) return base;
  let code = insert(base, '\nclass Stub(', `\n${source('model_usage')}\n\nclass Stub(`);
  code = insert(code, '    def do_GET(self):', `    def do_GET(self):
        if self.path == '/__edd/usage':
            return usage.serve(self)`);
  return insert(code, '        body = json.dumps(', `        usage.accepted(data['messages'])
        body = json.dumps(`);
}

// The verifier runs inside main. The agent runs outside it: ask the isolated
// Python interpreter in main for the same report, not the candidate itself.
export function observerAgent(adapter) {
  const script = `${report}\nprint(json.dumps(model_report()))`;
  const observer = insert(source('model_agent'), 'MODEL_READER = None', `MODEL_READER = ${JSON.stringify(script)}`);
  return [insert(adapter, '\nclass RuntimeAgent(BaseAgent):', '\nclass ApplicationAgent(BaseAgent):'), report, observer].join('\n\n');
}

export const probeVerifier = (record) => (record ? `${report}\n\n` : '') + source('verify_runtime');
