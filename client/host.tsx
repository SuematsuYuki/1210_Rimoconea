import { useState, type FormEvent } from 'react';
import { canPlayHeartbeat, lifelineNames, type Action, type LifelineKind, type PublicGame, type SoundSettings } from '../shared/game.js';
import { Distribution, Header, JoinCode, Notice, OptionsPanel, Phase, QuestionHeading, Ranking, Reveal } from './components.js';
import { api, useLive } from './live.js';
import { VenueAudioOutput } from './venue-audio.js';

function nextAction(game: PublicGame): { action: Action; label: string } {
  switch (game.phase) {
    case 'WAITING': return { action: 'start', label: 'ゲームを開始して第1問を出題' };
    case 'QUESTION_READY': return { action: 'open', label: '回答受付を開始' };
    case 'QUESTION_OPEN': return { action: 'close', label: '回答受付を締め切る' };
    case 'QUESTION_CLOSED': return { action: 'reveal', label: '正解を発表' };
    case 'ANSWER_REVEALED': return game.questionNumber === game.questionCount
      ? { action: 'finish', label: 'ゲームを終了して最終順位を表示' }
      : { action: 'next', label: '次の問題を出題' };
    case 'FINISHED': return { action: 'new', label: '新しいゲームを作成' };
  }
}

function HostAudio({ game, synced, disabled, save }: {
  game: PublicGame;
  synced: boolean;
  disabled: boolean;
  save: (settings: Partial<SoundSettings>) => Promise<boolean | undefined>;
}) {
  const [draft, setDraft] = useState<number | null>(null);
  const { bgm, heartbeat, volume } = game.sound;
  return <section className="host-audio">
    <h2>会場の音響</h2>
    <VenueAudioOutput sound={game.sound} synced={synced} />
    <div className="host-audio-buttons">
      <button type="button" className={bgm ? 'button secondary sound-active' : 'button secondary'}
        disabled={disabled} onClick={() => void save({ bgm: !bgm })}>
        {bgm ? 'BGMを止める' : 'BGMを流す'}
      </button>
      <button type="button" className={heartbeat ? 'button secondary sound-active' : 'button secondary'}
        disabled={disabled || (!heartbeat && !canPlayHeartbeat(game.phase))}
        onClick={() => void save({ heartbeat: !heartbeat })}>
        {heartbeat ? '心音を止める' : '心音を鳴らす'}
      </button>
    </div>
    <form className="sound-volume" onSubmit={async (event) => {
      event.preventDefault();
      if (draft !== null && await save({ volume: draft })) setDraft(null);
    }}>
      <label>音量 <output>{draft ?? volume}%</output>
        <input type="range" min="0" max="100" step="1" value={draft ?? volume}
          disabled={disabled} onChange={(event) => setDraft(event.target.valueAsNumber)} />
      </label>
      <button type="submit" className="button secondary" disabled={disabled || draft === null || draft === volume}>音量を反映</button>
    </form>
  </section>;
}

function HostLifelines({ game, disabled, use }: {
  game: PublicGame;
  disabled: boolean;
  use: (kind: LifelineKind | 'closeAudience', hint?: string) => Promise<boolean | undefined>;
}) {
  const [hint, setHint] = useState('');
  const { used, audience } = game.lifelines;
  const phaseAllows = game.phase === 'QUESTION_READY' || game.phase === 'QUESTION_OPEN';
  const available = !disabled && phaseAllows && !audience?.open && game.answeredCount === 0;
  const hintUsed = used.includes('hint');
  return <section className="host-lifelines">
    <h2>ライフライン</h2>
    <div className="host-audio-buttons">
      <button type="button" className="button secondary" disabled={!available || used.includes('narrow')}
        onClick={() => void use('narrow')}>{lifelineNames.narrow}{used.includes('narrow') && '・使用済み'}</button>
      {audience?.open ?
        <button type="button" className="button gold-button" disabled={disabled}
          onClick={() => void use('closeAudience')}>投票を締め切る（{audience.count}票）</button> :
        <button type="button" className="button secondary" disabled={!available || used.includes('audience')}
          onClick={() => void use('audience')}>{lifelineNames.audience}{used.includes('audience') && '・使用済み'}</button>}
    </div>
    <form className="host-hint" onSubmit={async (event) => {
      event.preventDefault();
      if (hint.trim() && await use('hint', hint)) setHint('');
    }}>
      <label>ヒントの文章
        <input type="text" maxLength={140} value={hint} disabled={!available || hintUsed}
          onChange={(event) => setHint(event.target.value)} />
      </label>
      <button type="submit" className="button secondary"
        disabled={!available || hintUsed || !hint.trim()}>{lifelineNames.hint}{hintUsed && '・使用済み'}</button>
    </form>
  </section>;
}

