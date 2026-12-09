import { createHash, timingSafeEqual } from 'node:crypto';

export function passwordMatches(input: string): boolean {
  const expected = process.env.ADMIN_PASSWORD;
  const dashboard = URL.parse(process.env.APP_BASE_URL ?? '');
  const localDemo = process.env.CLOUDALERT_LOCAL_DEMO === 'true' && dashboard !== null
    && ['http:', 'https:'].includes(dashboard.protocol)
    && ['127.0.0.1', 'localhost', '[::1]'].includes(dashboard.hostname);
  const minimum = localDemo ? 9 : 16;
  if (!expected || expected.length < minimum) {
    throw new Error('Configure ADMIN_PASSWORD with at least ' + minimum + ' characters.');
  }
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(input), digest(expected));
}
