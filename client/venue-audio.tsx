import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import type { BgmTrack, SoundSettings } from '../shared/game.js';
import { decodeVenueTrack, VenueAudio } from './audio.js';
import { api } from './live.js';

export function VenueAudioOutput({ sound, synced }: { sound: SoundSettings; synced: boolean }) {
  const engine = useRef<VenueAudio | null>(null);
  const loadedTrack = useRef('');
  const [enabled, setEnabled] = useState(false);
  const [running, setRunning] = useState(false);
  const [loadingFile, setLoadingFile] = useState(false);
  const [starting, setStarting] = useState(false);
  const [track, setTrack] = useState<BgmTrack | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const { bgm, volume, heartbeat } = sound;

  useEffect(() => {
    let mounted = true;
    void api<BgmTrack | null>('/api/host/bgm').then((track) => {
      if (mounted) setTrack(track);
    }).catch((cause: Error) => {
      if (mounted) setError(cause.message);
    }).finally(() => {
      if (mounted) setReady(true);
    });
    return () => {
      mounted = false;
      if (!engine.current) return;
      engine.current.context.onstatechange = null;
      void engine.current.context.close();
      engine.current = null;
    };
  }, []);

  useEffect(() => {
    engine.current?.setSound(enabled && running ? { bgm, volume, heartbeat: heartbeat && synced } : null);
  }, [bgm, enabled, heartbeat, running, synced, volume]);

  async function toggle() {
    if (enabled && running) {
      engine.current?.setSound(null);
      setEnabled(false);
      return;
    }
    if (starting) return;
    setStarting(true);
    setError('');
    try {
      const audio = engine.current ??= new VenueAudio();
      const context = audio.context;
      context.onstatechange = () => setRunning(context.state === 'running');
      await context.resume();
      setRunning(context.state === 'running');
      setEnabled(true);
      if (track && loadedTrack.current !== track.id) {
        try {
          const response = await fetch('/api/host/bgm/' + track.id, { signal: AbortSignal.timeout(45_000) });
          if (!response.ok) throw new Error('読み込みに失敗しました。');
          const buffer = await decodeVenueTrack(context, await response.blob());
          if (engine.current === audio) {
            audio.useTrack(buffer);
            loadedTrack.current = track.id;
          }
        } catch {
          setError('保存したBGMを読み込めなかったため、内蔵BGMを再生しています。');
        }
      }
    } catch {
      setError('音声を有効にできませんでした。ブラウザの音声設定を確認してください。');
    } finally {
      setStarting(false);
    }
  }

  async function loadTrack(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file || loadingFile) return;
    setLoadingFile(true);
    setError('');
    try {
      const audio = engine.current;
      const buffer = await decodeVenueTrack(audio?.context ?? new OfflineAudioContext(1, 1, 44_100), file);
      const response = await fetch('/api/host/bgm', {
        method: 'POST', body: file, signal: AbortSignal.timeout(60_000),
        headers: { 'Content-Type': 'application/octet-stream', 'X-Bgm-Name': encodeURIComponent(file.name) },
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.error ?? 'アップロードに失敗しました。');
      const saved = result as BgmTrack;
      if (audio && engine.current === audio) {
        audio.useTrack(buffer);
        loadedTrack.current = saved.id;
      }
      setTrack(saved);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setLoadingFile(false);
    }
  }

  async function useDefault() {
    setLoadingFile(true);
    setError('');
    try {
      await api('/api/host/bgm/remove', { body: {} });
      engine.current?.useTrack();
      loadedTrack.current = '';
      setTrack(null);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setLoadingFile(false);
    }
  }

  const active = enabled && running;
  let status = '音声停止中';
  if (active && volume > 0) {
    if (heartbeat && synced) status = '心音を再生中';
    else if (bgm) status = 'BGMを再生中';
  }
  return <div className="venue-audio">
    <button type="button" className="button secondary" disabled={starting || !ready || (!active && loadingFile)} onClick={() => void toggle()}>
      {active ? 'この端末の音声を止める' : 'この端末で会場音声を出す'}
    </button>
    {active && <span className="muted" role="status">{status}</span>}
    <details>
      <summary>BGM音源</summary>
      <label>音声ファイルを選択
        <input type="file" accept=".mp3,.wav,.m4a,.ogg,audio/mpeg,audio/wav,audio/mp4,audio/ogg"
          disabled={loadingFile || !ready || starting}
          onChange={(event) => void loadTrack(event)} />
      </label>
      <span className="muted" role="status">{loadingFile ? '音源を保存しています…' : track?.name || '内蔵BGM'}</span>
      {track && <button type="button" className="button secondary" disabled={loadingFile || starting} onClick={() => void useDefault()}>
        内蔵BGMに戻す</button>}
    </details>
    {error && <span className="audio-error" role="alert">{error}</span>}
  </div>;
}
