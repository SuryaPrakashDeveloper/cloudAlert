export function safeNext(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return '/';
  // Reject ambiguous separators and whitespace before URL normalization.
  if (/[\\\u0000-\u0020\u007f]|%2f|%5c|%0[ad]/i.test(value)) return '/';
  const url = new URL(value, 'https://cloudalert.invalid');
  if (url.origin !== 'https://cloudalert.invalid' || url.pathname.startsWith('//')) return '/';
  return url.pathname + url.search + url.hash;
}

export function loginPath(next: unknown, error = false) {
  const path = safeNext(next);
  const params = new URLSearchParams();
  if (error) params.set('error', '1');
  if (path !== '/') params.set('next', path);
  return params.size ? '/login?' + params.toString() : '/login';
}

export const adminCookieOptions = {
  httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/', maxAge: 8 * 60 * 60
} as const;
