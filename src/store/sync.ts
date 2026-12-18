import { useSyncExternalStore } from "react";
import { exportBackup, importBackup, store, type Progress } from "./store";

const SYNC_KEY_STORAGE = "word-atlas:sync-key";
const SYNC_API = (import.meta.env.VITE_SYNC_API as string | undefined) || "https://word-atlas-sync.sagiri-self.workers.dev";

export type SyncPhase = "idle" | "syncing" | "ok" | "error";

export interface SyncState {
  key: string;
  phase: SyncPhase;
  lastSyncedAt: number | null;
  message: string;
}

function readSyncKey(): string {
  try {
    return (localStorage.getItem(SYNC_KEY_STORAGE) || "").trim();
  } catch {
    return "";
  }
}

function saveSyncKey(key: string) {
  try {
    const clean = key.trim();
    if (clean) localStorage.setItem(SYNC_KEY_STORAGE, clean);
    else localStorage.removeItem(SYNC_KEY_STORAGE);
  } catch {
    /* ignore storage failures */
  }
}

function calcProgressScore(p: Progress): { ts: number; size: number } {
  let ts = p.session ? (p.session.finished ?? p.session.started) : 0;
  let reps = 0;
  const cards = Object.values(p.cards);
  for (const c of cards) {
    const t = Math.max(c.seen, c.last ?? 0);
    if (t > ts) ts = t;
    reps += c.reps;
  }
  if (p.revlog?.length) {
    const lastRev = p.revlog[p.revlog.length - 1].at;
    if (lastRev > ts) ts = lastRev;
  }
  if (p.typing.length) {
    const lastType = p.typing[p.typing.length - 1].at;
    if (lastType > ts) ts = lastType;
  }
  let dayTotal = 0;
  for (const d of Object.values(p.days)) dayTotal += d.n + d.r + d.t;
  const size =
    cards.length +
    reps +
    p.bookmarks.length +
    (p.known?.length ?? 0) +
    (p.revlog?.length ?? 0) +
    p.typing.length +
    dayTotal;
  return { ts, size };
}

function isRemoteNewer(remote: { ts: number; size: number }, local: { ts: number; size: number }): boolean {
  if (remote.ts !== local.ts) return remote.ts > local.ts;
  return remote.size > local.size;
}

let syncState: SyncState = {
  key: typeof window !== "undefined" ? readSyncKey() : "",
  phase: "idle",
  lastSyncedAt: null,
  message: "",
};

const listeners = new Set<() => void>();
let applyingRemote = false;
let pushTimer: number | undefined;
let initialized = false;
let lastProgressRef: Progress | null = null;
let lastPullAt = 0;

function setSyncState(patch: Partial<SyncState>) {
  syncState = { ...syncState, ...patch };
  listeners.forEach((l) => l());
}

export function useSyncStatus(): SyncState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => syncState,
    () => syncState,
  );
}

export function generateSyncKey(): string {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  const buf = new Uint8Array(12);
  crypto.getRandomValues(buf);
  const raw = Array.from(buf, (b) => alphabet[b % alphabet.length]).join("");
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
}

export function setCloudSyncKey(nextKey: string) {
  const clean = nextKey.trim();
  saveSyncKey(clean);
  if (typeof window !== "undefined") window.clearTimeout(pushTimer);
  setSyncState({
    key: clean,
    phase: "idle",
    message: clean ? "" : "已关闭云同步",
  });
}

export async function pushToCloud(): Promise<{ ok: boolean; error?: string }> {
  const key = syncState.key;
  if (key.length < 6) return { ok: false, error: "同步口令至少需要 6 个字符" };

  setSyncState({ phase: "syncing", message: "正在上传进度…" });
  try {
    const backup = exportBackup();
    const score = calcProgressScore(store.get().progress);
    const updatedAt = Date.now();
    const res = await fetch(`${SYNC_API}/sync`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "X-Sync-Key": key,
      },
      body: JSON.stringify({
        updatedAt,
        scoreTs: score.ts,
        scoreSize: score.size,
        backup,
      }),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => null)) as { error?: string } | null;
      const msg = err?.error || `上传失败（HTTP ${res.status}）`;
      setSyncState({ phase: "error", message: msg });
      return { ok: false, error: msg };
    }
    setSyncState({ phase: "ok", lastSyncedAt: updatedAt, message: "已同步到云端" });
    return { ok: true };
  } catch {
    const msg = "网络连接失败，稍后会自动重试";
    setSyncState({ phase: "error", message: msg });
    return { ok: false, error: msg };
  }
}

