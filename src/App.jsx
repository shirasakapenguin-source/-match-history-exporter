import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { call, toBase64 } from './api.js';

// GASのURL
const GAS_URL = 'https://script.google.com/macros/s/AKfycbwalPO0xDLdpIyUxzhs1Kce2M1-9cCGH9HXrHv12y8hmchFGdhZSk6TQ1htVr2_e-ev0g/exec';

// 0=左側(A〜G列) 1=右側(H〜N列)。シートの「勝利チーム」欄と同じ表記にする
const TEAMS = ['アルファ', 'ブラボー'];
const BLOCK_ROWS = 6; // 1試合ブロックの行数(GASの blockRows と同じ)

// 各入力欄の横の「?」に出すヘルプ
const HELP = {
  token: 'GASのスクリプトプロパティ「TOKEN」に入れた合言葉です。このブラウザの中にだけ保存されます。',
  url: '書き込み先のスプレッドシートのURLです。ブラウザのアドレス欄からコピーして貼ります。GASを作ったGoogleアカウントが編集できるシートにしてください。',
  sheet: 'シートの下に並んでいるタブの名前です(例: 第1回)。まったく同じ文字で入力してください。',
  start: 'スクショ1枚につき1試合ずつ、ここで選んだ試合から順に書き込みます。「入力済み」を選ぶと上書きされます。ブロックが足りない分は、末尾に自動で追加されます。',
  files: 'バトル結果画面のスクリーンショットを選びます。複数選べて、1枚が1試合分です。ギャラリーなど、端末に保存されている画像から選んでください。',
  stage: 'AIが読み取ったステージです。違っていたら選び直してください。選択肢はシートのプルダウンと同じです。',
  winner: '勝ったのがアルファかブラボーかを選びます。切り替えると、チーム分けとメンバーの割り当てがやり直されます。',
  minutes: '試合時間の「分」です。結果画面の下に出ている時間(例: 4:03)の、4の部分です。空のままだと、シート側のキル/分などが計算できずエラーになります。',
  seconds: '試合時間の「秒」です。「4:03」なら3です。',
  today: '本日の結果です。シートの試合ごとの勝利チームを数えて、勝ち数が多いチームを候補にします。同じ数のときは、手で選んでください。書き込むと、シートの「本日の戦績」にある「勝利チーム」の欄に入ります。',
  names: 'シートの名前欄が空のときに、ここで名前を決めます。決めた名前は、確認画面の「メンバー」の選択肢になります。シートに書き込みたいときは、下のボタンを押してください(すでに入っている名前や数式は変えません)。',
};

const load = (k, d) => {
  try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; }
};
const save = (k, v) => {
  try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 保存できなくても動く */ }
};
const num = (v) => (v === '' || v == null ? null : Number(v));

// WIN側/LOSE側のどちらが アルファ/ブラボー か
const teamOf = (p, winner) => ((p.group === 'WIN') === (winner === TEAMS[0]) ? 0 : 1);

// 前回の割り当て(ゲーム内名 → メンバー名)を優先し、残りは並び順で埋める
function assign(players, winner, names) {
  const alias = load('alias', {});
  const list = [names.alpha, names.bravo];
  const out = players.map((p) => {
    const hit = alias[p.name];
    return { ...p, who: list[teamOf(p, winner)].includes(hit) ? hit : '' };
  });
  out.forEach((p) => {
    if (p.who) return;
    const t = teamOf(p, winner);
    p.who = list[t].find((n) => !out.some((q) => q !== p && teamOf(q, winner) === t && q.who === n)) || '';
  });
  return out;
}

// AIの読み取り結果 → 確認画面用のデータ。前回の割り当てで勝ち側が分かれば勝利チームも推測する
function toMatch(d, names) {
  const alias = load('alias', {});
  const all = [...names.alpha, ...names.bravo];
  const known = d.players.find((p) => p.group === 'WIN' && all.includes(alias[p.name]));
  const winner = known && names.bravo.includes(alias[known.name]) ? TEAMS[1] : TEAMS[0];
  return { stage: d.stage, winner, minutes: d.minutes, seconds: d.seconds, players: assign(d.players.slice(0, 8), winner, names) };
}

