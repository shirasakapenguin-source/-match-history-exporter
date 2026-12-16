/**
 * スプラ リザルト → スプレッドシート用 GAS(ウェブアプリ)
 * セットアップは README.md を参照。
 * スクリプトプロパティ: TOKEN, AI_API_KEY, PROVIDER(claude|gemini), MODEL, ALLOWED_IDS
 */

// ---- シート上の位置(列は A=1, B=2 ...)。レイアウトが違うときはここだけ直す ----
const C = {
  labelCol: 2, // ブロック先頭行に「ステージ」と書いてある列(B列)
  stage: 3, winner: 5, minutes: 7, seconds: 9, // 先頭行の入力セル(C, E, G, I列)
  todayLabel: '本日の戦績', // A列にこの文字がある行が、1日の集計の先頭行
  todayWinner: 3, // その行の「勝利チーム」入力欄(C列)
  blockRows: 6, // 1試合ブロックの行数(ステージ行・項目名行・選手4人)
  firstPlayer: 2, // 選手1人目は先頭行の2行下。以降1人1行で4人
  left: { name: 1, weapon: 2, kills: 3, assists: 4, deaths: 6, paint: 7 }, // アルファ側(A〜G列)
  right: { name: 8, weapon: 9, kills: 10, assists: 11, deaths: 13, paint: 14 }, // ブラボー側(H〜N列)
};
// トドメ(E列・L列)は計算式なので書き込まない

const prop_ = (k) => PropertiesService.getScriptProperties().getProperty(k);
const json_ = (o) => ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);

function doGet() {
  return json_({ ok: true, data: 'alive' });
}

function doPost(e) {
  try {
    const req = JSON.parse(e.postData.contents);
    if (!prop_('TOKEN') || req.token !== prop_('TOKEN')) throw new Error('合言葉が違います');
    const fn = { layout: layout_, parse: parse_, write: write_, addBlocks: addBlocks_, setNames: setNames_, setTodayWinner: setTodayWinner_ }[req.action];
    if (!fn) throw new Error('不明な操作です: ' + req.action);
    return json_({ ok: true, data: fn(req) });
  } catch (err) {
    return json_({ ok: false, error: String(err.message || err) });
  }
}

