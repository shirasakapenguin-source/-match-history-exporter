// この文言を含むエラーは、そのまま画面に出す(自分で直せるもの)。それ以外は画面では定型文にして、詳細は折りたたみで見せる
const SHOWN_AS_IS = /合言葉|シートが見つかりません|許可されていません|ブロックが見つかりません|AI_API_KEY|設定を全部|本日の戦績|選択肢にありません|勝利チームが選ばれていません/;

// スプレッドシートを触る操作。ここで起きたエラーは、シート側の原因として扱う
const SHEET_ACTIONS = ['layout', 'write', 'addBlocks', 'setNames', 'setTodayWinner'];

const apiError = (message, shown, detail = message) => Object.assign(new Error(message), { userFacing: shown, detail });

// シート側のエラー文から、原因が分かる説明を作る(英語・日本語どちらの文面でも拾う)
function sheetReason(raw) {
  if (/protected|保護/i.test(raw)) return '保護(ロック)されているセルに書き込もうとしました。そのセルの保護を外すか、GASを動かしているアカウントに編集権限があるか確認してください。';
  if (/Lock timeout|obtain lock|ロックを取得|ロックのタイムアウト/i.test(raw)) return '別の書き込みが実行中でした。少し待ってから、もう一度お試しください。';
  if (/No item with the given ID/i.test(raw)) return 'スプレッドシートが見つからないか、アクセス権がありません。URLを確認して、GASを作ったGoogleアカウントがこのシートを編集できるかも確かめてください。';
  if (/permission|権限|authorization|承認|access denied|アクセスできません|アクセス権/i.test(raw)) return 'スプレッドシートへのアクセス権がありません。GASを作ったGoogleアカウントが、このシートを編集できるか確認してください。';
  if (/not found|見つかりません|存在しません|No item with the given ID|削除/i.test(raw)) return 'スプレッドシートまたはシートが見つかりません。URLとシート名を確認して、シートが削除されていないかも確かめてください。';
  if (/timed out|timeout|タイムアウト|too many times|多すぎ|quota|制限/i.test(raw)) return 'スプレッドシートの処理が混み合っているか、回数の制限に達しました。時間をおいて、もう一度お試しください。';
  return 'スプレッドシート側の原因の可能性があります。時間をおいて再度お試しください。直らないときは「エラーの詳細」を確認してください。';
}

// GAS側が「セル C3 に書き込めません: …」と返したときは、セルの場所も出す
export function sheetMessage(raw) {
  const m = raw.match(/^セル ([A-Z]+\d+) に書き込めません: ([\s\S]*)$/);
  return m
    ? `スプレッドシートのセル ${m[1]} に書き込めませんでした。${sheetReason(m[2])}`
    : `スプレッドシートの処理に失敗しました。${sheetReason(raw)}`;
}

// GAS ウェブアプリを呼ぶ。Content-Type を text/plain にするとCORSのプリフライトが走らない
export async function call(cfg, action, extra = {}) {
  if (!cfg.gas || !cfg.token || !cfg.url || !cfg.sheet) throw apiError('設定を全部入力してください', true);
  let json;
  try {
    const res = await fetch(cfg.gas, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action, token: cfg.token, url: cfg.url, sheetName: cfg.sheet, ...extra }),
    });
    json = await res.json();
  } catch (e) {
    throw apiError('通信に失敗しました。電波の状態を確認して、時間をおいて再度お試しください。', true, String(e));
  }
  if (!json.ok) {
    if (/不明な操作/.test(json.error)) throw apiError('GASが古いようです。最新の Code.gs を貼り付けて、新しいバージョンをデプロイしてください。', true, json.error);
    if (SHOWN_AS_IS.test(json.error)) throw apiError(json.error, true);
    if (SHEET_ACTIONS.includes(action)) throw apiError(sheetMessage(json.error), true, json.error);
    throw apiError(json.error, false); // AI側のエラー。画面では定型文にして、詳細だけ残す
  }
  return json.data;
}

// 文字が小さいので長辺2600pxまでは縮小しない。JPEGにして送信量だけ減らす
export async function toBase64(file, max = 2600) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.85).split(',')[1];
}
