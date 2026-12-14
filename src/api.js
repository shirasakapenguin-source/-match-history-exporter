// GAS ウェブアプリを呼ぶ。Content-Type を text/plain にするとCORSのプリフライトが走らない
export async function call(cfg, action, extra = {}) {
  if (!cfg.gas || !cfg.token || !cfg.url || !cfg.sheet) throw new Error('設定を全部入力してください');
  const res = await fetch(cfg.gas, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ action, token: cfg.token, url: cfg.url, sheetName: cfg.sheet, ...extra }),
  });
  const json = await res.json();
  if (!json.ok) throw new Error(json.error);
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
