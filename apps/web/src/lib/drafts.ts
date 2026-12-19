export function readDraft<T>(key: string): T | undefined {
  try {
    const raw = localStorage.getItem(key) ?? sessionStorage.getItem(key);
    return raw ? JSON.parse(raw) as T : undefined;
  } catch { return undefined; }
}

export function writeDraft(key: string, value: unknown): string | null {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    sessionStorage.removeItem(key);
    return null;
  } catch { return "浏览器草稿存储失败，请保存后再离开页面。"; }
}

export function clearDraft(key: string) {
  try { localStorage.removeItem(key); sessionStorage.removeItem(key); } catch { /* The saved server value remains authoritative. */ }
}

export function savedDraft<T>(current: T, submitted: T, normalized: T): { value: T; dirty: boolean } {
  return sameDraft(current, submitted) ? { value: normalized, dirty: false } : { value: current, dirty: true };
}

export const sameDraft = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

export function readTextDraft(key: string): string {
  try { return localStorage.getItem(key) ?? sessionStorage.getItem(key) ?? ""; } catch { return ""; }
}

export function writeTextDraft(key: string, text: string): string | null {
  try { localStorage.setItem(key, text); sessionStorage.removeItem(key); return null; }
  catch { return "消息草稿暂时无法保存在浏览器，请勿在发送前关闭页面。"; }
}
