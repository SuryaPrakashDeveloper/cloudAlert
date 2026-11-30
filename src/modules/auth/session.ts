import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

const cookieName = 'cloudalert_admin';
const lifetime = 8 * 60 * 60;

function signingKey() {
  const key = process.env.SESSION_SECRET;
  if (!key || key.length < 32) throw new Error('Configure a random SESSION_SECRET of at least 32 characters.');
  return key;
}

function signature(value: string) {
  return createHmac('sha256', signingKey()).update(value).digest('base64url');
}

export function passwordMatches(input: string) {
  const expected = process.env.ADMIN_PASSWORD;
  if (!expected || expected.length < 16) throw new Error('Configure ADMIN_PASSWORD with at least 16 characters.');
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(input), digest(expected));
}

export async function startSession() {
  const payload = (Math.floor(Date.now() / 1000) + lifetime) + '.' + randomBytes(16).toString('hex');
  (await cookies()).set(cookieName, payload + '.' + signature(payload), {
    httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict', path: '/', maxAge: lifetime
  });
}

export async function requireAdmin() {
  const value = (await cookies()).get(cookieName)?.value || '';
  const parts = /^(\d{10,12})\.([a-f0-9]{32})\.([\w-]{43})$/.exec(value);
  if (!parts || Number(parts[1]) <= Math.floor(Date.now() / 1000)) redirect('/login');
  const expected = signature(parts[1] + '.' + parts[2]);
  if (!timingSafeEqual(Buffer.from(parts[3]), Buffer.from(expected))) redirect('/login');
}

export async function endSession() {
  (await cookies()).delete(cookieName);
}