// シートの名前の並び順に、割り当てた選手のデータを並べ直す
function toPayload(m, names) {
  const side = (t) => [names.alpha, names.bravo][t].map((n) => {
    const p = m.players.find((q) => teamOf(q, m.winner) === t && q.who === n);
    return p ? { weapon: p.weapon, kills: num(p.kills), assists: num(p.assists), deaths: num(p.deaths), paint: num(p.paint) } : {};
  });
  return { stage: m.stage, winner: m.winner, minutes: num(m.minutes), seconds: num(m.seconds), alpha: side(0), bravo: side(1) };
}

const problemsOf = (m) => [0, 1]
  .filter((t) => {
    const who = m.players.filter((p) => teamOf(p, m.winner) === t).map((p) => p.who);
    return who.length !== 4 || who.includes('') || new Set(who).size < who.length;
  })
  .map((t) => `${TEAMS[t]}のメンバーが未選択か重複しています(4人そろえてください)`);

// 開いている説明は常に1つだけ(別の説明を開くと、前のは閉じる)
const HelpCtx = createContext({ open: null, setOpen: () => {} });

// 「?」ボタン。マウスを乗せると表示、タップ/クリックで固定表示。「?」を指す吹き出しで出る
function Help({ children }) {
  const id = useId();
  const { open, setOpen } = useContext(HelpCtx);
  const shown = open?.id === id;
  const btn = useRef(null);
  const tip = useRef(null);
  const [pos, setPos] = useState({ dx: 0, ax: 14, up: false });

  // 吹き出しが画面からはみ出さないように位置を決める。矢印は、いつも「?」を指す
  const place = () => {
    if (!btn.current || !tip.current) return;
    const b = btn.current.getBoundingClientRect();
    const w = tip.current.offsetWidth;
    const h = tip.current.offsetHeight;
    const vw = document.documentElement.clientWidth;
    const left = Math.max(8, Math.min(b.left, vw - w - 8));
    const fitsBelow = b.bottom + 10 + h <= window.innerHeight - 88; // 下の88pxは、処理中の表示が出る場所
    const fitsAbove = b.top - 10 - h >= 8;
    setPos({ dx: left - b.left, ax: b.left + b.width / 2 - left, up: !fitsBelow && fitsAbove });
  };
  useLayoutEffect(() => {
    if (!shown) return undefined;
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [shown]);

  const mouse = (enter) => (e) => {
    if (e.pointerType !== 'mouse') return;
    setOpen((cur) => {
      if (enter) return cur?.id === id ? cur : { id, pinned: false };
      return cur?.id === id && !cur.pinned ? null : cur;
    });
  };
  return (
    <span className="help" onPointerEnter={mouse(true)} onPointerLeave={mouse(false)}>
      <button
        ref={btn}
        type="button"
        className="q"
        aria-label="ヘルプ"
        aria-expanded={shown}
        onClick={() => setOpen((cur) => (cur?.id === id && cur.pinned ? null : { id, pinned: true }))}
      >?</button>
      {shown && (
        <span ref={tip} role="tooltip" className={`tip${pos.up ? ' up' : ''}`} style={{ left: pos.dx, '--ax': `${pos.ax}px` }}>
          {children}
          <button type="button" className="tip-close" onClick={() => setOpen(null)}>閉じる</button>
        </span>
      )}
    </span>
  );
}

const Lab = ({ text, help }) => <span className="lab">{text}{help && <Help>{help}</Help>}</span>;

const Select = ({ value, options, onChange, blank = '未選択' }) => (
  <select value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
    <option value="">{blank}</option>
    {[...new Set([value, ...options].filter(Boolean))].map((o) => (
      <option key={o} value={o}>{o}</option>
    ))}
  </select>
);

const Num = ({ label, help, value, onChange }) => (
  <label className="num">
    <Lab text={label} help={help} />
    <input type="number" inputMode="numeric" min="0" value={value ?? ''} onChange={(e) => onChange(e.target.value)} />
  </label>
);

export default function App() {
  const [cfg, setCfg] = useState(() => ({
    ...load('cfg', { token: '', url: '', sheet: '第1回' }),
    gas: GAS_URL, // 以前localStorageに保存された値があっても、常にこの固定値で上書き
  }));
  const [lay, setLay] = useState(null); // シートの構成(試合ブロック、ステージ・ブキの候補)
  const [row, setRow] = useState(null); // 書き込みを始めるブロックの先頭行。'end' なら末尾に新しく追加
  const [files, setFiles] = useState([]);
  const [ms, setMs] = useState(null); // 読み取り結果。スクショ1枚=1試合。途中で失敗しても、読み取れた分は残る
  const [plan, setPlan] = useState(null); // 書き込み先の行(途中で失敗したときの、やり直し用)
  const [cur, setCur] = useState(0); // 確認画面で開いている試合
  const [msg, setMsg] = useState('');
  const [detail, setDetail] = useState(''); // エラーの詳細(折りたたみで表示)
  const [busy, setBusy] = useState(false);
  const [sec, setSec] = useState(0); // 処理中の経過秒数
  const [helpOpen, setHelpOpen] = useState(null); // 開いている説明 { id, pinned }
  const [zoom, setZoom] = useState(false); // スクショの拡大表示
  const [todayPick, setTodayPick] = useState(null); // 本日の勝利チームを手で選んだ値(null なら候補のまま)
  const [local, setLocal] = useState(() => load('localNames', { alpha: ['', '', '', ''], bravo: ['', '', '', ''] })); // アプリ側で決めた名前

  // 処理中は経過秒数を数え、ページを閉じようとしたら確認を出す(途中で閉じると読み取り結果が消えるため)
  useEffect(() => {
    if (!busy) return undefined;
    setSec(0);
    const timer = setInterval(() => setSec((n) => n + 1), 1000);
    const stop = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', stop);
    return () => { clearInterval(timer); window.removeEventListener('beforeunload', stop); };
  }, [busy]);

  // 説明の外をタップするかEscを押すと、説明を閉じる
  useEffect(() => {
    if (!helpOpen) return undefined;
    const away = (e) => { if (!e.target.closest?.('.help')) setHelpOpen(null); };
    const esc = (e) => { if (e.key === 'Escape') setHelpOpen(null); };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc); };
  }, [helpOpen]);

  // 拡大表示中は、後ろの画面が動かないようにして、Escで閉じる
  useEffect(() => {
    if (!zoom) return undefined;
    const esc = (e) => { if (e.key === 'Escape') setZoom(false); };
    document.addEventListener('keydown', esc);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', esc); document.body.style.overflow = prev; };
  }, [zoom]);

  // 名前欄はどのブロックも同じ(=A$3 など)なので、最初のブロックを使う。シートが空の枠は、アプリ側で決めた名前で埋める
  const base = lay?.blocks[0];
  const names = base && {
    alpha: base.alpha.map((n, i) => n || local.alpha[i] || ''),
    bravo: base.bravo.map((n, i) => n || local.bravo[i] || ''),
  };
  const hasBlank = base && [...base.alpha, ...base.bravo].some((n) => !n); // シートの名前欄に空の枠がある
  const unnamed = names && [...names.alpha, ...names.bravo].some((n) => !n); // アプリ側で決めても、まだ空の枠がある
  // 本日の勝利チーム: シートの試合ごとの勝利チームを数えて、勝ち数が多い方を候補にする
  const wins = TEAMS.map((t) => (lay ? lay.blocks.filter((b) => b.winner === t).length : 0));
  const suggest = wins[0] > wins[1] ? TEAMS[0] : wins[1] > wins[0] ? TEAMS[1] : '';
  const current = TEAMS.includes(lay?.summary?.value) ? lay.summary.value : ''; // シートに入力済みの勝利チーム
  const chosen = todayPick ?? (suggest || current); // 勝ち数が同じ(または0勝)のときは、入力済みの値を選んでおく
  const fillable = base && ['alpha', 'bravo'].some((k) => base[k].some((n, i) => !n && local[k][i]));
  const m = ms?.[cur];
  const setM = (next) => setMs(ms.map((x, i) => (i === cur ? next : x)));
  const unread = files.length - (ms?.length ?? 0);

  // エラーの詳細を控えて、画面に出す文を返す。自分で直せるエラーはそのまま、それ以外は定型文
  const fail = (e, fallback) => {
    setDetail(e.detail ?? e.message ?? String(e));
    return e.userFacing ? e.message : fallback;
  };

  const run = async (label, fn) => {
    setBusy(true);
    setDetail('');
    if (label) setMsg(label + '…');
    try { setMsg((await fn()) || ''); } catch (e) { setMsg(fail(e, '処理に失敗しました。時間をおいて再度お試しください。')); }
    setBusy(false);
  };
  const pick = (d) => {
    setLay(d);
    setRow(d.blocks.find((b) => !b.filled)?.row ?? 'end');
    setTodayPick(null);
  };

  const loadSheet = () => run('シートを読み込み中', async () => {
    save('cfg', cfg);
    try {
      const d = await call(cfg, 'layout');
      pick(d);
      return `${d.blocks.length}試合分のブロックを読み込みました`;
    } catch (e) {
      return fail(e, 'シートの読み込みに失敗しました。設定を確かめて、時間をおいて再度お試しください。');
    }
  });

  const setNameSlot = (key, i, v) => {
    const next = { ...local, [key]: local[key].map((x, j) => (j === i ? v : x)) };
    setLocal(next);
    save('localNames', next);
  };

  // アプリ側で決めた名前を、シートの空の名前欄にも書き込む(GASは、値や数式が入っているセルを変えない)
  const writeNames = () => run('名前をシートに書き込み中', async () => {
    try {
      const d = await call(cfg, 'setNames', {
        alpha: base.alpha.map((n, i) => (n ? '' : local.alpha[i])),
        bravo: base.bravo.map((n, i) => (n ? '' : local.bravo[i])),
      });
      setLay(d);
      return `${d.written}個の名前をシートに書き込みました` +
        (d.skipped.length ? `\n${d.skipped.join('、')} には値か数式が入っているため、書き込んでいません。` : '');
    } catch (e) {
      return fail(e, '名前の書き込みに失敗しました。時間をおいて再度お試しください。');
    }
  });

  // 「本日の戦績」の勝利チーム欄に書き込む
  const writeToday = () => run('本日の勝利チームを書き込み中', async () => {
    try {
      const d = await call(cfg, 'setTodayWinner', { winner: chosen });
      setLay(d);
      setTodayPick(null);
      return `本日の勝利チームを「${chosen}」にしました(シートの${d.summary.row}行目)`;
    } catch (e) {
      return fail(e, '本日の勝利チームの書き込みに失敗しました。時間をおいて再度お試しください。');
    }
  });

  // 読み取り済みの分(ms)は残して、続きから読む。失敗したらそこで止めて、そこまでの結果を使えるようにする
  const readImages = () => run('', async () => {
    const out = ms ? [...ms] : [];
    for (let i = out.length; i < files.length; i++) {
      setMsg(`${i + 1}/${files.length}枚目を読み取り中(10〜30秒ほど)…`);
      let reason;
      try {
        let image;
        try {
          image = await toBase64(files[i]);
        } catch (e) {
          throw Object.assign(new Error('画像を開けませんでした。ギャラリーなどから選び直してください。'), { userFacing: true, detail: String(e) });
        }
        // AIに送る縮小済みのJPEGを、そのまま確認画面のプレビューにも使う
        const d = await call(cfg, 'parse', { image, mimeType: 'image/jpeg', stages: lay.stages, weapons: lay.weapons });
        out.push({ ...toMatch(d, names), preview: 'data:image/jpeg;base64,' + image });
        continue;
      } catch (e) {
        reason = fail(e, 'AIが読み取りに失敗しました。時間をおいて再度お試しください。');
      }
      setMs(out.length ? out : null);
      setCur(0);
      const upTo = out.length === 1 ? '1枚目' : `1〜${out.length}枚目`;
      return `${i + 1}枚目: ${reason}` +
        (out.length ? `\n${upTo}は読み取り済みです。時間をおいて「続きを読み取る」を押すか、読み取れた分だけ先に書き込めます。` : '');
    }
    setMs(out);
    setCur(0);
    return `${out.length}試合分を読み取りました。内容を確認して、違うところを直してください`;
  });

  const setWinner = (winner) => setM({ ...m, winner, players: assign(m.players, winner, names) });
  const setP = (i, patch) => setM({ ...m, players: m.players.map((p, j) => (j === i ? { ...p, ...patch } : p)) });

  const problems = ms ? ms.flatMap((x, i) => problemsOf(x).map((t) => `${i + 1}試合目: ${t}`)) : [];

  // 書き込み済みの試合は印を付けて、途中で失敗しても、もう一度押すと失敗した試合から続きを書き込む
  const write = () => run('', async () => {
    let p = plan;
    if (!p) {
      const start = row === 'end' ? lay.blocks.length : lay.blocks.findIndex((b) => b.row === row);
      const need = start + ms.length - lay.blocks.length; // 足りないブロック数
      const over = lay.blocks.slice(start, start + ms.length).filter((b) => b.filled).length;
      const notes = [];
      if (need > 0) notes.push(`末尾に${need}試合分(${need * BLOCK_ROWS}行)のブロックを追加し、「本日の戦績」の数式も更新します。`);
      if (over) notes.push(`入力済みのブロックが${over}個あり、上書きされます。`);
      if (notes.length && !window.confirm(notes.join('\n') + '\n\n先にシートのコピーを取っておくと安心です。続けますか?')) return '中止しました';

      let l = lay;
      let warnings = [];
      if (need > 0) {
        setMsg('ブロックを追加中…');
        try {
          l = await call(cfg, 'addBlocks', { count: need });
          warnings = l.warnings;
        } catch (e) {
          return fail(e, 'ブロックの追加に失敗しました。シートの末尾に空のブロックが追加されていないか確認してから、もう一度お試しください。');
        }
      }
      p = { rows: ms.map((_, i) => l.blocks[start + i].row), warnings };
      setPlan(p);
    }

    let wrote = ms.filter((x) => x.written).length;
    for (let i = 0; i < ms.length; i++) {
      if (ms[i].written) continue;
      setMsg(`${i + 1}/${ms.length}試合目を書き込み中…`);
      try {
        await call(cfg, 'write', { row: p.rows[i], match: toPayload(ms[i], names) });
      } catch (e) {
        const reason = fail(e, '書き込みに失敗しました。時間をおいて再度お試しください。');
        return `${i + 1}試合目: ${reason}` +
          (wrote ? `\n${wrote}試合分は書き込み済みです。` : '') +
          '\nもう一度「書き込みを続ける」を押すと、失敗した試合から続きを書き込みます。';
      }
      wrote += 1;
      setMs((now) => now.map((x, j) => (j === i ? { ...x, written: true } : x)));
    }

    const alias = load('alias', {});
    ms.forEach((x) => x.players.forEach((pl) => { if (pl.who && pl.name) alias[pl.name] = pl.who; }));
    save('alias', alias);
    const rest = files.slice(ms.length); // 読み取れなかった分は残す
    setMs(null);
    setPlan(null);
    setFiles(rest);
    let tail = '';
    try {
      const d = await call(cfg, 'layout');
      pick(d);
      if (d.summary) tail = '\n下の「本日の勝利チーム」も確認してください。';
    } catch {
      tail = '\nシートの再読み込みに失敗しました。もう一度「シートを読み込む」を押してください。';
    }
    return `${ms.length}試合分を書き込みました` +
      (rest.length ? `\n残り${rest.length}枚は未読み取りです。「読み取る」を押して続けてください。` : '') +
      tail +
      (p.warnings.length ? '\n\n自動で更新できなかった数式があります。手で確認してください:\n' + p.warnings.join('\n') : '');
  });

  return (
    <HelpCtx.Provider value={{ open: helpOpen, setOpen: setHelpOpen }}>
    <main>
      <h1>リザルト → スプレッドシート</h1>

      <details className="guide">
        <summary>使い方</summary>
        <ol>
          <li>「設定」を入力して、「シートを読み込む」を押します</li>
          <li>スクショを選んで、「読み取る」を押します(複数枚OK。1枚が1試合分)</li>
          <li>確認画面で、勝利チーム・メンバー・ブキ・試合時間を確かめて直します</li>
          <li>「シートに書き込む」を押します</li>
          <li>最後に、「本日の勝利チーム」を確認して、書き込みます(勝ち数が多いチームが候補です)</li>
        </ol>
        <p>各項目の横の「?」を押すと(パソコンならマウスを乗せると)、説明が出ます。確認画面のスクショは、タップすると拡大できます。途中で失敗しても、読み取れた分・書き込めた分は残るので、続きから再開できます。</p>
      </details>

      <details open={!lay}>
        <summary>設定</summary>
        {[['token', '合言葉', HELP.token], ['url', 'スプレッドシートのURL', HELP.url], ['sheet', 'シート名(例: 第1回)', HELP.sheet]].map(([k, label, help]) => (
          <label key={k} className="field">
            <Lab text={label} help={help} />
            <input type={k === 'token' ? 'password' : 'text'} value={cfg[k]} onChange={(e) => setCfg({ ...cfg, [k]: e.target.value })} />
          </label>
        ))}
        <button disabled={busy} onClick={loadSheet}>シートを読み込む</button>
      </details>

      {lay && hasBlank && (
        <section>
          <h2><Lab text="メンバー名の設定" help={HELP.names} /></h2>
          <p className="msg">シートの名前欄に、空の枠があります。ここで名前を入れると、確認画面の「メンバー」で選べるようになります。</p>
          {[['アルファ', 'alpha'], ['ブラボー', 'bravo']].map(([label, key]) => (
            <div key={key} className="namegrid">
              {base[key].map((n, i) => (
                <label key={i}>
                  {label} {i + 1}
                  <input value={n || local[key][i]} disabled={!!n} placeholder="名前" onChange={(e) => setNameSlot(key, i, e.target.value)} />
                </label>
              ))}
            </div>
          ))}
          <button disabled={busy || !fillable} onClick={writeNames}>空の名前欄に、シートにも書き込む</button>
        </section>
      )}

      {lay && (
        <section>
          <label className="field">
            <Lab text="書き込みを始める試合" help={HELP.start} />
            <select value={row ?? ''} onChange={(e) => setRow(e.target.value === 'end' ? 'end' : Number(e.target.value))}>
              {lay.blocks.map((b, i) => (
                <option key={b.row} value={b.row}>{i + 1}試合目({b.row}行目〜){b.filled ? ' 入力済み' : ' 空き'}</option>
              ))}
              <option value="end">末尾に新しく追加</option>
            </select>
          </label>
          <label className="field">
            <Lab text="リザルトのスクショ(複数選べます。1枚が1試合分)" help={HELP.files} />
            <input type="file" accept="image/*" multiple onChange={(e) => { setFiles([...e.target.files]); setMs(null); setPlan(null); }} />
          </label>
          <button disabled={busy || !files.length || unread <= 0} onClick={readImages}>
            {ms && unread > 0 ? `続きを読み取る(${ms.length + 1}枚目から)` : files.length ? `${files.length}枚を読み取る` : '読み取る'}
          </button>
        </section>
      )}

      {busy && (
        <div className="working" role="status" aria-live="polite">
          <span className="spinner" aria-hidden="true" />
          <span>{msg || '処理中…'}<small>({sec}秒)</small></span>
        </div>
      )}
      {!busy && msg && <p className="msg" role="status">{msg}</p>}
      {detail && (
        <details className="detail">
          <summary>エラーの詳細</summary>
          <pre>{detail}</pre>
        </details>
      )}

      {m && names && (
        <section>
          <h2>確認と修正</h2>
          {ms.length > 1 && (
            <div className="tabs">
              {ms.map((x, i) => (
                <button key={i} aria-pressed={i === cur} onClick={() => setCur(i)}>{i + 1}試合目{x.written ? ' ✓' : ''}</button>
              ))}
            </div>
          )}
          {m.preview && (
            <>
              <button type="button" className="thumb" aria-label="スクショを拡大して見る" onClick={() => setZoom(true)}>
                <img className="preview" src={m.preview} alt={`${cur + 1}枚目のスクショ`} />
              </button>
              <p className="hint">タップすると拡大します</p>
            </>
          )}

          <div className="meta">
            <label>
              <Lab text="ステージ" help={HELP.stage} />
              <Select value={m.stage} options={lay.stages} onChange={(v) => setM({ ...m, stage: v })} />
            </label>
            <label>
              <Lab text="勝利チーム" help={HELP.winner} />
              <select value={m.winner} onChange={(e) => setWinner(e.target.value)}>
                {TEAMS.map((t) => <option key={t}>{t}</option>)}
              </select>
            </label>
            <Num label="試合時間(分)" help={HELP.minutes} value={m.minutes} onChange={(v) => setM({ ...m, minutes: v })} />
            <Num label="試合時間(秒)" help={HELP.seconds} value={m.seconds} onChange={(v) => setM({ ...m, seconds: v })} />
          </div>

          {m.players
            .map((p, i) => ({ p, i }))
            .sort((a, b) => teamOf(a.p, m.winner) - teamOf(b.p, m.winner) || a.i - b.i)
            .map(({ p, i }) => {
              const t = teamOf(p, m.winner);
              return (
                <div className={`card t${t}`} key={i}>
                  <div className="who">
                    <b>{TEAMS[t]}</b>
                    <span>{p.group}</span>
                    <span className="game">{p.name}<small>{p.title}</small></span>
                  </div>
                  <div className="pair">
                    <label>
                      <Lab text="メンバー" />
                      <Select value={p.who} options={[names.alpha, names.bravo][t].filter(Boolean)} onChange={(v) => setP(i, { who: v })} />
                    </label>
                    <label>
                      <Lab text="ブキ" />
                      <Select value={p.weapon} options={lay.weapons} blank="未入力" onChange={(v) => setP(i, { weapon: v })} />
                    </label>
                  </div>
                  <div className="nums">
                    <Num label="キル" value={p.kills} onChange={(v) => setP(i, { kills: v })} />
                    <Num label="アシスト" value={p.assists} onChange={(v) => setP(i, { assists: v })} />
                    <span className="num">
                      <Lab text="トドメ" />
                      <output>{(num(p.kills) ?? 0) - (num(p.assists) ?? 0)}</output>
                    </span>
                    <Num label="デス" value={p.deaths} onChange={(v) => setP(i, { deaths: v })} />
                    <Num label="塗り" value={p.paint} onChange={(v) => setP(i, { paint: v })} />
                  </div>
                </div>
              );
            })}
        </section>
      )}

      {ms && (
        <section>
          {unread > 0 && <p className="msg">読み取り済みの{ms.length}試合分だけ、先に書き込むこともできます(残りの{unread}枚は未読み取りのまま残ります)。</p>}
          {unnamed && <p className="warn">メンバー名が空の枠があります。上の「メンバー名の設定」で入力してください。</p>}
          {problems.map((t) => <p className="warn" key={t}>{t}</p>)}
          <button className="primary" disabled={busy || problems.length > 0} onClick={write}>
            {plan ? `書き込みを続ける(あと${ms.filter((x) => !x.written).length}試合)` : `${ms.length}試合分をシートに書き込む`}
          </button>
        </section>
      )}
      {lay?.summary && (
        <section>
          <h2><Lab text="本日の勝利チーム" help={HELP.today} /></h2>
          <p className="msg">
            {wins[0] + wins[1] === 0
              ? 'シートに、勝利チームが入った試合がまだありません。'
              : `シートの試合ごとの勝利チームを数えると、${TEAMS[0]} ${wins[0]}勝・${TEAMS[1]} ${wins[1]}勝です。${suggest ? `勝ち数が多い${suggest}が候補です。` : current ? '同じ数なので、シートに入っている値を選んでいます。' : '同じ数なので、手で選んでください。'}`}
          </p>
          <label className="field">
            <Lab text="本日の勝利チーム" />
            <Select value={chosen} options={TEAMS} onChange={setTodayPick} />
          </label>
          <p className="hint">シートの今の値: {lay.summary.value || '(空)'}({lay.summary.row}行目)</p>
          {current && suggest && current !== suggest && (
            <p className="warn">シートの今の値({current})と、勝ち数が多いチーム({suggest})が違います。書き込むと、選んでいるチームに変わります。</p>
          )}
          <button className="primary" disabled={busy || !chosen} onClick={writeToday}>本日の勝利チームをシートに書き込む</button>
        </section>
      )}

      {zoom && m?.preview && (
        <div className="lightbox" role="dialog" aria-modal="true" aria-label="スクショの拡大表示" onClick={() => setZoom(false)}>
          <button type="button" className="lightbox-close" autoFocus onClick={() => setZoom(false)}>閉じる</button>
          <img src={m.preview} alt={`${cur + 1}枚目のスクショ(拡大)`} onClick={(e) => e.stopPropagation()} />
        </div>
      )}
    </main>
    </HelpCtx.Provider>
  );
}