function sheet_(req) {
  const ss = SpreadsheetApp.openByUrl(req.url);
  const allowed = (prop_('ALLOWED_IDS') || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (allowed.length && allowed.indexOf(ss.getId()) < 0) throw new Error('このスプレッドシートは許可されていません');
  const sh = ss.getSheetByName(req.sheetName);
  if (!sh) throw new Error('シートが見つかりません: ' + req.sheetName);
  return sh;
}

// プルダウンの選択肢を取り出す(範囲参照・リスト指定の両方に対応)
function options_(cell) {
  const rule = cell.getDataValidation();
  if (!rule) return [];
  const kind = rule.getCriteriaType(), v = rule.getCriteriaValues();
  if (kind === SpreadsheetApp.DataValidationCriteria.VALUE_IN_RANGE) return v[0].getValues().flat().filter(String);
  if (kind === SpreadsheetApp.DataValidationCriteria.VALUE_IN_LIST) return v[0];
  return [];
}

// シート内の試合ブロック(B列に「ステージ」がある行から始まる)を全部探す
function blocksOf_(sh) {
  const labels = sh.getRange(1, C.labelCol, sh.getLastRow(), 1).getValues().flat();
  const winners = sh.getRange(1, C.winner, labels.length, 1).getValues().flat();
  const blocks = [];
  labels.forEach((v, i) => {
    if (v !== 'ステージ') return;
    const r = i + 1, top = r + C.firstPlayer;
    const col = (c) => sh.getRange(top, c, 4, 1).getValues().flat();
    blocks.push({
      row: r,
      winner: winners[i],
      filled: col(C.left.kills).concat(col(C.right.kills)).some((x) => x !== ''),
      alpha: col(C.left.name),
      bravo: col(C.right.name),
    });
  });
  return blocks;
}

// 試合ブロック一覧と、ステージ・ブキの候補を返す
function layout_(req) {
  const sh = sheet_(req);
  const blocks = blocksOf_(sh);
  if (!blocks.length) throw new Error('試合ブロックが見つかりません(B列に「ステージ」がある行が必要です)');
  const first = blocks[0];
  return {
    blocks: blocks,
    stages: options_(sh.getRange(first.row, C.stage)),
    weapons: options_(sh.getRange(first.row + C.firstPlayer, C.left.weapon)),
    summary: summaryOf_(sh),
  };
}

function prompt_(stages, weapons) {
  return [
    'これはSplatoon 3のバトル結果画面のスクリーンショットです。上段がWIN側、下段がLOSE側で、各4人が上から順に並んでいます。',
    '各行は 二つ名(小さい文字) / プレイヤー名 / 塗りポイント(例 1106p) / 3つの数字 です。',
    '3つの数字は左から キル・デス・スペシャル使用数 で、キルの横の <> 内がアシスト数です。キルは画面に表示された数字をそのまま(アシストを含めたまま)返してください。',
    '画面下の「ルール名 日付 時刻 m:ss」のような行の最後の m:ss は試合時間(分:秒)です。',
    'JSONだけを返してください。形式:',
    '{"stage":string|null,"minutes":number|null,"seconds":number|null,"players":[{"group":"WIN"|"LOSE","title":string,"name":string,"weapon":string|null,"paint":number|null,"kills":number|null,"assists":number,"deaths":number|null}]}',
    'playersは画面の上から順に8件。<>が無ければassistsは0。読み取れない値はnull。',
    stages.length ? 'stageは次の候補から最も近いものを選ぶ: ' + stages.join(' / ') : '',
    weapons.length ? 'weaponは、二つ名に含まれるブキ名やアイコンから確信できる場合だけ次の候補から選ぶ。自信がなければnull: ' + weapons.join(' / ') : '',
  ].filter(Boolean).join('\n');
}

function claude_(key, text, req) {
  const res = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
    method: 'post',
    contentType: 'application/json',
    muteHttpExceptions: true,
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    payload: JSON.stringify({
      model: prop_('MODEL') || 'claude-sonnet-5-5',
      max_tokens: 2000,
      messages: [{ role: 'user', content: [
        { type: 'image', source: { type: 'base64', media_type: req.mimeType, data: req.image } },
        { type: 'text', text: text },
      ] }],
    }),
  });
  if (res.getResponseCode() !== 200) throw new Error('AI APIエラー: ' + res.getContentText().slice(0, 300));
  return JSON.parse(res.getContentText()).content.map((c) => c.text || '').join('');
}

function gemini_(key, text, req) {
  const model = prop_('MODEL') || 'gemini-2.5-flash';
  const res = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent', {
    method: 'post',
    contentType: 'application/json',
    muteHttpExceptions: true,
    headers: { 'x-goog-api-key': key },
    payload: JSON.stringify({
      contents: [{ parts: [{ inline_data: { mime_type: req.mimeType, data: req.image } }, { text: text }] }],
      generationConfig: { responseMimeType: 'application/json' },
    }),
  });
  if (res.getResponseCode() !== 200) throw new Error('AI APIエラー: ' + res.getContentText().slice(0, 300));
  return JSON.parse(res.getContentText()).candidates[0].content.parts.map((p) => p.text || '').join('');
}

// スクショ → 8人分のデータ(JSON)
function parse_(req) {
  const key = prop_('AI_API_KEY');
  if (!key) throw new Error('AI_API_KEY が未設定です');
  const text = prompt_(req.stages || [], req.weapons || []);
  const out = prop_('PROVIDER') === 'gemini' ? gemini_(key, text, req) : claude_(key, text, req);
  const m = out.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('AIの返答を読み取れませんでした: ' + out.slice(0, 200));
  return JSON.parse(m[0]);
}

