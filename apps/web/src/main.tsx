import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Login } from './login';
import { Ops } from './ops';
import './styles.css';

// Forgotten when the tab is closed.
const TOKEN = 'token';

function App() {
  const [token, setToken] = useState(() => sessionStorage.getItem(TOKEN));
  const change = (token: string | null) => {
    if (token) sessionStorage.setItem(TOKEN, token);
    else sessionStorage.removeItem(TOKEN);
    setToken(token);
  };
  return token ? (
    <Ops token={token} onLogout={() => change(null)} />
  ) : (
    <Login onLogin={(token) => change(token)} />
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
