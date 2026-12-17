export type AppEnvironment = 'official' | 'demo';

let officialToken: string | null = null;
let demoToken: string | null = null;
let activeEnvironment: AppEnvironment = 'official';

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');

export function setActiveEnvironment(env: AppEnvironment): void {
  activeEnvironment = env;
}

export function getActiveEnvironment(): AppEnvironment {
  return activeEnvironment;
}

export function setAuthToken(token: string | null, env: AppEnvironment = 'official'): void {
  if (env === 'demo') {
    demoToken = token;
  } else {
    officialToken = token;
  }
}

export function getAuthToken(env: AppEnvironment = activeEnvironment): string | null {
  return env === 'demo' ? demoToken : officialToken;
}

export interface ApiRequestOptions extends RequestInit {
  env?: AppEnvironment;
}

export async function apiRequest<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const targetEnv = options.env || activeEnvironment;
  const token = targetEnv === 'demo' ? demoToken : officialToken;

  const headers: Record<string, string> = {
    'X-Requested-With': 'HSC-DigitalTwin',
    'X-HSC-Env': targetEnv,
    ...((options.headers as Record<string, string>) || {}),
  };

  if (options.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const targetUrl = path.startsWith('http') ? path : `${API_BASE_URL}${path}`;

  const { env: _ignoredEnv, ...fetchOptions } = options;
  const res = await fetch(targetUrl, {
    ...fetchOptions,
    headers,
    credentials: 'include',
  });

  const text = await res.text();
  let data: unknown = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { error: text || 'Unexpected server response' };
  }

  if (!res.ok) {
    const errObj = data as { error?: string };
    throw new Error(errObj?.error || `Request failed (${res.status})`);
  }

  return data as T;
}
