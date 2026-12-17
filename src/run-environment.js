// An explicit choice belongs to the change. Never infer it from installed tools,
// a ticket, a previous run, or an author's fixture proofs.
export function runEnvironmentChoice(command) {
  const options = [
    { env: 'docker', label: 'Run locally', description: 'Use Docker and Harbor on this machine.' },
    { env: 'instabox', label: 'Run in the cloud', description: 'Send the sealed task and build inputs to the Genesis runner on a disposable InstaBox VM. Sign in with `edd cloud login` first.' },
  ].map((item) => command ? { ...item, command: [...command, '--env', item.env],
    ...(item.env === 'instabox' && command.includes('--affected') ? { unavailable: '--affected requires local Docker. A full hosted run requires a change of scope.' } : {}) } : item);
  return { decision: 'run_environment', by: 'user', question: 'Where would you like to run this eval?', options };
}

export function presentRunSuggestion(status, backend = status.layers?.machine?.backend) {
  const next = status.suggestion;
  const words = next?.command;
  if (words?.[0] !== 'run' || words[1] !== 'start' || words.includes('--unavailable')) return status;
  if (backend) return words.includes('--env') || words.includes('--authorize-upload') ? status
    : { ...status, suggestion: { ...next, command: [...words, '--env', backend] } };
  // An unfinished run, missing approval or a blocked dependency takes priority.
  if (status.continuation?.state !== 'continue') return status;
  const choice = runEnvironmentChoice(words);
  return { ...status, suggestion: choice, continuation: { state: 'decision', reason: choice.decision, message: choice.question } };
}
