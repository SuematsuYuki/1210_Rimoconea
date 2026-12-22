import { useEffect, useState } from 'react';
import type { LifelineKind, RankingEntry } from '../shared/game.js';
import { Distribution, FinalistBanner, JoinCode, LifelineInfo, Notice, OptionsPanel, Phase, QuestionHeading, Ranking, Reveal, number } from './components.js';
import { useLive } from './live.js';

const finaleBanner = new URL('./finale-banner.png', import.meta.url).href;

function FinalLifelines({ used }: { used: LifelineKind[] }) {
  return <ul className="final-lifeline-list" aria-label="ライフライン">
    {(['narrow', 'audience'] as const).map((kind) => {
      const name = kind === 'narrow' ? '50:50' : 'オーディエンス';
      const consumed = used.includes(kind);
      return <li className="final-lifeline" key={kind} aria-label={`${name}・${consumed ? '使用済み' : '未使用'}`}>
        <span className="final-lifeline-icon" aria-hidden="true">
          {kind === 'narrow' ? name : <span className="audience-icon"><i /><i /><i /></span>}
          {consumed && <span className="final-lifeline-used">×</span>}
        </span>
        <span aria-hidden="true">{name}</span>
      </li>;
    })}
  </ul>;
}

function FinalRankings({ entries }: { entries: RankingEntry[] }) {
  const [page, setPage] = useState(0);
  const pageSize = 8;
  const pages = Math.max(1, Math.ceil(entries.length / pageSize));
  useEffect(() => {
    if (pages === 1) return;
    const timer = setInterval(() => setPage((value) => (value + 1) % pages), 12_000);
    return () => clearInterval(timer);
  }, [pages]);
  return <section className="panel screen-finish">
    <h1>最終ランキング</h1>
    <Ranking entries={entries.slice(page * pageSize, (page + 1) * pageSize)} />
    {pages > 1 && <p className="ranking-page">{page + 1} / {pages}</p>}
  </section>;
}

export function Screen() {
  const { snapshot, error } = useLive('public');
  const game = snapshot?.game;
  const isFinal = game?.stage === 'FINAL';
  const finalPoints = isFinal && game.finalist ? game.rankings?.[0]?.points : undefined;
  useEffect(() => {
    if (!isFinal) return;
    const banner = new Image();
    banner.src = finaleBanner;
  }, [isFinal]);

  if (isFinal && game.phase === 'FINISHED') {
    const title = game.finalist?.nickname ?? 'ファイナル終了';
    const length = Array.from(title).length;
    const nameSize = length <= 8 ? 'short' : length <= 14 ? 'medium' : 'long';
    return <main className="screen-main screen-finale" key={game.id}>
      <div className="finale-aura" aria-hidden="true" />
      <section className="finale-nameplate" aria-labelledby="finale-name">
        <div className="finale-banner">
          <img className="finale-banner-art" src={finaleBanner} width="2172" height="724" alt="RIMOCONEA" />
          <h1 id="finale-name" className={`finale-nickname finale-nickname-${nameSize}`}>{title}</h1>
        </div>
        {finalPoints !== undefined && <p className="finale-score">ファイナル得点 <strong>{number.format(finalPoints)} <span>pt</span></strong></p>}
      </section>
    </main>;
  }

  return <main className="screen-main">
    <header className="screen-header">
      <span className="screen-brand">{game && game.phase !== 'WAITING' ? game.name : ''}</span>
      {game && <Phase game={game} />}
    </header>
    {!game ? <Notice>{error ? '通信の回復を待っています…' : 'ゲーム情報を読み込んでいます…'}</Notice> : <>
    <FinalistBanner game={game} />
    {isFinal && <FinalLifelines used={game.lifelines?.used ?? []} />}
    {game.phase === 'WAITING' ? game.stage === 'FINAL' ? (
      <section className="panel screen-finish"><h1>{game.finalist ? 'まもなくファイナル開始' : '登壇者の選出をお待ちください'}</h1></section>
    ) : (
      <section className="screen-lobby">
        <div className="screen-lobby-name">
          <div className="lobby-halo" aria-hidden="true"><span>＄</span></div>
          <h1>{game.name}</h1>
          <p className="lobby-count"><span>{game.playerCount}</span> 人が参加</p>
        </div>
        <div className="panel screen-qr"><h2>スマートフォンで参加</h2><JoinCode interactive={false} /></div>
      </section>
    ) : game.phase === 'FINISHED' ? (
      <FinalRankings key={game.id} entries={game.rankings ?? []} />
    ) : (
      <section className={isFinal ? 'screen-stage screen-stage-final' : 'screen-stage' + (game.distribution ? ' with-distribution' : '')}>
        <div className="panel screen-question">
          <QuestionHeading game={game} /><OptionsPanel game={game} /><Reveal game={game} />
          {isFinal && <LifelineInfo game={game} showOpen />}
          {finalPoints !== undefined && <p className="screen-count">ファイナル得点 <strong>{number.format(finalPoints)}</strong> pt</p>}
        </div>
        {!isFinal && <aside className="panel screen-info">
          <h2>回答済み</h2><div className="screen-count"><strong>{game.answeredCount}</strong><span> / {game.playerCount} 人</span></div>
          <LifelineInfo game={game} showOpen showResults={!game.distribution} />
          {game.distribution && <Distribution data={game.distribution} />}
          {game.reveal && game.rankings && game.rankings.length > 0 && <div className="screen-leaders">
            <h2>獲得ポイント</h2><Ranking entries={game.rankings.slice(0, 3)} />
          </div>}
        </aside>}
      </section>
    )}</>}
  </main>;
}
