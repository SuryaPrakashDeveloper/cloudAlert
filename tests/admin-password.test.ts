import assert from 'node:assert/strict';
import test from 'node:test';
import { passwordMatches } from '../src/modules/auth/admin-password.ts';

test('the shorter password requires explicit demo mode and a loopback dashboard', t => {
  const original = process.env;
  process.env = { ...original };
  t.after(() => { process.env = original; });
  const password = 'demo-only';
  process.env.ADMIN_PASSWORD = password;
  process.env.APP_BASE_URL = 'http://127.0.0.1:3000';
  delete process.env.CLOUDALERT_LOCAL_DEMO;
  assert.throws(() => passwordMatches(password), /16 characters/);
  process.env.CLOUDALERT_LOCAL_DEMO = 'true';
  process.env.ADMIN_PASSWORD = 'short';
  assert.throws(() => passwordMatches('short'), /9 characters/);
  process.env.ADMIN_PASSWORD = password;
  assert.equal(passwordMatches(password), true);
  assert.equal(passwordMatches('wrong-pass'), false);
  process.env.APP_BASE_URL = 'https://cloudalert.example.org';
  assert.throws(() => passwordMatches(password), /16 characters/);
  process.env.ADMIN_PASSWORD = 'company-password-example';
  assert.equal(passwordMatches(process.env.ADMIN_PASSWORD), true);
});
