import { useEffect, useId, useRef, useState } from 'react';
import { choices, maxQuestionImageBytes, type Choice, type QuestionDraft, type QuestionEditorData, type QuestionHistoryEntry, type QuestionImage, type QuestionImageSlot, type QuestionTarget } from '../shared/game.js';
import { ChoiceContent, Notice, QuestionText, QuizImage, QuizMarkdown, questionDecorations } from './components.js';
import { api } from './live.js';

const historyDate = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'short', timeStyle: 'short' });
const inOrder = (questions: QuestionDraft[]) => questions.map((item, index) => ({ ...item, order: index + 1 }));

function ImageField({ label, image, disabled, upload, change }: {
  label: string; image?: QuestionImage; disabled: boolean;
  upload: (file: File) => void; change: (image?: QuestionImage) => void;
}) {
  return <div className="image-field">
    <label>{label}の画像
      <input type="file" accept="image/jpeg,image/png,image/webp,image/gif" disabled={disabled}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) upload(file);
        }} />
    </label>
    {image && <>
      <label>{label}の画像の説明
        <input type="text" maxLength={160} value={image.alt ?? ''} disabled={disabled}
          onChange={(event) => change({ ...image, alt: event.target.value })} />
      </label>
      <button type="button" className="button secondary" disabled={disabled} onClick={() => change()}>
        {label}の画像を外す
      </button>
    </>}
  </div>;
}

