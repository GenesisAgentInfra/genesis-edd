// The client sends control messages only. The user signs in on the separate
// private desktop. Never forward project input, credentials or state files.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { ROOT } from './project.js';
import { screenOrigin } from './capabilities.js';

const states = { connect: ['awaiting_owner', 'desktop_open_failed'], save: ['saved'], status: ['saved', 'login_required', 'awaiting_owner'],
  abort: ['aborted'], revoke: ['revoked'] };
const validRequest = (id) => typeof id === 'string' && /^[0-9a-f]{32}$/.test(id);
const current = (expiry) => Number.isSafeInteger(expiry) && expiry > Date.now() / 1000;
const finish = 'Sign in on the private sign-in desktop with recording off. Check the site and account, close sensitive pages, and approve recording of the work screen only if you agree. Click “Finish sign-in”.';

export function browserControl(operation, { origin, consent, request } = {}) {
  if (!Object.hasOwn(states, operation)) throw new Error('Use browser status, connect, save, abort or revoke.');
  if (!screenOrigin(origin)) {
    throw new Error('Pass a canonical HTTPS site with --origin. Omit user information, paths and query strings.');
  }
  if (['connect', 'save', 'revoke'].includes(operation) ? consent !== true : consent !== undefined) {
    throw new Error('Only connect, save and revoke require explicit --consent.');
  }
  if (['save', 'abort'].includes(operation) ? !validRequest(request) : request !== undefined) {
    throw new Error('Only save and abort require the matching --request from connect.');
  }
  const r = spawnSync('python3', ['-I','-B',path.join(ROOT,'src/hosted_client.py'),'--browser',operation],
    { input: JSON.stringify({ origin, consent, request }), timeout: operation === 'connect' ? 80000 : 65000, encoding: 'utf8', maxBuffer: 8192 });
  const unavailable = { status: 'unavailable', origin, message: 'Check the configured runner, private desktop, site policy and owner ticket.' };
  if (r.status !== 0) return unavailable;
  let data;
  try { data = JSON.parse(r.stdout); } catch { return unavailable; }
  if (data?.origin !== origin || !states[operation].includes(data.status)) return unavailable;
  if (data.status === 'desktop_open_failed') {
    const message = 'Could not open the private sign-in desktop.';
    if (data.aborted === true) return { status: 'unavailable', origin, aborted: true,
      message: `${message} The request was canceled. Check your default browser and reconnect from a desktop with the owner’s consent.` };
    if (data.aborted !== false || !validRequest(data.request)) return unavailable;
    return { status: 'unavailable', origin, aborted: false, request: data.request,
      message: `${message} Cancellation is unconfirmed. Check browser status and use browser abort with this request if still pending.` };
  }
  if (data.status === 'saved') {
    if (!current(data.expires_at)) return unavailable;
    return { status: 'saved', origin, expires_at: data.expires_at, access: 'recheck_at_run' };
  }
  if (data.status === 'awaiting_owner') {
    if (!validRequest(data.request) || Object.hasOwn(data, 'claim')) return unavailable;
    const pending = { status: data.status, origin, request: data.request };
    if (operation === 'connect' && data.opened === undefined && data.expires_at === undefined) {
      return { ...pending, next: 'Sign in on the operator’s private test desktop. Only with separate consent, use browser save with this request. Use browser abort to cancel.' };
    }
    if (!current(data.expires_at) || (operation === 'connect' && data.opened !== true)) return unavailable;
    return { ...pending, expires_at: data.expires_at, ...(operation === 'connect' ? { opened: true } : {}),
      next: `${finish} Check edd browser status --origin ${origin} for saved. Use browser abort to cancel.` };
  }
  return { status: data.status, origin };
}

// Never connect, save or retry on the strength of a status response.
// The same instructions must be available after authoring and at run start.
export function ownerLoginSteps(screen, status = 'login_required') {
  if (!screenOrigin(screen)) throw new Error('Expected an approved HTTPS origin.');
  const waiting = status === 'awaiting_owner';
  return [
    waiting ? 'Continue the pending sign-in in the owner’s existing tab. Do not open a second request.'
      : `Only with the owner’s consent, run edd browser connect --origin ${screen} --consent`,
    `Keep the request ID. In the tab opened for the owner, follow these steps privately. ${finish} Keep credentials and codes out of chat.`,
    ...(waiting ? [] : [`Only for a legacy operator desktop that explicitly requests a save, get separate approval and run edd browser save --origin ${screen} --request ID --consent`]),
    `To cancel, use the matching ID with edd browser abort --origin ${screen} --request ID`,
    `Wait for edd browser status --origin ${screen} to report saved. No CLI save is needed after Finish sign-in.`,
    'Recheck the account and target page in the actual worker context. A run needs separate authorization for this origin.',
  ];
}
