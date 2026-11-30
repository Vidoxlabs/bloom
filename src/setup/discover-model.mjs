import { onDeviceModelBase } from '../models.mjs';

export function checkedDeviceModel({ baseURL, model }) {
  const endpoint = onDeviceModelBase(baseURL);
  if (typeof model !== 'string' || !/^[\w./:@+-]{1,200}$/.test(model) || /(?:^|[-:/])cloud(?:$|[-:/])/i.test(model)) {
    throw new Error('Choose an on-device model.');
  }
  return { baseURL: endpoint, model };
}

export async function detectDeviceModel({ bases, fetcher = fetch }) {
  const results = await Promise.allSettled(bases.filter(Boolean).map(async (value) => {
    const baseURL = onDeviceModelBase(value);
    const signal = AbortSignal.timeout(1200);
    const result = await fetcher(baseURL + '/models', { method: 'GET', redirect: 'error', signal });
    if (!result.ok || !result.body) return null;
    const reader = result.body.getReader();
    const chunks = [];
    let size = 0;
    try {
      for (;;) {
        const { value: chunk, done } = await reader.read();
        if (done) break;
        size += chunk.byteLength;
        if (size > 64 * 1024) return null;
        chunks.push(chunk);
      }
    } finally {
      void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    const models = JSON.parse(Buffer.concat(chunks).toString('utf8')).data;
    if (!Array.isArray(models)) return null;
    for (const entry of models) {
      try { return checkedDeviceModel({ baseURL, model: entry?.id }); }
      catch { /* Keep looking for a usable on-device model. */ }
    }
    return null;
  }));
  return results.find(result => result.status === 'fulfilled' && result.value)?.value ?? null;
}
