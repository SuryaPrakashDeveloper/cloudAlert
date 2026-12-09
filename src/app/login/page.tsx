import { signIn } from '../actions';
import { Brand } from '../brand';
import { safeNext } from '../../modules/auth/return-path';

export default async function Login({ searchParams }: { searchParams: Promise<{ error?: string; next?: string }> }) {
  const params = await searchParams;
  const error = params.error === '1';
  return <main className="login-shell">
    <section className="login-card">
      <Brand/>
      <h1>Admin sign in</h1>
      <p>Enter your administrator password to open the monitoring workspace.</p>
      <form action={signIn} className="login-form">
        <input type="hidden" name="next" value={safeNext(params.next)}/>
        <label htmlFor="password">Password</label>
        <input id="password" type="password" name="password" autoComplete="current-password" required maxLength={1024}/>
        {error && <p className="error" role="alert">Incorrect password. Try again.</p>}
        <button className="primary">Sign in <span aria-hidden="true">→</span></button>
      </form>
    </section>
  </main>;
}
