import { useEffect, useId, useState } from 'react';
import { choices, type Choice, type QuestionDraft, type QuestionEditorData, type QuestionTarget } from '../shared/game.js';
import { Notice } from './components.js';
import { api } from './live.js';

export function QuestionEditor({ gameId, target, editable, refresh }: {
  gameId: string; target: QuestionTarget; editable: boolean; refresh: () => void;
}) {
  const id = useId();
  const [opened, setOpened] = useState(false);
  const [data, setData] = useState<QuestionEditorData | null>(null);
  const [version, setVersion] = useState(0);
  const [selected, setSelected] = useState(0);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!opened) return;
    let active = true;
    void api<QuestionEditorData>('/api/host/questions?target=' + target).then((result) => {
      if (!active || result.gameId !== gameId) return;
      setData(result);
      setSelected(0);
      setDirty(false);
      setError('');
    }).catch((cause: Error) => { if (active) setError(cause.message); });
    return () => { active = false; };
  }, [opened, target, gameId, version]);

  const question = data?.questions[selected];
  const disabled = saving || !editable;

  function replace(questions: QuestionDraft[]) {
    if (!data) return;
    setData({ ...data, questions });
    setDirty(true);
    setMessage('');
    setError('');
  }

  function update(patch: Partial<QuestionDraft>) {
    if (data) replace(data.questions.map((item, index) => index === selected ? { ...item, ...patch } : item));
  }

  function move(offset: number) {
    if (!data || !question) return;
    const next = selected + offset;
    const questions = [...data.questions];
    [questions[next], questions[selected]] = [question, questions[next]];
    replace(questions);
    setSelected(next);
  }

  async function save() {
    if (!data || disabled) return;
    const incomplete = data.questions.findIndex((item) =>
      !item.text.trim() || !item.explanation.trim() || !Number.isInteger(item.points) ||
      item.points < 1 || item.points > 1_000_000 || choices.some((choice) => !item.options[choice].trim()));
    if (incomplete >= 0) {
      setSelected(incomplete);
      setError(`第${incomplete + 1}問の問題文・選択肢・配点・解説を確認してください。`);
      return;
    }
    setSaving(true);
    setError('');
    try {
      const questions = data.questions.map((item, index) => ({ ...item, order: index + 1 }));
      const result = await api<{ version: number }>('/api/host/questions', {
        body: { gameId, target, version: data.version, questions },
      });
      setData({ gameId, version: result.version, questions });
      setDirty(false);
      setMessage('問題を保存しました。');
      refresh();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return <details className="panel question-editor" onToggle={(event) => {
    if (event.currentTarget.open) setOpened(true);
  }}>
    <summary>{target === 'final' ? 'ファイナル用の問題を編集' : '現在のステージの問題を編集'}</summary>
    {!editable && <p className="muted">出題前に編集できます。</p>}
    {data && question ? <div className="editor-fields">
      <p className="muted">問題文・選択肢・解説で <code>**太字にしたい部分**</code> と入力すると、表示時に太字になります。</p>
      <div><label htmlFor={id + '-select'}>問題を選択</label>
        <select id={id + '-select'} value={selected} onChange={(event) => setSelected(Number(event.target.value))}>
          {data.questions.map((item, i) => <option key={item.id} value={i}>{i + 1}. {item.text || '新しい問題'}</option>)}
        </select>
      </div>
      <div className="host-audio-buttons">
        <button className="button secondary" disabled={disabled || selected === 0} onClick={() => move(-1)}>上へ移動</button>
        <button className="button secondary" disabled={disabled || selected === data.questions.length - 1} onClick={() => move(1)}>下へ移動</button>
        <button className="button secondary" disabled={disabled || data.questions.length === 1} onClick={() => {
          replace(data.questions.filter((_, index) => index !== selected));
          setSelected(Math.min(selected, data.questions.length - 2));
        }}>下書きから削除</button>
        <button className="button secondary" disabled={disabled || data.questions.length >= 200} onClick={() => {
          const id = Array.from(crypto.getRandomValues(new Uint32Array(3)), (part) => part.toString(16)).join('-');
          replace([...data.questions, {
            id, order: data.questions.length + 1, text: '', explanation: '', points: 100,
            correct: 'A', options: { A: '', B: '', C: '', D: '' },
          }]);
          setSelected(data.questions.length);
        }}>問題を追加</button>
      </div>
      <div><label htmlFor={id + '-text'}>問題文</label>
        <textarea id={id + '-text'} disabled={disabled} maxLength={400} value={question.text}
          onChange={(event) => update({ text: event.target.value })} />
      </div>
      <div className="editor-options">
        {choices.map((choice) => <label key={choice}>選択肢 {choice}
          <input disabled={disabled} maxLength={150} value={question.options[choice]}
            onChange={(event) => update({ options: { ...question.options, [choice]: event.target.value } })} />
        </label>)}
        <label>正解
          <select disabled={disabled} value={question.correct} onChange={(event) => update({ correct: event.target.value as Choice })}>
            {choices.map((choice) => <option key={choice}>{choice}</option>)}
          </select>
        </label>
        <label>配点
          <input type="number" disabled={disabled} min={1} max={1_000_000} value={question.points || ''}
            onChange={(event) => update({ points: Number(event.target.value) })} />
        </label>
      </div>
      <div><label htmlFor={id + '-explanation'}>解説</label>
        <textarea id={id + '-explanation'} disabled={disabled} maxLength={600} value={question.explanation}
          onChange={(event) => update({ explanation: event.target.value })} />
      </div>
      <div className="host-audio-buttons">
        <button className="button gold-button" disabled={disabled || !dirty} onClick={() => void save()}>問題を保存</button>
        <button className="button secondary" disabled={saving} onClick={() => {
          if (!dirty || window.confirm('未保存の編集を破棄して読み直しますか？')) setVersion((value) => value + 1);
        }}>保存済みの問題を読み直す</button>
      </div>
    </div> : opened && !error && <p>読み込み中…</p>}
    {!data && error && <button className="button secondary" onClick={() => setVersion((value) => value + 1)}>再読み込み</button>}
    {error && <Notice error>{error}</Notice>}
    {message && <Notice>{message}</Notice>}
  </details>;
}
