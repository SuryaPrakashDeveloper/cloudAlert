'use server';

import { redirect } from 'next/navigation';
import { endSession, startSession } from '../modules/auth/session';
import { passwordMatches } from '../modules/auth/admin-password';
import { loginPath, safeNext } from '../modules/auth/return-path';

export async function signIn(form: FormData) {
  const password = form.get('password');
  const next = safeNext(form.get('next'));
  if (typeof password !== 'string' || password.length > 1024 || !passwordMatches(password)) {
    redirect(loginPath(next, true));
  }
  await startSession();
  redirect(next);
}

export async function signOut() {
  await endSession();
  redirect('/login');
}
