import { randomBytes, scrypt, timingSafeEqual, createHash } from 'node:crypto';

const parameters = { N: 2 ** 16, r: 8, p: 2, maxmem: 96 * 1024 * 1024 };
const keyLength = 64;

function passwordKey(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keyLength, parameters, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await passwordKey(password, salt);
  return `${salt.toString('hex')}:${key.toString('hex')}`;
}

export async function verifyPassword(password: string, digest: string | undefined): Promise<boolean> {
  const salt = Buffer.alloc(16);
  const expected = Buffer.alloc(keyLength);
  if (digest !== undefined) {
    if (!/^[0-9a-f]{32}:[0-9a-f]{128}$/.test(digest)) throw new Error('Invalid stored password digest');
    salt.write(digest.slice(0, 32), 'hex');
    expected.write(digest.slice(33), 'hex');
  }
  // Do the same work for unknown accounts so login does not reveal whether a username exists.
  const matches = timingSafeEqual(await passwordKey(password, salt), expected);
  return digest !== undefined && matches;
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function tokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
