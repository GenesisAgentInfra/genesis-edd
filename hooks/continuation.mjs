// No dependencies or installation on the hook path until a task is bound.
import { continuationHook } from '../src/continuation-session.js';

try {
  let input = '';
  for await (const chunk of process.stdin) {
    input += chunk;
    if (Buffer.byteLength(input) > 1024 * 1024) throw new Error('Hook input exceeds 1 MiB.');
  }
  const result = await continuationHook(JSON.parse(input));
  process.stdout.write(`${JSON.stringify(result)}\n`);
} catch (error) {
  // A broken guard must not trap unrelated work or invent workflow success.
  process.stdout.write(`${JSON.stringify({ systemMessage: `Genesis EDD continuation check unavailable: ${error.message}. Inspect workflow status manually; no completion or host-disconnection claim follows from this failure.` })}\n`);
}