export async function syncWithCloud(opts?: { forcePull?: boolean }): Promise<{ ok: boolean; action?: "pulled" | "pushed" | "uptodate"; message: string }> {
  const key = syncState.key;
  if (key.length < 6) return { ok: false, message: "同步口令至少需要 6 个字符" };

  lastPullAt = Date.now();
  setSyncState({ phase: "syncing", message: "正在检查云端进度…" });

  try {
    const res = await fetch(`${SYNC_API}/sync`, {
      method: "GET",
      headers: { "X-Sync-Key": key },
    });

    if (res.status === 404) {
      const pushed = await pushToCloud();
      return pushed.ok
        ? { ok: true, action: "pushed", message: "已将当前进度首次上传到云端" }
        : { ok: false, message: pushed.error || "上传失败" };
    }

    if (!res.ok) {
      const err = (await res.json().catch(() => null)) as { error?: string } | null;
      const msg = err?.error || `同步失败（HTTP ${res.status}）`;
      setSyncState({ phase: "error", message: msg });
      return { ok: false, message: msg };
    }

    const remote = (await res.json()) as {
      updatedAt?: number;
      scoreTs?: number;
      scoreSize?: number;
      backup?: string;
    };

    if (!remote.backup || typeof remote.backup !== "string") {
      const pushed = await pushToCloud();
      return pushed.ok
        ? { ok: true, action: "pushed", message: "已更新云端进度" }
        : { ok: false, message: pushed.error || "上传失败" };
    }

    const localScore = calcProgressScore(store.get().progress);
    const remoteScore = { ts: remote.scoreTs ?? 0, size: remote.scoreSize ?? 0 };

    if (opts?.forcePull || isRemoteNewer(remoteScore, localScore)) {
      applyingRemote = true;
      try {
        const result = importBackup(remote.backup);
        if (!result.ok) {
          setSyncState({ phase: "error", message: result.error });
          return { ok: false, message: result.error };
        }
        lastProgressRef = store.get().progress;
        const ts = Date.now();
        setSyncState({ phase: "ok", lastSyncedAt: ts, message: `已从云端恢复 ${result.cards} 个词的进度` });
        return { ok: true, action: "pulled", message: `已从云端同步 ${result.cards} 个词的进度` };
      } finally {
        applyingRemote = false;
      }
    }

    if (isRemoteNewer(localScore, remoteScore)) {
      const pushed = await pushToCloud();
      return pushed.ok
        ? { ok: true, action: "pushed", message: "已将本地最新进度上传到云端" }
        : { ok: false, message: pushed.error || "上传失败" };
    }

    const ts = Date.now();
    setSyncState({ phase: "ok", lastSyncedAt: ts, message: "已是最新进度" });
    return { ok: true, action: "uptodate", message: "本地与云端已是最新进度" };
  } catch {
    const msg = "无法连接云端同步服务";
    setSyncState({ phase: "error", message: msg });
    return { ok: false, message: msg };
  }
}

export function initCloudSync() {
  if (initialized || typeof window === "undefined") return;
  initialized = true;
  lastProgressRef = store.get().progress;

  // 本地学习进度变动后，防抖自动上传
  store.subscribe(() => {
    const cur = store.get().progress;
    if (cur === lastProgressRef) return;
    lastProgressRef = cur;
    if (applyingRemote || syncState.key.length < 6) return;
    window.clearTimeout(pushTimer);
    pushTimer = window.setTimeout(() => {
      void pushToCloud();
    }, 2500);
  });

  // 切回前台时自动拉取云端最新进度（防频繁请求，间隔 >= 15 秒）
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && syncState.key.length >= 6 && Date.now() - lastPullAt > 15_000) {
      void syncWithCloud();
    }
  });
}
