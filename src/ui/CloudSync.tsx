import { Cloud, CloudOff, Copy, Eye, EyeOff, RefreshCw, Sparkles } from "lucide-react";
import { useState } from "react";
import { generateSyncKey, setCloudSyncKey, syncWithCloud, useSyncStatus } from "../store/sync";
import { toast } from "./Toast";

function formatTime(ts: number) {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
}

export function CloudSync() {
  const sync = useSyncStatus();
  const [draft, setDraft] = useState(sync.key);
  const [reveal, setReveal] = useState(false);

  const enabled = sync.key.length >= 6;
  const busy = sync.phase === "syncing";

  const onEnable = async () => {
    const clean = draft.trim();
    if (clean.length < 6) {
      toast("同步口令至少需要 6 个字符", "warn");
      return;
    }
    setCloudSyncKey(clean);
    const r = await syncWithCloud();
    toast(r.message, r.ok ? "ok" : "warn");
  };

  const onGenerate = () => {
    const next = generateSyncKey();
    setDraft(next);
    setReveal(true);
  };

  const onCopy = async () => {
    const target = draft.trim() || sync.key;
    if (!target) return;
    try {
      await navigator.clipboard.writeText(target);
      toast("已复制同步口令", "ok");
    } catch {
      toast("复制失败，请手动选中复制", "warn");
    }
  };

  const onSyncNow = async () => {
    const r = await syncWithCloud();
    toast(r.message, r.ok ? "ok" : "warn");
  };

  const onDisable = () => {
    setCloudSyncKey("");
    setDraft("");
    toast("已关闭多设备云同步");
  };

  return (
    <div className="cloud-sync">
      <div className="cloud-sync-head">
        <h4 className="eyebrow">多设备云同步</h4>
        <span className={`cloud-sync-badge is-${enabled ? sync.phase : "off"}`}>
          {enabled ? <Cloud size={13} /> : <CloudOff size={13} />}
          {!enabled
            ? "未开启"
            : sync.phase === "syncing"
              ? "同步中…"
              : sync.phase === "error"
                ? "同步异常"
                : sync.lastSyncedAt
                  ? `已同步 ${formatTime(sync.lastSyncedAt)}`
                  : "已开启"}
        </span>
      </div>

      <p className="muted">
        在 Mac 和 iPhone 输入同一个同步口令（至少 6 位），背词进度会自动通过你的 Cloudflare 云端同步，无需注册账号。
      </p>

      <div className="cloud-sync-input-row">
        <input
          type={reveal ? "text" : "password"}
          className="cloud-sync-input"
          placeholder="输入自定义口令，或点右侧随机生成"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          disabled={busy}
          autoComplete="off"
          spellCheck={false}
        />
        <button type="button" className="btn btn-ghost cloud-sync-icon-btn" onClick={() => setReveal((v) => !v)} aria-label={reveal ? "隐藏口令" : "显示口令"} title={reveal ? "隐藏口令" : "显示口令"}>
          {reveal ? <EyeOff size={16} /> : <Eye size={16} />}
        </button>
        {draft.trim() && (
          <button type="button" className="btn btn-ghost cloud-sync-icon-btn" onClick={onCopy} aria-label="复制口令" title="复制口令">
            <Copy size={16} />
          </button>
        )}
      </div>

      <div className="cloud-sync-actions">
        {!enabled || draft.trim() !== sync.key ? (
          <>
            <button type="button" className="btn btn-primary" onClick={onEnable} disabled={busy}>
              <Cloud size={16} /> {enabled ? "更新口令并同步" : "开启云同步"}
            </button>
            <button type="button" className="btn btn-ghost" onClick={onGenerate} disabled={busy}>
              <Sparkles size={16} /> 随机生成口令
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn btn-primary" onClick={onSyncNow} disabled={busy}>
              <RefreshCw size={16} /> 立即同步
            </button>
            <button type="button" className="btn btn-ghost" onClick={onDisable} disabled={busy}>
              <CloudOff size={16} /> 关闭同步
            </button>
          </>
        )}
      </div>

      {sync.message && <p className={sync.phase === "error" ? "warn-text cloud-sync-msg" : "muted cloud-sync-msg"}>{sync.message}</p>}
    </div>
  );
}
