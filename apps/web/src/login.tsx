import { type FormEvent, useState } from 'react';
import { call } from './api';

interface LoginResponse {
  token: string;
  user: { role: string };
}

const FIELD = 'mt-1 w-full rounded-md border border-stone-300 bg-white px-3 py-2';

export function Login({ onLogin }: { onLogin: (token: string) => void }) {
  const [problem, setProblem] = useState('');
  const [isWaiting, setIsWaiting] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    setIsWaiting(true);
    try {
      const { token, user } = await call<LoginResponse>('/api/auth/login', undefined, fields);
      if (user.role === 'admin') onLogin(token);
      else setProblem('This page is only for admins.');
    } catch (error) {
      setProblem((error as Error).message);
    } finally {
      setIsWaiting(false);
    }
  };

  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center px-4">
      <h1 className="text-2xl font-semibold text-red-700">Tomato Live</h1>
      <p className="mt-1 text-stone-600">Dispatch and live tracking. Log in as an admin.</p>
      <form onSubmit={(event) => void submit(event)} className="mt-6 space-y-4">
        <label className="block text-sm font-medium">
          Email
          <input name="email" type="email" autoComplete="username" required className={FIELD} />
        </label>
        <label className="block text-sm font-medium">
          Password
          <input
            name="password"
            type="password"
            autoComplete="current-password"
            required
            className={FIELD}
          />
        </label>
        {problem && (
          <p role="alert" className="text-sm text-red-700">
            {problem}
          </p>
        )}
        <button
          disabled={isWaiting}
          className="w-full rounded-md bg-red-700 px-3 py-2 font-medium text-white hover:bg-red-800 disabled:opacity-60"
        >
          Log in
        </button>
      </form>
      <a href="/docs" className="mt-6 text-sm text-stone-600 underline">
        API documentation
      </a>
    </main>
  );
}
