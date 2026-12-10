import crypto from 'node:crypto';

// argon2id, OWASP baseline parameters (19 MiB, 2 passes, 1 lane).
const PARAMS = { memory: 19_456, passes: 2, parallelism: 1, tagLength: 32 };

function argon2(password: string, nonce: Buffer, p: typeof PARAMS): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.argon2('argon2id', { message: password, nonce, ...p }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const hash = await argon2(password, salt, PARAMS);
  return `$argon2id$v=19$m=${PARAMS.memory},t=${PARAMS.passes},p=${PARAMS.parallelism}$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const m = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([\w-]+)\$([\w-]+)$/.exec(stored);
  if (!m) return false;
  const expected = Buffer.from(m[5]!, 'base64url');
  const actual = await argon2(password, Buffer.from(m[4]!, 'base64url'), {
    memory: Number(m[1]),
    passes: Number(m[2]),
    parallelism: Number(m[3]),
    tagLength: expected.length,
  });
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

export const PASSWORD_MIN = 10;

// Often-leaked passwords of the minimum length or longer (section 9).
const COMMON = new Set([
  '1234567890', '12345678910', '123456789012', '0123456789', '0987654321', '1111111111', '0000000000',
  'password12', 'password123', 'password1234', 'passwordpassword', 'password123!',
  'qwertyuiop', 'qwerty1234', 'qwerty12345', 'qwerty123456', 'qwertyuiop12', '1q2w3e4r5t', '1q2w3e4r5t6y',
  'iloveyou12', 'iloveyou1234', 'adminadmin', 'adminadmin12', 'letmein123', 'letmein12345',
  'welcome123', 'welcome12345', 'abcdefghij', 'abc123abc123', 'changeme12', 'changeme1234',
  'football12', 'baseball12', 'princess12', 'sunshine12', 'superman12', 'starwars12', 'trustno1234',
]);

/**
 * Returns a reason code when the password is too weak, else null. No rules on
 * character mixes; length, leaked lists and the user's own e-mail instead.
 */
export function passwordProblem(password: string, email?: string): string | null {
  if (typeof password !== 'string' || [...password].length < PASSWORD_MIN) return 'too_short';
  if (password.length > 1024) return 'too_long';
  const lower = password.toLowerCase();
  if (COMMON.has(lower)) return 'too_common';
  if (new Set(lower).size <= 3) return 'too_repetitive';
  let sequential = true;
  for (let i = 1; i < lower.length; i++) {
    if (Math.abs(lower.charCodeAt(i) - lower.charCodeAt(i - 1)) !== 1) {
      sequential = false;
      break;
    }
  }
  if (sequential) return 'too_predictable';
  if (email) {
    const local = email.toLowerCase().split('@')[0] ?? '';
    if (lower.includes(email.toLowerCase()) || (local.length >= 4 && lower.includes(local))) return 'contains_email';
  }
  return null;
}
