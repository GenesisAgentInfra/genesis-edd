// Invoked only by the trusted hosted client. Only ciphertext leaves this process.
import { constants, createPublicKey, publicEncrypt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { MODEL_PROVIDER_ENV, MODEL_SOURCES, readModelKey } from './model-access.js';

function wrap({ repo, provider, source, job, digest, public_key: encoded }, prompt) {
  if (typeof provider !== 'string' || !Object.hasOwn(MODEL_PROVIDER_ENV, provider) || !MODEL_SOURCES.includes(source)
      || !/^[0-9a-f]{32}$/.test(job) || !/^[0-9a-f]{64}$/.test(digest)) throw new Error();
  const der = Buffer.from(encoded, 'base64');
  const key = createPublicKey({ key: der, type: 'spki', format: 'der' });
  if (key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails.modulusLength !== 3072
      || key.asymmetricKeyDetails.publicExponent !== 65537n
      || key.export({ type: 'spki', format: 'der' }).toString('base64') !== encoded) throw new Error();
  if (Boolean(prompt) !== (source === 'prompt')) throw new Error();
  const secret = prompt ?? (source === 'environment' ? Buffer.from(process.env[MODEL_PROVIDER_ENV[provider]] ?? '')
    : readModelKey(repo, provider, source === 'shared-keychain'));
  try {
    if (!secret.length || secret.length > 318 || secret.some(byte => byte < 33 || byte > 126)) throw new Error();
    return publicEncrypt({ key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256',
      oaepLabel: Buffer.from(`genesis-model-v1:${job}:${digest}:${provider}`) }, secret);
  } finally { secret.fill(0); }
}

try {
  const bytes = readFileSync(0);
  const boundary = bytes.indexOf(0);
  const result = boundary < 0 ? wrap(JSON.parse(bytes))
    : wrap(JSON.parse(bytes.subarray(0, boundary)), bytes.subarray(boundary + 1));
  process.stdout.write(result.toString('base64'));
} catch { process.exitCode = 1; }
