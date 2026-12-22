import { useState, type FormEvent } from 'react';
import { canJoinGame, choices, type Choice, type PlayerView, type PublicGame } from '../shared/game.js';
import { Header, LifelineInfo, Notice, OptionsPanel, Phase, QuestionHeading, Ranking, Reveal, number } from './components.js';
import { api, playerIdentity, readLocal, useLive, writeLocal } from './live.js';

export function Player() {
  const [{ token, persists }] = useState(playerIdentity);
  const { snapshot, connected, synced, error, refresh } = useLive('public', token);
  const [nickname, setNickname] = useState('');
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState('');
  const game = snapshot?.game;
  const player = snapshot?.player;

  async function join(event: FormEvent) {
    event.preventDefault();
    if (!game || game.stage === 'FINAL' || !canJoinGame(game.phase) || !synced || joining) return;
    setJoining(true);
    setJoinError('');
    try {
      await api('/api/player/join', { token, body: { gameId: game.id, nickname } });
    } catch (cause) {
      setJoinError((cause as Error).message);
    } finally {
      refresh();
      setJoining(false);
    }
  }

  return <>
    <Header connected={connected} synced={synced} />
    <main className="player-main">
      {error && <Notice error>{error.message}</Notice>}
      {!game ? <Notice>ゲーム情報を読み込んでいます…</Notice> : game.stage === 'FINAL' ? (
        player?.canVote && game.question && game.lifelines?.audience?.open ? (
          <section className="panel player-question" key={game.question.id}>
            <QuestionHeading game={game} />
            <AudienceVote game={game} player={player} token={token} synced={synced} refresh={refresh} />
          </section>
        ) : (
        <section className="lobby-card panel" role="status">
          <h1>ファイナルステージ</h1>
          <p className="lobby-detail">会場スクリーンをご覧ください。</p>
        </section>
        )
      ) : !player && !canJoinGame(game.phase) ? (
        <section className="panel final-player">
          <Phase game={game} />
          <h1>最終ランキング TOP 10</h1>
          <Ranking entries={(game.rankings ?? []).slice(0, 10)} />
        </section>
      ) : !player ? (
        <section className="lobby-card panel">
          <div className="lobby-halo" aria-hidden="true"><span>＄</span></div>
          <Phase game={game} />
          <h1>{game.name}</h1>
          <p className="lobby-detail">{game.phase === 'WAITING' ? 'ニックネームでクイズに参加' : '途中から参加できます。'}</p>
          <form className="join-form" onSubmit={join}>
            <label htmlFor="nickname">ニックネーム</label>
            <input id="nickname" value={nickname} onChange={(event) => setNickname(event.target.value)}
              placeholder="例　クイズ太郎" maxLength={24} required autoComplete="nickname" />
            <button className="button gold-button" disabled={!synced || joining || !nickname.trim()}>
              {joining ? '参加手続き中…' : 'ゲームに参加する'}
            </button>
          </form>
          {joinError && <Notice error>{joinError}</Notice>}
          {!persists && <Notice error>ブラウザに参加情報を保存できません。このタブを開いたまま参加してください。</Notice>}
          <span className="lobby-count"><span>{game.playerCount}</span> 人が参加</span>
        </section>
      ) : <>
        <div className="player-status panel">
          <span className="player-name">{player.nickname}</span>
          <span className="score"><span>獲得ポイント</span> <strong>{number.format(player.points)}</strong> pt</span>
        </div>
        {game.phase === 'WAITING' ? (
          <section className="lobby-card panel waiting">
            <div className="lobby-halo" aria-hidden="true"><span>＄</span></div>
            <Phase game={game} /><h1>参加が完了しました</h1>
            <p className="lobby-detail">司会者がゲームを始めるまでお待ちください。</p>
            <span className="lobby-count"><span>{game.playerCount}</span> 人が参加</span>
          </section>
        ) : game.phase === 'FINISHED' ? (
          <section className="panel final-player">
            <Phase game={game} /><h1>最終順位 <em>{player.rank}</em><small> 位</small></h1>
            <h2>最終ランキング TOP 10</h2>
            <Ranking entries={(game.rankings ?? []).slice(0, 10)} me={player.id} />
          </section>
        ) : game.question && <AnswerQuestion key={game.question.id} game={game} player={player}
          token={token} synced={synced} refresh={refresh} />}
        {game.phase !== 'FINISHED' && !!game.rankings?.length && <section className="panel">
          <h2>現在のランキング TOP 10</h2>
          <Ranking entries={game.rankings.slice(0, 10)} me={player.id} />
        </section>}
      </>}
    </main>
  </>;
}