export function QuestionEditor({ gameId, target, editable, refresh }: {
  gameId: string; target: QuestionTarget; editable: boolean; refresh: () => void;
}) {
  const id = useId();
  const questionInput = useRef<HTMLTextAreaElement>(null);
  const [opened, setOpened] = useState(false);
  const [data, setData] = useState<QuestionEditorData | null>(null);
  const [version, setVersion] = useState(0);
  const [selected, setSelected] = useState(0);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [history, setHistory] = useState<QuestionHistoryEntry[] | null>(null);
  const [sourceId, setSourceId] = useState('');
  const [loadingBackup, setLoadingBackup] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);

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
  const busy = saving || loadingBackup || uploadingImage;
  const disabled = busy || !editable;
  const historyUrl = '/api/host/questions/history';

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

  function updateImage(slot: QuestionImageSlot, image?: QuestionImage) {
    const images = { ...question?.images };
    if (image) images[slot] = image;
    else delete images[slot];
    update({ images: Object.keys(images).length ? images : undefined });
  }

  async function uploadImage(slot: QuestionImageSlot, file: File) {
    if (disabled) return;
    if (file.size > maxQuestionImageBytes) {
      setError('画像は1枚あたり5 MB以下にしてください。');
      return;
    }
    setUploadingImage(true);
    setError('');
    try {
      const image = await api<QuestionImage>('/api/host/questions/images', { body: file });
      updateImage(slot, { ...image, alt: question?.images?.[slot]?.alt });
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setUploadingImage(false);
    }
  }

  function decorate(style: typeof questionDecorations[number]['id']) {
    const input = questionInput.current;
    if (!input || !question) return;
    const { selectionStart: start, selectionEnd: end } = input;
    const selection = question.text.slice(start, end);
    if (!selection.trim()) {
      setError('問題文で装飾したい文字を選択してください。');
      input.focus();
      return;
    }
    if (/\r|\n/.test(selection)) {
      setError('文字装飾は1行ずつ適用してください。');
      return;
    }
    const decorated = `[${selection.replace(/[\\[\]]/g, '\\$&')}](#quiz-${style})`;
    const text = question.text.slice(0, start) + decorated + question.text.slice(end);
    if (text.length > input.maxLength) {
      setError(`装飾を含めて${input.maxLength}文字以内にしてください。`);
      return;
    }
    update({ text });
    requestAnimationFrame(() => {
      input.focus();
      input.setSelectionRange(start + decorated.length, start + decorated.length);
    });
  }

  function move(offset: number) {
    if (!data || !question) return;
    const next = selected + offset;
    const questions = [...data.questions];
    [questions[next], questions[selected]] = [question, questions[next]];
    replace(questions);
    setSelected(next);
  }

  async function showHistory() {
    setLoadingBackup(true);
    setError('');
    try {
      setHistory(await api<QuestionHistoryEntry[]>(`${historyUrl}?target=${target}`));
      setSourceId('');
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setLoadingBackup(false);
    }
  }

  function canReplaceDraft() {
    return !dirty || window.confirm('未保存の編集を置き換えますか？');
  }

  function loadDraft(questions: QuestionDraft[]) {
    replace(questions);
    setSelected(0);
    setMessage(editable ? '下書きに読み込みました。「問題を保存」で反映できます。' : '下書きに読み込みました。JSONに書き出せます。');
  }

  async function restore() {
    const source = history?.find((item) => item.id === sourceId);
    if (!source || !canReplaceDraft()) return;
    setLoadingBackup(true);
    setError('');
    try {
      const { questions } = await api<{ questions: QuestionDraft[] }>(
        `${historyUrl}/${source.id}?target=${target}&kind=${source.kind}`);
      loadDraft(questions);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setLoadingBackup(false);
    }
  }

  async function importQuestions(file: File) {
    if (!canReplaceDraft()) return;
    setLoadingBackup(true);
    try {
      if (file.size > 1_500_000) throw new Error();
      const { questionsSchema } = await import('../shared/questions.js');
      const questions = questionsSchema.parse(JSON.parse((await file.text()).replace(/^\uFEFF/, '')));
      loadDraft(questions.sort((a, b) => a.order - b.order));
    } catch {
      setError('問題JSONを読み込めませんでした。この画面から書き出したJSONと同じ形式にしてください。');
    } finally {
      setLoadingBackup(false);
    }
  }

  function exportQuestions() {
    if (!data) return;
    const questions = inOrder(data.questions);
    const url = URL.createObjectURL(new Blob([JSON.stringify(questions, null, 2) + '\n'], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `rimoconea-${target}-questions.json`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function save() {
    if (!data || disabled) return;
    const incomplete = data.questions.findIndex((item) =>
      (!item.text.trim() && !item.images?.prompt) || !item.explanation.trim() || !Number.isInteger(item.points) ||
      item.points < 1 || item.points > 1_000_000 ||
      choices.some((choice) => !item.options[choice].trim() && !item.images?.[choice]));
    if (incomplete >= 0) {
      setSelected(incomplete);
      setError(`第${incomplete + 1}問の問題文・選択肢・配点・解説を確認してください。`);
      return;
    }
    setSaving(true);
    setError('');
    try {
      const questions = inOrder(data.questions);
      const result = await api<{ version: number }>('/api/host/questions', {
        body: { gameId, target, version: data.version, questions },
      });
      setData({ gameId, version: result.version, questions });
      setDirty(false);
      setHistory(null);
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
      <p className="muted">問題文と解説はMarkdownで入力できます。<code>**太字**</code>、<code>## 見出し</code>、<code>- 箇条書き</code> を表示プレビューで確認できます。選択肢にも <code>**太字**</code> などの文字装飾を使えます。</p>
      <div><label htmlFor={id + '-select'}>問題を選択</label>
        <select id={id + '-select'} value={selected} disabled={busy} onChange={(event) => setSelected(Number(event.target.value))}>
          {data.questions.map((item, i) => <option key={item.id} value={i}>
            {i + 1}. {item.text || (item.images?.prompt ? item.images.prompt.alt || '画像の問題' : '新しい問題')}
          </option>)}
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
        <textarea ref={questionInput} id={id + '-text'} disabled={disabled} maxLength={400} value={question.text}
          onChange={(event) => update({ text: event.target.value })} />
        <div className="host-audio-buttons" role="group" aria-label="問題文の文字装飾">
          {questionDecorations.map(({ id, label }) => <button key={id} type="button" className="button secondary"
            disabled={disabled} onMouseDown={(event) => event.preventDefault()} onClick={() => decorate(id)}>
            <span className={`quiz-${id}`}>{label}</span>
          </button>)}
        </div>
        <p className="muted">問題文で文字を選択して、装飾ボタンを押してください。</p>
        <ImageField label="問題文" image={question.images?.prompt} disabled={disabled}
          upload={(file) => void uploadImage('prompt', file)} change={(image) => updateImage('prompt', image)} />
        <p className="muted">画像は1枚5 MBまで。JPEG・PNG・WebP・GIFを選べます。</p>
      </div>
      <div className="editor-options">
        {choices.map((choice) => <div key={choice}>
          <label>選択肢 {choice}
            <input disabled={disabled} maxLength={150} value={question.options[choice]}
              onChange={(event) => update({ options: { ...question.options, [choice]: event.target.value } })} />
          </label>
          <ImageField label={`選択肢 ${choice}`} image={question.images?.[choice]} disabled={disabled}
            upload={(file) => void uploadImage(choice, file)} change={(image) => updateImage(choice, image)} />
        </div>)}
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
      <details className="question-preview" open>
        <summary>表示プレビュー</summary>
        {(question.text || !question.images?.prompt) && <QuestionText text={question.text || '問題文を入力してください。'} />}
        <QuizImage image={question.images?.prompt} label="問題文の画像" preview />
        <ul>{choices.map((choice) => <li key={choice}><span className="gold">{choice} </span>
          <ChoiceContent text={question.options[choice]} image={question.images?.[choice]} choice={choice} preview /></li>)}</ul>
        {question.explanation && <QuizMarkdown text={question.explanation} />}
      </details>
      <div className="host-audio-buttons">
        <button className="button gold-button" disabled={disabled || !dirty} onClick={() => void save()}>問題を保存</button>
        <button className="button secondary" disabled={busy} onClick={() => {
          if (!dirty || window.confirm('未保存の編集を破棄して読み直しますか？')) setVersion((value) => value + 1);
        }}>保存済みの問題を読み直す</button>
      </div>
      <div className="question-backups">
        <p className="muted">正解入りのJSONは司会者用の控えとして保管してください。添付画像を復元するには、画像を保存したデータベースが必要です。</p>
        <div className="host-audio-buttons">
          <button type="button" className="button secondary" disabled={busy} onClick={exportQuestions}>JSONを書き出す</button>
          <button type="button" className="button secondary" disabled={busy} onClick={() => void showHistory()}>問題の履歴を探す</button>
        </div>
        {editable && <label htmlFor={id + '-import'}>JSONを下書きに読み込む
          <input id={id + '-import'} type="file" accept=".json,application/json" disabled={disabled} onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void importQuestions(file);
          }} />
        </label>}
        {history && (history.length ? <div>
          <label htmlFor={id + '-history'}>復元する問題セット</label>
          <select id={id + '-history'} value={sourceId} disabled={busy} onChange={(event) => setSourceId(event.target.value)}>
            <option value="">選択してください</option>
            {history.map((entry) => <option key={entry.id} value={entry.id}>
              {historyDate.format(new Date(entry.at))} ・ {entry.name} ・ {entry.kind === 'backup' ? '上書き前' : entry.stage === 'INDIVIDUAL' && target === 'final' ? 'ファイナル用の下書き' : '過去ゲーム'}
            </option>)}
          </select>
          <button type="button" className="button secondary" disabled={busy || !sourceId} onClick={() => void restore()}>履歴を下書きに読み込む</button>
        </div> : <p className="muted">このステージの復元履歴はまだありません。</p>)}
      </div>
    </div> : opened && !error && <p>読み込み中…</p>}
    {!data && error && <button className="button secondary" onClick={() => setVersion((value) => value + 1)}>再読み込み</button>}
    {uploadingImage && <Notice>画像をアップロード中…</Notice>}
    {error && <Notice error>{error}</Notice>}
    {message && <Notice>{message}</Notice>}
  </details>;
}
