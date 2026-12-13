import { useState, type FormEvent } from 'react';
import { canPlayHeartbeat, choices, lifelineNames, type Action, type Choice, type LifelineKind, type PublicGame, type QuestionEditorData,
  type RankingEntry, type SoundSettings } from '../shared/game.js';
import { Distribution, FinalistBanner, Header, JoinCode, Notice, OptionsPanel, Phase, QuestionHeading, Ranking, Reveal, number } from './components.js';
import { api, useLive } from './live.js';
import { VenueAudioOutput } from './venue-audio.js';
import { QuestionEditor } from './question-editor.js';

function nextAction(game: PublicGame): { action: Action; label: string } {
  switch (game.phase) {
    case 'WAITING': return { action: 'start', label: 'ゲームを開始して第1問を出題' };
    case 'QUESTION_READY': return { action: 'open', label: '現在の問題を出題' };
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
        game.stage === 'INDIVIDUAL' && <button type="button" className="button secondary" disabled={!available || used.includes('audience')}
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

function StageControls({ game, players, disabled, switchStage }: {
  game: PublicGame;
  players: RankingEntry[];
  disabled: boolean;
  switchStage: (action: 'reset' | 'final' | 'individual', finalistId?: string) => void;
}) {
  const [finalistId, setFinalistId] = useState('');
  const topThree = players.slice(0, 3);
  const [preview, setPreview] = useState<QuestionEditorData | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [previewError, setPreviewError] = useState('');
  async function openPreview() {
    setLoadingPreview(true);
    setPreviewError('');
    try {
      const result = await api<QuestionEditorData>('/api/host/questions?target=final');
      if (result.gameId === game.id) setPreview(result);
    } catch (cause) {
      setPreviewError((cause as Error).message);
    } finally {
      setLoadingPreview(false);
    }
  }
  return <section className="panel host-controls">
    <h2>ステージ切り替え</h2>
    <p className="muted">現在のステージ <strong>{game.stage === 'FINAL' ? 'ファイナル' : '個人戦'}</strong></p>
    {game.finalist && <p>登壇者 <strong>{game.finalist.nickname}</strong></p>}
    {game.stage === 'FINAL' ? <div className="host-audio-buttons"><button type="button" className="button secondary"
      disabled={disabled} onClick={() => switchStage('individual')}>個人戦に戻る</button></div> :
      <form className="host-hint" onSubmit={(event) => {
        event.preventDefault();
        if (finalistId) switchStage('final', finalistId);
      }}>
        <label>登壇者を選ぶ
          <select value={finalistId} onChange={(event) => setFinalistId(event.target.value)}
            disabled={disabled || !topThree.length} required>
            <option value="">個人戦の上位3人</option>
            {topThree.map((player) => <option key={player.id} value={player.id}>
              {player.rank}位 {player.nickname}（{number.format(player.points)} pt）
            </option>)}
          </select>
        </label>
        <button type="submit" className="button gold-button" disabled={disabled || !finalistId}>ファイナルへ進む・再開</button>
      </form>}
    <div className="host-audio-buttons">
      {game.stage === 'INDIVIDUAL' && <button type="button" className="button secondary" disabled={disabled || loadingPreview}
        onClick={() => { if (preview) setPreview(null); else void openPreview(); }}>
        {preview ? 'プレビューを閉じる' : 'ファイナル画面をプレビュー'}
      </button>}
      <button type="button" className="button secondary"
      disabled={disabled || game.phase === 'WAITING'} onClick={() => {
        if (window.confirm('現在の結果を履歴に保存し、このステージの第1問からやり直しますか？')) switchStage('reset');
      }}>第1問からやり直す</button></div>
    {previewError && <Notice error>{previewError}</Notice>}
    {preview && <FinalPreview game={game} questions={preview.questions}
      nickname={players.find((player) => player.id === finalistId)?.nickname ?? '登壇者'} />}
  </section>;
}

function FinalPreview({ game, questions, nickname }: {
  game: PublicGame; questions: QuestionEditorData['questions']; nickname: string;
}) {
  const sample: PublicGame = { ...game, stage: 'FINAL', speedBonusEnabled: false, finalist: { nickname },
    question: questions[0], questionNumber: 1, questionCount: questions.length, reveal: null,
    lifelines: { used: [], eliminated: [], hint: null, audience: null } };
  return <section className="panel screen-question" aria-label="ファイナル画面のプレビュー">
    <FinalistBanner game={sample} /><QuestionHeading game={sample} /><OptionsPanel game={sample} />
  </section>;
}

function FinalHostAnswer({ game, disabled, save }: {
  game: PublicGame; disabled: boolean; save: (choice: Choice) => void;
}) {
  const [choice, setChoice] = useState<Choice>();
  const eliminated = game.lifelines?.eliminated ?? [];
  if (!game.question || game.stage !== 'FINAL' || game.phase !== 'QUESTION_OPEN' || game.lifelines?.audience?.open) return null;
  return <section className="host-lifelines" aria-label="登壇者の回答を入力">
    <h2>登壇者の回答を入力</h2>
    {game.answeredCount > 0 ? <Notice>回答を受け付けました。</Notice> : <>
      <div className="host-audio-buttons">
        {choices.filter((item) => !eliminated.includes(item)).map((item) => <button key={item} type="button"
          className={'button secondary' + (choice === item ? ' sound-active' : '')}
          disabled={disabled} aria-pressed={choice === item} onClick={() => setChoice(item)}>{item} {game.question!.options[item]}</button>)}
      </div>
      <button type="button" className="button gold-button"
        disabled={disabled || !choice || eliminated.includes(choice)} onClick={() => { if (choice) save(choice); }}>
        登壇者のファイナルアンサーを確定
      </button>
    </>}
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
            {action.action === 'new' && game.stage !== 'FINAL' && <label className="new-game-label">新しいゲーム名（任意）
              <input value={name} maxLength={80} onChange={(event) => setName(event.target.value)} />
            </label>}
            {!(action.action === 'new' && game.stage === 'FINAL') &&
              <button className="button gold-button" disabled={busy || !synced || sent === revisionKey || game.lifelines?.audience?.open}
                onClick={() => void advance()}>{action.label}</button>}
            <FinalHostAnswer key={'answer-' + (game.question?.id ?? game.id)} game={game} disabled={busy || !synced}
              save={(choice) => void run('/api/host/answer', { gameId: game.id, questionId: game.question?.id, choice })} />
            {game.lifelines && <HostLifelines key={'lifelines-' + (game.question?.id ?? game.id)} game={game} disabled={busy || !synced}
              use={(kind, hint) => run('/api/host/lifeline', { gameId: game.id, revision: game.revision, kind, hint })} />}
            {game.sound && <HostAudio game={game} synced={synced} disabled={busy || !synced}
              save={(settings) => run('/api/host/sound', { gameId: game.id, revision: game.revision, ...settings })} />}
          </section>
          <QuestionEditor key={game.id + ':current'} gameId={game.id} target="current" editable={game.phase === 'WAITING'} refresh={refresh} />
          {game.stage === 'INDIVIDUAL' && <QuestionEditor key={game.id + ':final'} gameId={game.id} target="final" editable refresh={refresh} />}
          {game.question && <section className="panel host-question">
            <QuestionHeading game={game} /><OptionsPanel game={game} /><Reveal game={game} />
            <h2>回答分布</h2><Distribution data={host.distribution} />
          </section>}
          <section className="panel">
            <h2>回答履歴</h2>
            <ul className="game-history">
              {host.history.map((event) => <li key={event.id}><div><strong>{event.name}</strong>
                <span>{new Date(event.createdAt).toLocaleString('ja-JP')} · {event.stage === 'FINAL' ? 'ファイナル' : '個人戦'} · {
                  event.archived ? 'やり直し前' : event.finishedAt ? '終了' : event.id === game.id ? '進行中' : '中断中'}</span>
              </div><a className="button secondary" href={'/api/host/games/' + event.id + '/answers.csv'}>CSV</a></li>)}
            </ul>
          </section>
        </div>
        <aside className="host-column">
          <StageControls key={'stage-' + game.id} game={game} players={host.players} disabled={busy || !synced}
            switchStage={(action, finalistId) => void run('/api/host/stage', { gameId: game.id, revision: game.revision, action, finalistId })} />
          <section className="panel host-standings" aria-label={game.phase === 'FINISHED' ? '最終順位' : '現在の順位'}>
            <div className="section-heading"><h2>{game.phase === 'FINISHED' ? '最終順位' : '現在の順位'}</h2>
              <span className="muted">{game.stage === 'FINAL' ? 'ファイナル得点' : '総合点'}</span></div>
            <Ranking entries={host.players} />
            {host.finalTotals && <dl className="host-score-totals">
              <div><dt>個人戦</dt><dd>{number.format(host.finalTotals.individual)} pt</dd></div>
              <div><dt>ファイナル</dt><dd>{number.format(host.finalTotals.final)} pt</dd></div>
              <div><dt>総合点</dt><dd>{number.format(host.finalTotals.combined)} pt</dd></div>
            </dl>}
          </section>
          <section className="panel host-qr"><h2>参加用QRコード</h2><JoinCode /></section>
        </aside>
      </div>
    </main>
  </>;
}
