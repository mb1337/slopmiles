import crypto from 'node:crypto';

/**
 * Decrypts an RFC 8291 (aes128gcm) payload given the receiver's private key & auth secret.
 * Used in unit tests to verify Web Push encryption end-to-end.
 */
export function decryptWebPushPayload(params: {
  encrypted: Buffer | Uint8Array;
  userPrivateKey: Buffer;
  userAuthSecret: Buffer;
}): Buffer {
  const buf = Buffer.from(params.encrypted);
  if (buf.length < 86 + 17) {
    throw new Error('Encrypted payload too short');
  }
  const salt = buf.subarray(0, 16);
  const idLen = buf[20];
  if (idLen !== 65) {
    throw new Error(`Unexpected keyid length: ${idLen}`);
  }
  const asPublic = buf.subarray(21, 21 + idLen);
  const ciphertextWithTag = buf.subarray(21 + idLen);
  const authTag = ciphertextWithTag.subarray(ciphertextWithTag.length - 16);
  const ciphertext = ciphertextWithTag.subarray(0, ciphertextWithTag.length - 16);

  const uaEcdh = crypto.createECDH('prime256v1');
  uaEcdh.setPrivateKey(params.userPrivateKey);
  const uaPublic = uaEcdh.getPublicKey(null, 'uncompressed');
  const ecdhSecret = uaEcdh.computeSecret(asPublic);

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', ecdhSecret, params.userAuthSecret, keyInfo, 32));
  const cek = Buffer.from(
    crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16)
  );
  const nonce = Buffer.from(
    crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12)
  );

  const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(authTag);
  const padded = Buffer.concat([decipher.update(ciphertext), decipher.final()]);

  // Strip trailing zero padding and final 0x02 delimiter (RFC 8188 §2)
  let idx = padded.length - 1;
  while (idx >= 0 && padded[idx] === 0x00) idx -= 1;
  if (idx < 0 || padded[idx] !== 0x02) {
    throw new Error('Missing RFC 8188 final record delimiter');
  }
  return padded.subarray(0, idx);
}