// 確認済みの結果をブロックに書き込む
function write_(req) {
  const sh = sheet_(req), r = Number(req.row), m = req.match;
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const put = (row, col, v) => {
      if (v === null || v === undefined || v === '') return;
      const cell = sh.getRange(row, col);
      try {
        cell.setValue(v);
      } catch (e) {
        // 保護されたセルなどで失敗したとき、どのセルかを画面に伝える
        throw new Error('セル ' + cell.getA1Notation() + ' に書き込めません: ' + e.message);
      }
    };
    put(r, C.stage, m.stage);
    put(r, C.winner, m.winner);
    put(r, C.minutes, m.minutes);
    put(r, C.seconds, m.seconds);
    [[C.left, m.alpha], [C.right, m.bravo]].forEach(function (pair) {
      pair[1].forEach(function (p, i) {
        const row = r + C.firstPlayer + i;
        put(row, pair[0].weapon, p.weapon);
        put(row, pair[0].kills, p.kills);
        put(row, pair[0].assists, p.assists);
        put(row, pair[0].deaths, p.deaths);
        put(row, pair[0].paint, p.paint);
      });
    });
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
  return { row: r };
}

// ---- 試合ブロックを末尾に追加する ----
// 1) 最後のブロックの直下に行を挿入する(「本日の戦績」は下にずれる)
// 2) 最後のブロックをコピーして、入力セルだけ空にする(数式・書式・プルダウンは引き継ぐ)
// 3) 「本日の戦績」の数式を、新しいブロックの分だけ延ばす
function addBlocks_(req) {
  const k = Number(req.count);
  if (!(k >= 1 && k <= 20)) throw new Error('追加する試合数が不正です(1〜20)');
  const sh = sheet_(req);
  const H = C.blockRows;
  const warnings = [];
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const blocks = blocksOf_(sh);
    if (!blocks.length) throw new Error('試合ブロックが見つかりません');
    const last = blocks[blocks.length - 1].row;
    const end = last + H - 1;
    const cols = sh.getLastColumn();
    sh.insertRowsAfter(end, H * k);
    for (let i = 0; i < k; i++) {
      const top = end + 1 + H * i;
      sh.getRange(last, 1, H, cols).copyTo(sh.getRange(top, 1, H, cols));
      [C.stage, C.winner, C.minutes, C.seconds].forEach((c) => sh.getRange(top, c).clearContent());
      [C.left, C.right].forEach((side) => {
        [side.weapon, side.kills, side.assists, side.deaths, side.paint].forEach((c) => {
          sh.getRange(top + C.firstPlayer, c, 4, 1).clearContent();
        });
      });
    }
    // 「本日の戦績」(ずれた後の位置)の数式を延ばす。延ばせなかった数式は警告として返す
    const first = end + H * k + 1;
    const n = sh.getLastRow() - first + 1;
    if (n > 0) {
      sh.getRange(first, 1, n, cols).getFormulas().forEach((rowF, ri) => {
        rowF.forEach((f, ci) => {
          if (!f) return;
          const g = extend_(f, last, end, k);
          const cell = sh.getRange(first + ri, 1 + ci);
          if (g !== f) cell.setFormula(g);
          else if (touches_(f, last, end)) warnings.push(cell.getA1Notation() + ' ' + f);
        });
      });
    }
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
  const out = layout_(req);
  out.warnings = warnings;
  return out;
}

