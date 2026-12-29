// Signed documents: DSSE envelopes (https://github.com/secure-systems-lab/dsse)
// with Ed25519 signatures from Node's own crypto module.

import { createPublicKey, sign, verify, type KeyObject } from 'node:crypto';
import { ScanError } from '../scanner/errors.ts';
import { sha256Hex } from '../scanner/hash.ts';

export interface Envelope {
  payloadType: string;
  payload: string;
  signatures: Array<{ keyid?: string; sig: string }>;
}

export interface TrustedKeys {
  /** Raw Ed25519 public keys in hex. */
  keys: string[];
  threshold: number;
}

/** DER header that turns a raw Ed25519 public key into SubjectPublicKeyInfo (RFC 8410). */
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const MAX_SIGNATURES = 32;

export const keyId = (publicKeyHex: string): string => sha256Hex(Buffer.from(publicKeyHex, 'hex'));

export function publicKeyHex(key: KeyObject): string {
  return key.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
}

/** What is signed: the type and the payload, each with its length, so neither can be passed off as the other. */
function preAuthEncoding(type: string, body: Uint8Array): Buffer {
  return Buffer.concat([Buffer.from(`DSSEv1 ${Buffer.byteLength(type)} ${type} ${body.byteLength} `), body]);
}

export function parseEnvelope(text: string): Envelope {
  let value: Envelope;
  try {
    value = JSON.parse(text) as Envelope;
  } catch {
    throw new ScanError('invalid-input', 'The signed file is not valid JSON.');
  }
  const ok = typeof value?.payloadType === 'string' && typeof value.payload === 'string'
    && Array.isArray(value.signatures) && value.signatures.length <= MAX_SIGNATURES
    && Array.from(value.signatures).every((item) => typeof item?.sig === 'string');
  if (!ok) throw new ScanError('invalid-input', 'The file is not a DSSE envelope.');
  return value;
}

/**
 * The payload bytes, once enough different trusted keys have signed them. The
 * key id in the envelope is only a hint by the signer, so it is not used.
 */
export function verifyEnvelope(envelope: Envelope, trusted: TrustedKeys): Uint8Array {
  const body = Buffer.from(envelope.payload, 'base64');
  const message = preAuthEncoding(envelope.payloadType, body);
  const signatures = envelope.signatures.map((item) => Buffer.from(item.sig, 'base64'));
  const accepted = [...new Set(trusted.keys)].filter((raw) => {
    const key = createPublicKey({ key: Buffer.concat([SPKI_PREFIX, Buffer.from(raw, 'hex')]), format: 'der', type: 'spki' });
    return signatures.some((signature) => signature.byteLength === 64 && verify(null, message, key, signature));
  });
  if (trusted.threshold < 1 || accepted.length < trusted.threshold) {
    throw new ScanError('integrity', `Only ${accepted.length} of the ${trusted.threshold} required trusted signatures are valid.`);
  }
  return body;
}

/** Signs a payload. Nothing in `dbg-skills` keeps or creates a private key. */
export function signEnvelope(payloadType: string, payload: string, keys: Array<{ privateKey: KeyObject; publicKey: KeyObject }>): Envelope {
  const body = Buffer.from(payload);
  const message = preAuthEncoding(payloadType, body);
  return {
    payloadType,
    payload: body.toString('base64'),
    signatures: keys.map((key) => ({ keyid: keyId(publicKeyHex(key.publicKey)), sig: sign(null, message, key.privateKey).toString('base64') })),
  };
}
