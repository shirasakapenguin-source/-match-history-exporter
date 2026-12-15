// この文言を含むエラーは、そのまま画面に出す(自分で直せるもの)。それ以外は画面では定型文にして、詳細は折りたたみで見せる
const SHOWN_AS_IS = /合言葉|シートが見つかりません|許可されていません|ブロックが見つかりません|AI_API_KEY|設定を全部/;

const apiError = (message, shown, detail = message) => Object.assign(new Error(message), { userFacing: shown, detail });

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
  if (!json.ok) throw apiError(json.error, SHOWN_AS_IS.test(json.error));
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
