import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import type { SoundSettings } from '../shared/game.js';
import { VenueAudio } from './audio.js';

export function ScreenAudio({ sound, synced }: { sound?: SoundSettings; synced: boolean }) {
  const engine = useRef<VenueAudio | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [running, setRunning] = useState(false);
  const [loadingFile, setLoadingFile] = useState(false);
  const [starting, setStarting] = useState(false);
  const [filename, setFilename] = useState('');
  const [error, setError] = useState('');
  const { bgm = false, volume = 0, heartbeat = false } = sound ?? {};

  useEffect(() => {
    return () => {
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
    } catch {
      setError('音声を有効にできませんでした。ブラウザの音声設定を確認してください。');
    } finally {
      setStarting(false);
    }
  }

  async function loadTrack(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    const audio = engine.current;
    if (!file || !audio || loadingFile) return;
    setLoadingFile(true);
    setError('');
    try {
      const track = await audio.decode(file);
      if (engine.current !== audio) return;
      audio.useTrack(track);
      setFilename(file.name);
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
  return <div className="screen-audio">
    <button type="button" className="button secondary" disabled={starting} onClick={() => void toggle()}>
      {active ? '音声を止める' : '音声を有効にする'}
    </button>
    {active && <span className="muted" role="status">{status}</span>}
    {active && <details>
      <summary>BGM音源</summary>
      <label>音声ファイルを選択
        <input type="file" accept="audio/*,.mp3,.wav,.m4a,.ogg" disabled={loadingFile}
          onChange={(event) => void loadTrack(event)} />
      </label>
      <span className="muted" role="status">{loadingFile ? '音声を読み込み中…' : filename || '内蔵BGM'}</span>
      {filename && <button type="button" className="button secondary" disabled={loadingFile} onClick={() => {
        engine.current?.useTrack();
        setFilename('');
        setError('');
      }}>内蔵BGMに戻す</button>}
    </details>}
    {error && <span className="audio-error" role="alert">{error}</span>}
  </div>;
}
