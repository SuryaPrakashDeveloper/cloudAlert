import { signIn } from '../actions';
import { Brand } from '../brand';

export default async function Login({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const error = (await searchParams).error === '1';
  return <main className="login-shell">
    <section className="login-card">
      <Brand/>
      <h1>Admin sign in</h1>
      <p>Enter your administrator password to open the monitoring workspace.</p>
      <form action={signIn} className="login-form">
        <label htmlFor="password">Password</label>
        <input id="password" type="password" name="password" autoComplete="current-password" required maxLength={1024}/>
        {error && <p className="error" role="alert">Incorrect password. Try again.</p>}
        <button className="primary">Sign in <span aria-hidden="true">→</span></button>
      </form>
    </section>
  </main>;
}
