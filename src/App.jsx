import { useState } from 'react';
import { call, toBase64 } from './api.js';

// GASのURL
const GAS_URL = 'https://script.google.com/macros/s/AKfycbx-c2hqHPVB3fqW1ibeF1cf93nU5gXVYAbqS5IG9kftlXvAta7ajFDSXc8gzeQ1vyeNPQ/exec';

// 0=左側(A〜G列) 1=右側(H〜N列)。シートの「勝利チーム」欄と同じ表記にする
const TEAMS = ['アルファ', 'ブラボー'];
const BLOCK_ROWS = 6; // 1試合ブロックの行数(GASの blockRows と同じ)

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

const Select = ({ value, options, onChange, blank = '未選択' }) => (
  <select value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
    <option value="">{blank}</option>
    {[...new Set([value, ...options].filter(Boolean))].map((o) => (
      <option key={o} value={o}>{o}</option>
    ))}
  </select>
);

const Num = ({ label, value, onChange }) => (
  <label className="num">
    {label}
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
  const [ms, setMs] = useState(null); // 読み取り結果。スクショ1枚=1試合
  const [cur, setCur] = useState(0); // 確認画面で開いている試合
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const names = lay?.blocks[0]; // 名前欄はどのブロックも同じ(=A$3 など)
  const m = ms?.[cur];
  const setM = (next) => setMs(ms.map((x, i) => (i === cur ? next : x)));

  const run = async (label, fn) => {
    setBusy(true);
    if (label) setMsg(label + '…');
    try { setMsg((await fn()) || ''); } catch (e) { setMsg('エラー: ' + e.message); }
    setBusy(false);
  };
  const pick = (d) => {
    setLay(d);
    setRow(d.blocks.find((b) => !b.filled)?.row ?? 'end');
  };

  const loadSheet = () => run('シートを読み込み中', async () => {
    save('cfg', cfg);
    const d = await call(cfg, 'layout');
    pick(d);
    return `${d.blocks.length}試合分のブロックを読み込みました`;
  });

  const readImages = () => run('', async () => {
    const out = [];
    for (let i = 0; i < files.length; i++) {
      setMsg(`${i + 1}/${files.length}枚目を読み取り中(10〜30秒ほど)…`);
      try {
        // AIに送る縮小済みのJPEGを、そのまま確認画面のプレビューにも使う
        const image = await toBase64(files[i]);
        const d = await call(cfg, 'parse', { image, mimeType: 'image/jpeg', stages: lay.stages, weapons: lay.weapons });
        out.push({ ...toMatch(d, names), preview: 'data:image/jpeg;base64,' + image });
      } catch (e) {
        throw new Error(`${i + 1}枚目: ${e.message}`);
      }
    }
    setMs(out);
    setCur(0);
    return `${out.length}試合分を読み取りました。内容を確認して、違うところを直してください`;
  });

  const setWinner = (winner) => setM({ ...m, winner, players: assign(m.players, winner, names) });
  const setP = (i, patch) => setM({ ...m, players: m.players.map((p, j) => (j === i ? { ...p, ...patch } : p)) });

  const problems = ms ? ms.flatMap((x, i) => problemsOf(x).map((t) => `${i + 1}試合目: ${t}`)) : [];

  const write = () => run('', async () => {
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
      l = await call(cfg, 'addBlocks', { count: need });
      warnings = l.warnings;
    }
    for (let i = 0; i < ms.length; i++) {
      setMsg(`${i + 1}/${ms.length}試合目を書き込み中…`);
      await call(cfg, 'write', { row: l.blocks[start + i].row, match: toPayload(ms[i], names) });
    }
    const alias = load('alias', {});
    ms.forEach((x) => x.players.forEach((p) => { if (p.who && p.name) alias[p.name] = p.who; }));
    save('alias', alias);
    pick(await call(cfg, 'layout'));
    setMs(null);
    setFiles([]);
    return `${ms.length}試合分を書き込みました` +
      (warnings.length ? '\n\n自動で更新できなかった数式があります。手で確認してください:\n' + warnings.join('\n') : '');
  });

  return (
    <main>
      <h1>リザルト → スプレッドシート</h1>

      <details open={!lay}>
        <summary>設定</summary>
        {[['token', '合言葉'], ['url', 'スプレッドシートのURL'], ['sheet', 'シート名(例: 第1回)']].map(([k, label]) => (
          <label key={k} className="field">
            {label}
            <input type={k === 'token' ? 'password' : 'text'} value={cfg[k]} onChange={(e) => setCfg({ ...cfg, [k]: e.target.value })} />
          </label>
        ))}
        <button disabled={busy} onClick={loadSheet}>シートを読み込む</button>
      </details>

      {lay && (
        <section>
          <label className="field">
            書き込みを始める試合
            <select value={row ?? ''} onChange={(e) => setRow(e.target.value === 'end' ? 'end' : Number(e.target.value))}>
              {lay.blocks.map((b, i) => (
                <option key={b.row} value={b.row}>{i + 1}試合目({b.row}行目〜){b.filled ? ' 入力済み' : ' 空き'}</option>
              ))}
              <option value="end">末尾に新しく追加</option>
            </select>
          </label>
          <label className="field">
            リザルトのスクショ(複数選べます。1枚が1試合分)
            <input type="file" accept="image/*" multiple onChange={(e) => { setFiles([...e.target.files]); setMs(null); }} />
          </label>
          <button disabled={busy || !files.length} onClick={readImages}>
            {files.length ? `${files.length}枚を読み取る` : '読み取る'}
          </button>
        </section>
      )}

      {msg && <p className="msg" role="status">{msg}</p>}

      {m && names && (
        <section>
          <h2>確認と修正</h2>
          {ms.length > 1 && (
            <div className="tabs">
              {ms.map((_, i) => (
                <button key={i} aria-pressed={i === cur} onClick={() => setCur(i)}>{i + 1}試合目</button>
              ))}
            </div>
          )}
          {m.preview && <img className="preview" src={m.preview} alt={`${cur + 1}枚目のスクショ`} />}

          <div className="meta">
            <label>
              ステージ
              <Select value={m.stage} options={lay.stages} onChange={(v) => setM({ ...m, stage: v })} />
            </label>
            <label>
              勝利チーム
              <select value={m.winner} onChange={(e) => setWinner(e.target.value)}>
                {TEAMS.map((t) => <option key={t}>{t}</option>)}
              </select>
            </label>
            <Num label="試合時間(分)" value={m.minutes} onChange={(v) => setM({ ...m, minutes: v })} />
            <Num label="試合時間(秒)" value={m.seconds} onChange={(v) => setM({ ...m, seconds: v })} />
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
                      メンバー
                      <Select value={p.who} options={[names.alpha, names.bravo][t].filter(Boolean)} onChange={(v) => setP(i, { who: v })} />
                    </label>
                    <label>
                      ブキ
                      <Select value={p.weapon} options={lay.weapons} blank="未入力" onChange={(v) => setP(i, { weapon: v })} />
                    </label>
                  </div>
                  <div className="nums">
                    <Num label="キル" value={p.kills} onChange={(v) => setP(i, { kills: v })} />
                    <Num label="アシスト" value={p.assists} onChange={(v) => setP(i, { assists: v })} />
                    <span className="num">トドメ<output>{(num(p.kills) ?? 0) - (num(p.assists) ?? 0)}</output></span>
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
          {problems.map((t) => <p className="warn" key={t}>{t}</p>)}
          <button className="primary" disabled={busy || problems.length > 0} onClick={write}>
            {ms.length}試合分をシートに書き込む
          </button>
        </section>
      )}
    </main>
  );
}
