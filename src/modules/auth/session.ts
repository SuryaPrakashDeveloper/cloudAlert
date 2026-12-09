import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { adminCookieOptions, loginPath } from './return-path';

const cookieName = 'cloudalert_admin';
const lifetime = adminCookieOptions.maxAge;

function signingKey() {
  const key = process.env.SESSION_SECRET;
  if (!key || key.length < 32) throw new Error('Configure a random SESSION_SECRET of at least 32 characters.');
  return key;
}

function signature(value: string) {
  return createHmac('sha256', signingKey()).update(value).digest('base64url');
}

export async function startSession() {
  const payload = (Math.floor(Date.now() / 1000) + lifetime) + '.' + randomBytes(16).toString('hex');
  (await cookies()).set(cookieName, payload + '.' + signature(payload), adminCookieOptions);
}

export async function requireAdmin(next = '/') {
  const value = (await cookies()).get(cookieName)?.value || '';
  const parts = /^(\d{10,12})\.([a-f0-9]{32})\.([\w-]{43})$/.exec(value);
  if (!parts || Number(parts[1]) <= Math.floor(Date.now() / 1000)) redirect(loginPath(next));
  const expected = signature(parts[1] + '.' + parts[2]);
  if (!timingSafeEqual(Buffer.from(parts[3]), Buffer.from(expected))) redirect(loginPath(next));
}

export async function endSession() {
  (await cookies()).delete(cookieName);
}
