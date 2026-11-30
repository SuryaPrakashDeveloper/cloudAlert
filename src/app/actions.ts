'use server';

import { redirect } from 'next/navigation';
import { endSession, passwordMatches, startSession } from '../modules/auth/session';

export async function signIn(form: FormData) {
  const password = form.get('password');
  if (typeof password !== 'string' || password.length > 1024 || !passwordMatches(password)) {
    redirect('/login?error=1');
  }
  await startSession();
  redirect('/');
}

export async function signOut() {
  await endSession();
  redirect('/login');
}
