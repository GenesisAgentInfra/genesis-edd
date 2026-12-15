// Local Docker gets one self-contained Python script. Only distribution
// sources are included. No code supplied by a fixture is imported.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from './project.js';

// A world may schedule data between real calls, never instructions or routes.
// The service, channel, human actor and boundaries must all be known up front.
export function eventProblem(service, events, seed, journey) {
  if (events === undefined) return null;
  if (journey?.external_events?.length) return 'Choose either scheduled Slack replies or request-triggered external events for a journey.';
  if (service !== 'slack' || !Array.isArray(events) || !journey || typeof journey.instruction !== 'string') return 'Only a shared journey can schedule events.slack as a list.';
  const records = journey.instruction.split('\n').filter((line) => line.trim()).length;
  const keys = ['type', 'parentRecord', 'afterRecord', 'channel', 'user', 'text', 'ts'];
  let previous;
  for (const event of events) {
    if (event?.type !== 'thread_reply' || Object.keys(event).some((key) => !keys.includes(key))
        || !['channel', 'user', 'text', 'ts'].every((key) => typeof event[key] === 'string' && event[key].trim())) return 'A Slack thread_reply needs only type, parentRecord, afterRecord, channel, user, text and ts.';
    if (!Number.isSafeInteger(event.parentRecord) || !Number.isSafeInteger(event.afterRecord) || event.parentRecord < 1
        || event.parentRecord > event.afterRecord || event.afterRecord >= records || event.afterRecord < (previous?.afterRecord ?? 1)) return 'Use ordered Slack boundaries 1 <= parentRecord <= afterRecord < number of caller inputs.';
    if (!/^\d{10}\.\d{6}$/.test(event.ts) || event.ts <= (previous?.ts ?? '') || (Array.isArray(seed?.messages) && seed.messages.some((row) => row?.ts === event.ts))) return 'Slack event ts must be unique, increasing and formatted as seconds.microseconds.';
    if (!Array.isArray(seed?.channels) || !seed.channels.some((row) => row?.id === event.channel)
        || !Array.isArray(seed?.users) || event.user === 'U0GENBOT01' || !seed.users.some((row) => row?.id === event.user && !row.is_bot && !row.deleted)) return 'Seed the Slack channel and an active human user for each thread_reply.';
    previous = event;
  }
  return null;
}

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
