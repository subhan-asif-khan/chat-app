import { fetchAuthSession } from 'aws-amplify/auth';
import outputs from '../amplify_outputs.json';

const custom = (outputs as { custom?: { restApiUrl?: string } }).custom;
const baseUrl = (custom?.restApiUrl ?? '').replace(/\/$/, '');

async function idToken(): Promise<string> {
  const session = await fetchAuthSession();
  const token = session.tokens?.idToken?.toString();
  if (!token) throw new Error('Not signed in');
  return token;
}

async function call<T>(method: 'POST' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: await idToken() },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message ?? `Request failed (${res.status})`);
  return data as T;
}

export type RoomSummary = { slug: string; name: string; description?: string | null };

export const createRoom = (name: string, description: string) =>
  call<RoomSummary>('POST', '/rooms', { name, description });

export const deleteRoom = (slug: string) => call<{ deleted: string }>('DELETE', `/rooms/${encodeURIComponent(slug)}`);

export type Me = { sub: string; email: string; groups: string[] };

export async function currentUser(): Promise<Me> {
  const session = await fetchAuthSession();
  const payload = session.tokens?.idToken?.payload ?? {};
  const groups = payload['cognito:groups'];
  return {
    sub: typeof payload.sub === 'string' ? payload.sub : '',
    email: typeof payload.email === 'string' ? payload.email : '',
    groups: Array.isArray(groups) ? (groups as string[]) : [],
  };
}
