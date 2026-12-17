import { useCallback, useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import type { Snapshot } from '../shared/game.js';

export class RequestError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function api<T>(path: string, options: { token?: string; body?: object } = {}): Promise<T> {
  const { body } = options;
  const upload = body instanceof Blob;
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), upload ? 30_000 : 8_000);
  try {
    const headers: Record<string, string> = {};
    if (options.token) headers.Authorization = 'Bearer ' + options.token;
    if (body) headers['Content-Type'] = upload ? 'application/octet-stream' : 'application/json';
    const response = await fetch(path, {
      method: body ? 'POST' : 'GET', headers,
      body: upload ? body : body && JSON.stringify(body), signal: controller.signal,
    });
    if (!response.ok) {
      const data = await response.json().catch(() => null);
      throw new RequestError(response.status, data?.error ?? 'サーバーとの通信に失敗しました。');
    }
    return await response.json();
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError(0, '通信を確認してから再試行してください。');
  } finally {
    window.clearTimeout(timeout);
  }
}

export function readLocal(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}

export function writeLocal(key: string, value: string) {
  try { localStorage.setItem(key, value); return true; } catch { return false; }
}

export function playerIdentity() {
  const key = 'rimoconea.player.v1';
  const saved = readLocal(key);
  if (saved && /^[a-f0-9]{64}$/.test(saved)) return { token: saved, persists: true };
  const token = Array.from(crypto.getRandomValues(new Uint8Array(32)),
    (byte) => byte.toString(16).padStart(2, '0')).join('');
  return { token, persists: writeLocal(key, token) };
}

export function useLive(mode: 'public' | 'host', token?: string) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [connected, setConnected] = useState(false);
  const [synced, setSynced] = useState(false);
  const [error, setError] = useState<RequestError | null>(null);
  const wake = useRef<() => void>(() => {});
  const refresh = useCallback(() => wake.current(), []);

  useEffect(() => {
    let alive = true;
    let reading = false;
    let queued = false;
    async function load() {
      if (reading || !alive) { queued = true; return; }
      reading = true;
      do {
        queued = false;
        try {
          const next = await api<Snapshot>(mode === 'host' ? '/api/host/state' : '/api/state', { token });
          if (alive) { setSnapshot(next); setSynced(true); setError(null); }
        } catch (cause) {
          if (alive) {
            const issue = cause as RequestError;
            if (issue.status === 401) setSnapshot(null);
            setError(issue);
            setSynced(false);
          }
        }
      } while (queued && alive);
      reading = false;
    }
    wake.current = () => { void load(); };
    const socket = io({ reconnectionDelay: 500, reconnectionDelayMax: 4_000, timeout: 5_000 });
    socket.on('connect', () => { setConnected(true); void load(); });
    socket.on('disconnect', (reason) => {
      setConnected(false);
      if (reason === 'io server disconnect') socket.connect();
      void load();
    });
    socket.on('connect_error', () => setConnected(false));
    socket.on('changed', () => { void load(); });
    const pageVisible = () => { if (!document.hidden) void load(); };
    document.addEventListener('visibilitychange', pageVisible);
    window.addEventListener('pageshow', pageVisible);
    window.addEventListener('online', pageVisible);
    const interval = window.setInterval(() => {
      if (!document.hidden) void load();
    }, 5_000);
    void load();
    return () => {
      alive = false;
      wake.current = () => {};
      clearInterval(interval);
      document.removeEventListener('visibilitychange', pageVisible);
      window.removeEventListener('pageshow', pageVisible);
      window.removeEventListener('online', pageVisible);
      socket.removeAllListeners().disconnect();
    };
  }, [mode, token]);

  return { snapshot, connected, synced, error, refresh };
}