function AnswerQuestion({ game, player, token, synced, refresh }: {
  game: PublicGame; player: PlayerView; token: string; synced: boolean; refresh: () => void;
}) {
  const question = game.question!;
  const pendingKey = 'rimoconea.pending.v1';
  const pendingPrefix = question.id + ':';
  const [selection, setSelection] = useState<Choice>();
  const [pending, setPending] = useState<Choice | undefined>(() => {
    const stored = readLocal(pendingKey);
    return choices.find((choice) => stored === pendingPrefix + choice);
  });
  const [sending, setSending] = useState(false);
  const [confirmed, setConfirmed] = useState<Choice>();
  const [error, setError] = useState('');
  const saved = player.answer?.choice ?? confirmed;
  const speedBonus = player.answer?.speedBonus ?? 0;
  const eliminated = game.lifelines?.eliminated ?? [];
  const retry = pending && !eliminated.includes(pending) ? pending : undefined;
  const candidate = retry ?? selection;
  const selected = saved ?? (candidate && !eliminated.includes(candidate) ? candidate : undefined);
  const open = game.phase === 'QUESTION_OPEN';
  const polling = game.lifelines?.audience?.open;

  async function answer() {
    if (!selected || saved || sending || !open || !synced || polling) return;
    setSending(true);
    setError('');
    writeLocal(pendingKey, pendingPrefix + selected);
    setPending(selected);
    try {
      const result = await api<{ choice: Choice }>('/api/player/answer', {
        token, body: { gameId: game.id, questionId: question.id, choice: selected },
      });
      setConfirmed(result.choice);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      refresh();
      setSending(false);
    }
  }

  return <section className="panel player-question">
    <Phase game={game} />
    <QuestionHeading game={game} />
    <LifelineInfo game={game} showResults={!game.reveal} />
    {polling ? <AudienceVote game={game} player={player} token={token} synced={synced} refresh={refresh} /> : <>
    <OptionsPanel game={game} selected={selected} answer={saved} onSelect={setSelection}
      enabled={open && synced && !saved && !retry && !sending} />
    {open && !saved && <button type="button" className={'button gold-button final-button' + (sending ? ' committing' : '')}
      disabled={!synced || !selected || sending} onClick={() => void answer()}>
      {sending ? '回答を保存しています…' : retry ? '同じ回答を再送する' : 'ファイナルアンサー'}
    </button>}
    {saved && !game.reveal && <Notice>回答 {saved} を受け付けました。</Notice>}
    {!saved && !open && !game.reveal && <Notice>{game.phase === 'QUESTION_READY' ?
      '回答受付が始まるまでお待ちください。' : '回答の受付を締め切りました。'}</Notice>}
    {error && !saved && open && <Notice error>{error}</Notice>}
    {retry && !saved && open && !sending && !error && <Notice>前回送信した回答を確認中です。必要に応じて再送してください。</Notice>}
    {game.reveal && <>
      <Reveal game={game} />
      <div className={'answer-result ' + (player.answer?.correct === true ? 'correct' : player.answer ? 'wrong' : '')}
        role="status">
        {player.answer ? <>
          <strong>{player.answer.correct ? '正解' : '不正解'}</strong> +{number.format(player.answer.points ?? 0)} pt
          {player.answer.correct && game.speedBonusEnabled && speedBonus > 0 &&
            <span className="speed-points">（速度ボーナス +{number.format(speedBonus)} pt）</span>}
        </> :
          'この問題は未回答でした。'}
      </div>
    </>}
    </>}
  </section>;
}

function AudienceVote({ game, player, token, synced, refresh }: {
  game: PublicGame; player: PlayerView; token: string; synced: boolean; refresh: () => void;
}) {
  const [selection, setSelection] = useState<Choice>();
  const [submitted, setSubmitted] = useState<Choice>();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const accepted = player.audienceVote ?? submitted;

  async function vote() {
    if (!selection || !game.question || accepted || sending || !synced) return;
    setSending(true);
    setError('');
    try {
      const result = await api<{ choice: Choice }>('/api/player/vote', {
        token, body: { gameId: game.id, questionId: game.question.id, choice: selection },
      });
      setSubmitted(result.choice);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      refresh();
      setSending(false);
    }
  }

  return <>
    <Notice>会場投票の受付中です。投票は得点に影響しません。</Notice>
    <OptionsPanel game={game} selected={accepted ?? selection} onSelect={setSelection}
      enabled={synced && !accepted && !sending} />
    {accepted ? <Notice>投票 {accepted} を受け付けました。</Notice> :
      <button type="button" className="button gold-button" disabled={!selection || !synced || sending}
        onClick={() => void vote()}>{sending ? '投票を保存しています…' : '会場投票に送信'}</button>}
    {error && !accepted && <Notice error>{error}</Notice>}
  </>;
}