export function Host() {
  const { snapshot, connected, synced, error, refresh } = useLive('host');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState('');
  const game = snapshot?.game;
  const host = snapshot?.host;

  async function run(path: string, body: object) {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      await api(path, { body });
      return true;
    } catch (cause) {
      setMessage((cause as Error).message);
      return false;
    } finally {
      refresh();
      setBusy(false);
    }
  }

  async function login(event: FormEvent) {
    event.preventDefault();
    if (await run('/api/host/login', { password })) setPassword('');
  }

  if (!game || !host) return <>
    <Header role="司会者" connected={connected} synced={connected && (!error || error.status === 401)} />
    <main className="player-main">
      <section className="panel lobby-card host-login">
        <h1>司会者ログイン</h1>
        <form className="join-form" onSubmit={(event) => void login(event)}>
          <label htmlFor="password">管理者パスワード</label>
          <input id="password" type="password" autoComplete="current-password" required
            value={password} onChange={(event) => setPassword(event.target.value)} />
          <button className="button gold-button" disabled={busy || !password}>ログイン</button>
        </form>
        {message && <Notice error>{message}</Notice>}
        {error && error.status !== 401 && <Notice error>{error.message}</Notice>}
      </section>
    </main>
  </>;

  const action = nextAction(game);
  const revisionKey = game.id + ':' + game.revision;
  async function advance() {
    if (!game || sent === revisionKey) return;
    setSent(revisionKey);
    if (!await run('/api/host/action', {
      gameId: game.id, revision: game.revision, action: action.action,
      ...(action.action === 'new' && name.trim() ? { name } : {}),
    })) setSent('');
    else if (action.action === 'new') setName('');
  }

  return <>
    <Header role="司会者" connected={connected} synced={synced} />
    <main className="host-main">
      <div className="host-heading">
        <div><Phase game={game} /><h1>{game.name}</h1></div>
        <div className="header-actions">
          <a className="button secondary" href="/screen" target="_blank" rel="noreferrer">会場スクリーンを開く ↗</a>
          <button className="button secondary" disabled={busy} onClick={() => void run('/api/host/logout', {})}>ログアウト</button>
        </div>
      </div>
      {error && <Notice error>{error.message}</Notice>}
      {message && <Notice error>{message}</Notice>}
      <div className="host-grid">
        <div className="host-column">
          <section className="panel host-controls">
            <div className="section-heading"><h2>ゲーム進行</h2><span className="muted">{game.questionNumber} / {game.questionCount} 問</span></div>
            <div className="host-numbers">
              <div><span>参加者</span><strong>{game.playerCount}<small> 人</small></strong></div>
              <div><span>回答済み</span><strong>{game.answeredCount}<small> / {game.playerCount} 人</small></strong></div>
            </div>
            {action.action === 'new' && <label className="new-game-label">新しいゲーム名（任意）
              <input value={name} maxLength={80} onChange={(event) => setName(event.target.value)} />
            </label>}
            <button className="button gold-button" disabled={busy || !synced || sent === revisionKey || game.lifelines?.audience?.open}
              onClick={() => void advance()}>{action.label}</button>
            {game.lifelines && <HostLifelines key={game.question?.id ?? game.id} game={game} disabled={busy || !synced}
              use={(kind, hint) => run('/api/host/lifeline', { gameId: game.id, revision: game.revision, kind, hint })} />}
            {game.sound && <HostAudio game={game} synced={synced} disabled={busy || !synced}
              save={(settings) => run('/api/host/sound', { gameId: game.id, revision: game.revision, ...settings })} />}
          </section>
          {game.question && <section className="panel host-question">
            <QuestionHeading game={game} /><OptionsPanel game={game} /><Reveal game={game} />
            <h2>回答分布</h2><Distribution data={host.distribution} />
          </section>}
          <section className="panel">
            <h2>回答履歴</h2>
            <ul className="game-history">
              {host.history.map((event) => <li key={event.id}><div><strong>{event.name}</strong>
                <span>{new Date(event.createdAt).toLocaleString('ja-JP')} · {event.finishedAt ? '終了' : '進行中'}</span>
              </div><a className="button secondary" href={'/api/host/games/' + event.id + '/answers.csv'}>CSV</a></li>)}
            </ul>
          </section>
        </div>
        <aside className="host-column">
          <section className="panel host-qr"><h2>参加用QRコード</h2><JoinCode /></section>
          <section className="panel"><h2>{game.phase === 'WAITING' ? '参加者一覧' : 'ランキング'}</h2>
            <Ranking entries={host.players} /></section>
        </aside>
      </div>
    </main>
  </>;
}
