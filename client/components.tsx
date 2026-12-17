import { useEffect, useState, type ReactNode } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkBreaks from 'remark-breaks';
import { choices, maxSpeedBonus, phaseLabels, type Choice, type PublicGame, type QuestionImage, type RankingEntry } from '../shared/game.js';
import { api } from './live.js';

export const number = new Intl.NumberFormat('ja-JP');

export const questionDecorations = [
  { id: 'highlight', label: 'ハイライト' }, { id: 'pink', label: 'ピンク' },
  { id: 'blue', label: '水色' }, { id: 'green', label: '緑' },
] as const;

const decoratedText: Components = {
  a({ href, children }) {
    const decoration = questionDecorations.find(({ id }) => href === `#quiz-${id}`);
    if (decoration?.id === 'highlight') return <mark className="quiz-highlight">{children}</mark>;
    return decoration ? <span className={`quiz-${decoration.id}`}>{children}</span> : <>{children}</>;
  },
};

export function QuizText({ text }: { text: string }) {
  return <Markdown allowedElements={['strong', 'em', 'code', 'br', 'a']} components={decoratedText} remarkPlugins={[remarkBreaks]}
    skipHtml unwrapDisallowed>{text}</Markdown>;
}

export function QuizMarkdown({ text, className = '' }: { text: string; className?: string }) {
  return <div className={'quiz-markdown ' + className}><Markdown remarkPlugins={[remarkBreaks]}
    allowedElements={['p', 'strong', 'em', 'code', 'pre', 'br', 'ul', 'ol', 'li', 'blockquote', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'a']}
    components={decoratedText}
    skipHtml unwrapDisallowed>{text}</Markdown></div>;
}