// 集計の数式を延ばす。対応しているのは次の2つの形
//  (1) 範囲の終わりが最後のブロックの最終行  例: E1:E54 → E1:E60
//  (2) 1ブロックずつ足している式            例: C3+C9+…+C51 → …+C51+C57
function extend_(f, last, end, k) {
  const H = C.blockRows, add = H * k;
  let g = f.replace(new RegExp('(:\\$?[A-Z]{1,3}\\$?)' + end + '(?![0-9])', 'g'), function (m, a) {
    return a + (end + add);
  });
  g = g.replace(/\$?[A-Z]{1,3}\$?\d+(?:\+\$?[A-Z]{1,3}\$?\d+)+/g, function (chain) {
    const t = chain.split('+').map(function (s) { return s.match(/^(\$?[A-Z]{1,3}\$?)(\d+)$/); });
    const col = t[0][1];
    const rows = t.map(function (x) { return Number(x[2]); });
    const lastRow = rows[rows.length - 1];
    const steady = t.every(function (x, i) { return x[1] === col && (i === 0 || rows[i] - rows[i - 1] === H); });
    if (!steady || lastRow < last || lastRow > end) return chain;
    let out = chain;
    for (let i = 1; i <= k; i++) out += '+' + col + (lastRow + H * i);
    return out;
  });
  return g;
}

// 最後のブロックのセルを参照しているか(延ばせなかった数式の警告用)
function touches_(f, last, end) {
  const re = /\$?[A-Z]{1,3}\$?(\d+)/g;
  let m;
  while ((m = re.exec(f))) {
    const r = Number(m[1]);
    if (r >= last && r <= end) return true;
  }
  return false;
}

// シートの名前欄(最初のブロック)の、空のセルにだけ名前を書き込む。値や数式が入っているセルは変えない
function setNames_(req) {
  const sh = sheet_(req);
  const skipped = [];
  let written = 0;
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const first = blocksOf_(sh)[0];
    if (!first) throw new Error('試合ブロックが見つかりません(B列に「ステージ」がある行が必要です)');
    const top = first.row + C.firstPlayer;
    [[C.left.name, req.alpha], [C.right.name, req.bravo]].forEach(function (pair) {
      (pair[1] || []).forEach(function (name, i) {
        if (!name) return;
        const cell = sh.getRange(top + i, pair[0]);
        if (cell.getFormula() !== '' || cell.getValue() !== '') {
          skipped.push(cell.getA1Notation());
          return;
        }
        try {
          cell.setValue(name);
          written += 1;
        } catch (e) {
          throw new Error('セル ' + cell.getA1Notation() + ' に書き込めません: ' + e.message);
        }
      });
    });
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
  const out = layout_(req);
  out.written = written;
  out.skipped = skipped;
  return out;
}

// 「本日の戦績」の行(A列に「本日の戦績」とある行)と、その勝利チーム欄の今の値・選択肢を返す。なければ null
function summaryOf_(sh) {
  const col = sh.getRange(1, 1, sh.getLastRow(), 1).getValues().flat();
  const i = col.indexOf(C.todayLabel);
  if (i < 0) return null;
  const cell = sh.getRange(i + 1, C.todayWinner);
  return { row: i + 1, value: cell.getValue(), options: options_(cell) };
}

// 「本日の戦績」の勝利チーム欄に書き込む。選択肢にない値や、欄に数式があるときは書き込まない
function setTodayWinner_(req) {
  const sh = sheet_(req);
  const win = String(req.winner || '');
  if (!win) throw new Error('勝利チームが選ばれていません');
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sum = summaryOf_(sh);
    if (!sum) throw new Error('「本日の戦績」の行が見つかりません(A列に「本日の戦績」と書かれた行が必要です)');
    if (sum.options.length && sum.options.indexOf(win) < 0) {
      throw new Error('「' + win + '」は、本日の戦績の勝利チーム欄の選択肢にありません: ' + sum.options.join(' / '));
    }
    const cell = sh.getRange(sum.row, C.todayWinner);
    if (cell.getFormula() !== '') throw new Error('本日の戦績の勝利チーム欄(' + cell.getA1Notation() + ')に数式が入っているため、書き込めません');
    try {
      cell.setValue(win);
    } catch (e) {
      throw new Error('セル ' + cell.getA1Notation() + ' に書き込めません: ' + e.message);
    }
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
  return layout_(req);
}
