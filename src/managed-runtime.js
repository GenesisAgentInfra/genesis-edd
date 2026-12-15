// A model is an optional producer of proposals, never a runner. Endpoint,
// disclosure and execution permission are operator options, not request data.
import { isDeepStrictEqual } from 'node:util';
import { inspectRuntime } from './runtime-inspect.js';
import { beginAttempt, constrain, feedback, instructions, maxAttempts, parseAgentJSON, proposalFor } from './runtime-agent.js';
import { validateDeclaration } from './runtime-contract.js';
import { runtimeProblem } from './runtime-harness.js';
import { resolveRuntime } from './prepare.js';
import { runRuntimeTasks } from './run.js';

// Chat-completions compatible JSON transport. Do not follow redirects or
// propagate provider errors, which can echo headers or project snippets.
export async function requestProposal(input) {
  const { GENESIS_EDD_RUNTIME_AGENT_URL: url, GENESIS_EDD_RUNTIME_AGENT_MODEL: model, GENESIS_EDD_RUNTIME_AGENT_KEY: key } = process.env;
  const endpoint = URL.parse(url);
  if (!model || !endpoint || endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
      !(endpoint.protocol === 'https:' || (endpoint.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(endpoint.hostname)))) {
    throw runtimeProblem('agent_configuration', 'Set GENESIS_EDD_RUNTIME_AGENT_MODEL and GENESIS_EDD_RUNTIME_AGENT_URL to an HTTPS or loopback HTTP chat completions endpoint.');
  }
  let content;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000);
  try {
    const response = await fetch(endpoint, { method: 'POST', redirect: 'error', signal: controller.signal,
      headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({ model, messages: [{ role: 'system', content: instructions }, { role: 'user', content: JSON.stringify(input) }],
        response_format: { type: 'json_object' } }) });
    if (!response.ok) throw new Error();
    let size = 0;
    const chunks = [];
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 262144) throw new Error();
      chunks.push(chunk);
    }
    content = JSON.parse(Buffer.concat(chunks).toString('utf8')).choices[0].message.content;
  } catch { throw runtimeProblem('agent_unavailable', 'The runtime model request failed. Check the configured endpoint, model and authorization.'); }
  finally { clearTimeout(timer); controller.abort(); }
  return parseAgentJSON(content);
}

// The model can choose a project entry and manifest-driven commands, not
// inline programs, arbitrary downloads or access to the operator's secrets.
function checkCommands(repo, runtime, fixed) {
  const disallow = () => { throw runtimeProblem('agent_command_unsupported', 'Use a project entry and manifest-derived installation/build steps. Review custom commands and supply them explicitly.'); };
  const detected = resolveRuntime(repo, { runtime: runtime.runtime, workingDirectory: runtime.workingDirectory }).runtime;
  for (const key of ['install', 'build']) {
    if (!fixed[key] && runtime[key].length && !isDeepStrictEqual(runtime[key], detected[key])) disallow();
  }
  if (fixed.start) return;
  const [bin, ...args] = runtime.start;
  if (isDeepStrictEqual(runtime.start, detected.start)) return;
  const file = /^[a-zA-Z0-9_@/.-]+$/;
  if (['python', 'python3', 'node', '.venv/bin/python'].includes(bin) && args.length === 1 && file.test(args[0]) && !/^[-/]/.test(args[0]) && !args[0].includes('..')) return;
  if (['python', 'python3', '.venv/bin/python'].includes(bin) && args.length === 2 && args[0] === '-m' && /^[\w.]+$/.test(args[1])) return;
  if (['npm', 'yarn', 'pnpm'].includes(bin) && args[0] === 'run' && args.length === 2 && /^[a-zA-Z][\w:-]*$/.test(args[1])) return;
  if (['uvicorn', '.venv/bin/uvicorn'].includes(bin) && /^[\w.]+:\w+$/.test(args[0] ?? '') && (args.length === 1 ||
      (args.length === 3 && args[1] === '--port' && args[2] === String(runtime.interface.port)))) return;
  if (runtime.runtime.name === 'dockerfile' && !args.length && /^\.\/[a-zA-Z0-9_/-]+$/.test(bin)) return;
  disallow();
}

export async function managedRuntime(repo, { mode, fixed, probe, cases, timeout, share, propose = requestProposal }) {
  validateDeclaration(fixed);
  // Only disclose field names, not caller commands/arguments or request bytes.
  const fixedFields = Object.keys(fixed).flatMap((key) => ['runtime', 'interface'].includes(key)
    ? Object.keys(fixed[key]).map((field) => `${key}.${field}`) : [key]);
  const inspect = () => inspectRuntime(repo, { share, fixed: fixedFields, fixedProbe: probe !== undefined });
  const context = inspect();
  const history = [];
  let previous, sourceDigest;
  for (;;) {
    const value = await propose(structuredClone({ ...context, attempt: history.length + 1, maxAttempts, previous, history }));
    // Apply the same JSON size and number limits to local model callbacks.
    const review = proposalFor(context, propose === requestProposal ? value : parseAgentJSON(JSON.stringify(value)));
    const agent = { mode: 'managed', history, evidence: review.evidence, analysis: review.analysis };
    if (inspect().context_digest !== context.context_digest) {
      return { status: 'blocked', stage: 'stale', execution_status: 'blocked', saved: false, agent };
    }
    if (review.status) return { ...review, saved: false, agent };
    const declaration = constrain(fixed, review.declaration);
    const prepared = resolveRuntime(repo, declaration, mode !== 'prepare');
    if (!prepared.digest) return { ...prepared, saved: false, agent };
    checkCommands(repo, prepared.runtime, fixed);
    if (mode === 'prepare') return { ...prepared, saved: false, agent };
    const request = probe ?? review.probe;
    const attempt = beginAttempt(history, prepared, request);
    const result = runRuntimeTasks(repo, prepared, { name: 'standalone', disposable: true, sourceDigest,
      probe: request, cases: mode === 'eval' ? cases : [], timeout });
    sourceDigest ??= result.source_digest;
    const entry = feedback(attempt, result);
    history.push(entry);
    if (!entry.retry) return { ...result, runtime: prepared.runtime, runtime_digest: prepared.digest, agent };
    previous = { runtime: review.declaration, ...(probe === undefined ? { probe: value.probe } : {}) };
  }
}