export function QuestionText({ text }: { text: string }) {
  return /\r|\n|^(?: {0,3}(?:#{1,6}\s|>|[-+*]\s|\d+[.)]\s|`{3}|~{3}|[-*_]{3,}\s*$)| {4})/.test(text)
    ? <QuizMarkdown text={text} className="question-copy" />
    : <h1 className="question-copy"><QuizText text={text} /></h1>;
}

export function QuizImage({ image, label, preview = false }: { image?: QuestionImage; label: string; preview?: boolean }) {
  const base = preview ? '/api/host/questions/images/' : '/api/question-images/';
  return image && <img className="quiz-image" src={base + image.id}
    alt={image.alt?.trim() || label} decoding="async" />;
}

export function ChoiceContent({ text, image, choice, preview }: {
  text: string; image?: QuestionImage; choice: Choice; preview?: boolean;
}) {
  return <span className="choice-content">
    {text && <span><QuizText text={text} /></span>}
    <QuizImage image={image} label={`選択肢 ${choice} の画像`} preview={preview} />
  </span>;
}

export function Brand({ name = 'クイズ＄リモコネア' }: { name?: string }) {
  return <a className="brand" href="/" aria-label={name + ' 参加者画面'}>
    <span className="brand-mark" aria-hidden="true"><span>＄</span></span><span>{name}</span>
  </a>;
}

export function Connection({ connected, synced }: { connected: boolean; synced: boolean }) {
  const label = connected && synced ? '接続中' : synced ? '再接続中・定期更新' : '同期中';
  return <span className={'connection ' + (connected && synced ? 'online' : 'offline')} role="status">
    <span aria-hidden="true" />{label}
  </span>;
}

export function Header({ connected, synced, role }: { connected: boolean; synced: boolean; role?: string }) {
  return <header className="site-header"><div className="header-inner">
    <Brand />
    <div className="header-right">{role && <span className="role-label">{role}</span>}
      <Connection connected={connected} synced={synced} />
    </div>
  </div></header>;
}

export function Phase({ game }: { game: PublicGame }) {
  return <span className={'phase phase-' + game.phase.toLowerCase()}>
    {game.lifelines?.audience?.open ? '会場投票中' : phaseLabels[game.phase]}
  </span>;
}

export function FinalistBanner({ game }: { game: PublicGame }) {
  if (game.stage !== 'FINAL') return null;
  return <div className="finalist-banner">
    <span>ファイナルステージ</span>{game.finalist && <strong>{game.finalist.nickname}</strong>}
  </div>;
}

export function Notice({ children, error = false }: { children: ReactNode; error?: boolean }) {
  return <div className={error ? 'notice error' : 'notice'} role={error ? 'alert' : 'status'}>{children}</div>;
}

export function JoinCode({ interactive = true }: { interactive?: boolean }) {
  const [url, setUrl] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let alive = true;
    async function load() {
      try {
        const result = await api<{ joinUrl: string }>('/api/public/config');
        if (alive) setUrl(result.joinUrl);
      } catch {
        if (alive) setUrl('');
      }
    }
    void load();
    return () => { alive = false; };
  }, [retry]);
  return <div className="join-code">
    <div className="qr-frame">
      <img className={loaded ? '' : 'qr-loading'} width="420" height="420"
        src={'/api/public/qr.png?attempt=' + retry} alt="参加用QRコード"
        onLoad={() => setLoaded(true)} onError={() => setLoaded(false)} />
      {!loaded && interactive && <button type="button" className="qr-retry" onClick={() => setRetry(retry + 1)}>QRコードを再読込</button>}
    </div>
    {url && (interactive ? <a className="join-url" href={url}>{url.replace(/^https?:\/\//, '')}</a>
      : <span className="join-url">{url.replace(/^https?:\/\//, '')}</span>)}
  </div>;
}

export function QuestionHeading({ game }: { game: PublicGame }) {
  const question = game.question;
  if (!question) return null;
  const bonus = game.speedBonusEnabled ? maxSpeedBonus(question.points) : 0;
  return <div className="question-heading">
    <div className="question-meta">
      <span>第 <strong>{game.questionNumber}</strong> 問 <span className="muted">/ {game.questionCount}</span></span>
      <span className="gold question-points">{number.format(question.points)} pt
        {bonus > 0 && <small>速度ボーナス 最大 +{number.format(bonus)} pt</small>}
      </span>
    </div>
    {question.text && <QuestionText text={question.text} />}
    <QuizImage image={question.images?.prompt} label="問題文の画像" />
  </div>;
}

export function OptionsPanel({ game, selected, answer, enabled = false, onSelect }: {
  game: PublicGame; selected?: Choice; answer?: Choice; enabled?: boolean; onSelect?: (choice: Choice) => void;
}) {
  if (!game.question) return null;
  const question = game.question;
  return <div className="options" role={onSelect ? 'group' : undefined} aria-label={onSelect ? '回答の選択肢' : undefined}>
    {choices.map((choice) => {
      if (game.lifelines?.eliminated.includes(choice)) {
        return <div key={choice} className="option eliminated"><span className="choice-id">{choice}</span><span>除外</span></div>;
      }
      const status = game.reveal?.correct === choice ? 'correct' :
        game.reveal && answer === choice ? 'wrong' : selected === choice ? 'selected' : '';
      const content = <><span className="choice-id">{choice}</span>
        <ChoiceContent text={question.options[choice]} image={question.images?.[choice]} choice={choice} />
        {status === 'correct' && <span className="choice-status">正解</span>}
        {status === 'wrong' && <span className="choice-status">不正解</span>}</>;
      const className = 'option ' + status;
      return onSelect ?
        <button type="button" key={choice} className={className} disabled={!enabled}
          aria-pressed={selected === choice} onClick={() => onSelect(choice)}>{content}</button> :
        <div key={choice} className={className}>{content}</div>;
    })}
  </div>;
}

export function LifelineInfo({ game, showOpen = false, showResults = true }: {
  game: PublicGame; showOpen?: boolean; showResults?: boolean;
}) {
  const lifelines = game.lifelines;
  if (!lifelines) return null;
  const poll = lifelines.audience;
  return <>
    {lifelines.hint && <div className="lifeline-result" role="status">
      <h2>ヒント</h2><p>{lifelines.hint}</p>
    </div>}
    {poll?.open && showOpen && <div className="lifeline-result" role="status">
      <h2>会場投票</h2><p>スマートフォンから投票してください。<strong> {poll.count}票</strong></p>
    </div>}
    {showResults && poll?.distribution && <div className="lifeline-result">
      <h2>会場投票の結果 <small>（{poll.count}票）</small></h2>
      <Distribution data={poll.distribution} />
    </div>}
  </>;
}

export function Distribution({ data }: { data: NonNullable<PublicGame['distribution']> }) {
  return <div className="distribution" aria-label="回答の分布">
    {choices.map((choice) => <div className="distribution-row" key={choice}>
      <span>{choice}</span><span className="bar" aria-hidden="true"><span style={{ width: data[choice].percentage + '%' }} /></span>
      <span>{data[choice].count}人</span><strong>{data[choice].percentage}%</strong>
    </div>)}
  </div>;
}

export function Ranking({ entries, me }: { entries: RankingEntry[]; me?: string }) {
  if (!entries.length) return <p className="muted">参加者はまだいません。</p>;
  return <ol className="ranking">
    {entries.map((entry) => <li key={entry.id} className={entry.id === me ? 'my-rank' : ''}>
      <span className="rank-index">{entry.rank}<small>位</small></span>
      <span className="rank-name">{entry.nickname}</span>
      <span className="rank-points">{number.format(entry.points)} <small>pt</small></span>
    </li>)}
  </ol>;
}

export function Reveal({ game }: { game: PublicGame }) {
  if (!game.reveal) return null;
  return <section className="reveal" role="status" key={game.question?.id}>
    <div className="reveal-title">正解は <strong>{game.reveal.correct}</strong>{game.question &&
      <ChoiceContent text={game.question.options[game.reveal.correct]}
        image={game.question.images?.[game.reveal.correct]} choice={game.reveal.correct} />}</div>
    <QuizMarkdown text={game.reveal.explanation} />
  </section>;
}
