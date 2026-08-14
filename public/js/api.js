// public/js/api.js
// Small fetch wrapper for the REST endpoints. Keeps the JWT in
// localStorage so a refresh doesn't log the player out mid-tournament.

const Api = (() => {
  const TOKEN_KEY = 'handcricket_token';

  function getToken() {
    return localStorage.getItem(TOKEN_KEY);
  }

  function setToken(token) {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  }

  async function request(path, { method = 'GET', body, auth = false } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (auth) {
      const token = getToken();
      if (token) headers.Authorization = `Bearer ${token}`;
    }
    const res = await fetch(`/api${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    let data = {};
    try {
      data = await res.json();
    } catch (e) {
      /* no body */
    }
    if (!res.ok) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }

  return {
    getToken,
    setToken,
    register: (username, password) => request('/register', { method: 'POST', body: { username, password } }),
    login: (username, password) => request('/login', { method: 'POST', body: { username, password } }),
    me: () => request('/me', { auth: true }),
    leaderboard: (limit = 50) => request(`/leaderboard?limit=${limit}`),
    history: () => request('/history', { auth: true }),
  };
})();
