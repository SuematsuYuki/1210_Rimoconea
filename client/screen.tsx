import { useEffect, useState } from 'react';
import type { RankingEntry } from '../shared/game.js';
import { Connection, Distribution, JoinCode, Notice, OptionsPanel, Phase, QuestionHeading, Ranking, Reveal } from './components.js';
import { useLive } from './live.js';
import { ScreenAudio } from './screen-audio.js';

function FinalRankings({ entries }: { entries: RankingEntry[] }) {
  const [page, setPage] = useState(0);
  const pageSize = 8;
  const pages = Math.max(1, Math.ceil(entries.length / pageSize));
  useEffect(() => {
    if (pages === 1) return;
    const timer = setInterval(() => setPage((value) => (value + 1) % pages), 12_000);
    return () => clearInterval(timer);
  }, [pages, page]);
  return <section className="panel screen-finish">
    <h1>最終ランキング</h1>
    <Ranking entries={entries.slice(page * pageSize, (page + 1) * pageSize)} />
    {pages > 1 && <div className="pagination">
      <button className="button secondary" onClick={() => setPage((page + pages - 1) % pages)}>前の順位</button>
      <span>{page + 1} / {pages}</span>
      <button className="button secondary" onClick={() => setPage((page + 1) % pages)}>次の順位</button>
    </div>}
  </section>;
}

export function Screen() {
  const { snapshot, connected, synced, error } = useLive('public');
  const game = snapshot?.game;
  return <main className="screen-main">
    <header className="screen-header">
      <span className="screen-brand">{game && game.phase !== 'WAITING' ? game.name : ''}</span>
      <div className="header-right">{game && <Phase game={game} />}<Connection connected={connected} synced={synced} /></div>
    </header>
    {game && <ScreenAudio sound={game.sound} synced={synced} />}
    {error && <Notice error>{error.message}</Notice>}
    {!game ? <Notice>ゲーム情報を読み込んでいます…</Notice> : game.phase === 'WAITING' ? (
      <section className="screen-lobby">
        <div className="screen-lobby-name">
          <div className="lobby-halo" aria-hidden="true"><span>＄</span></div>
          <h1>{game.name}</h1>
          <p className="lobby-count"><span>{game.playerCount}</span> 人が参加</p>
        </div>
        <div className="panel screen-qr"><h2>スマートフォンで参加</h2><JoinCode /></div>
      </section>
    ) : game.phase === 'FINISHED' ? (
      <FinalRankings key={game.id} entries={game.rankings ?? []} />
    ) : (
      <section className={'screen-stage' + (game.distribution ? ' with-distribution' : '')}>
        <div className="panel screen-question">
          <QuestionHeading game={game} /><OptionsPanel game={game} /><Reveal game={game} />
        </div>
        <aside className="panel screen-info">
          <h2>回答済み</h2><div className="screen-count"><strong>{game.answeredCount}</strong><span> / {game.playerCount} 人</span></div>
          {game.distribution && <Distribution data={game.distribution} />}
          {game.rankings && game.rankings.length > 0 && <div className="screen-leaders">
            <h2>獲得ポイント</h2><Ranking entries={game.rankings.slice(0, 3)} />
          </div>}
        </aside>
      </section>
    )}
  </main>;
}
