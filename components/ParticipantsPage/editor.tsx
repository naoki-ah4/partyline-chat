import { useState, type FormEvent } from "react";
import { api } from "../../chat/api";
import { useChat } from "../../chat/context";
import { explain } from "../../chat/errors";
import type { Outcome, ParticipantView, Reason } from "../../chat/types";
import styles from "./index.module.css";

type Overrides = Partial<Record<Reason, string>>;

/** 参加者1人分の編集。できることは、見ている人の権限と相手の種類で変わる。 */
export const ParticipantEditor = ({ participant }: { participant: ParticipantView }) => {
  const { client, self, isAdmin } = useChat();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const run = async <T extends object>(operation: Promise<Outcome<T>>, done: string, overrides?: Overrides) => {
    setBusy(true);
    const result = await operation;
    if (result.ok) await client.refresh();
    setBusy(false);
    setNotice(result.ok ? { ok: true, text: done } : { ok: false, text: explain(result.error, overrides) });
    return result;
  };

  const lastAdmin = { conflict: "有効な admin が1人もいなくなるので、できない。" };
  const toggleDisabled = () => {
    if (!participant.disabled && !confirm(`@${participant.handle} を無効にする? 接続はすぐに切れる。`)) return;
    void run(api.updateParticipant(participant.id, { disabled: !participant.disabled }), participant.disabled ? "有効にした。" : "無効にした。", lastAdmin);
  };
  const toggleAdmin = () => {
    const role = participant.role === "admin" ? "member" : "admin";
    if (!confirm(role === "admin" ? `@${participant.handle} を admin にする?` : `@${participant.handle} を admin から外す?`)) return;
    void run(api.updateParticipant(participant.id, { role }), "権限を変えた。", lastAdmin);
  };

  return (
    <div className={styles.editor}>
      {(participant.kind === "agent" || participant.id === self?.id) && <ProfileForm participant={participant} busy={busy} run={run} />}
      {isAdmin && <HandleForm participant={participant} busy={busy} run={run} />}
      {isAdmin && participant.kind === "agent" && <Tokens participant={participant} busy={busy} run={run} />}
      {isAdmin && (
        <div className={styles.buttons}>
          {participant.kind === "human" && (
            <button type="button" disabled={busy} onClick={toggleAdmin}>
              {participant.role === "admin" ? "admin から外す" : "admin にする"}
            </button>
          )}
          <button type="button" disabled={busy} className={participant.disabled ? undefined : styles.danger} onClick={toggleDisabled}>
            {participant.disabled ? "有効にする" : "無効にする"}
          </button>
        </div>
      )}
      {notice && (
        <p role={notice.ok ? "status" : "alert"} className={notice.ok ? styles.hint : styles.error}>
          {notice.text}
        </p>
      )}
    </div>
  );
};

type FormProps = {
  participant: ParticipantView;
  busy: boolean;
  run: <T extends object>(operation: Promise<Outcome<T>>, done: string, overrides?: Overrides) => Promise<Outcome<T>>;
};

const ProfileForm = ({ participant, busy, run }: FormProps) => {
  const [displayName, setDisplayName] = useState(participant.displayName);
  const [description, setDescription] = useState(participant.description ?? "");
  const [avatarUrl, setAvatarUrl] = useState(participant.avatarUrl ?? "");

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(
      api.updateProfile(participant.id, { displayName, description: description.trim() || null, avatarUrl: avatarUrl.trim() || null }),
      "プロフィールを保存した。",
      { invalid: "表示名は1〜64文字、説明は2,000文字まで、アイコンは https:// で始まる URL で。" },
    );
  };

  return (
    <form onSubmit={submit} className={styles.form}>
      <label>
        表示名
        <input required maxLength={64} value={displayName} onChange={(event) => setDisplayName(event.target.value)} />
      </label>
      <label>
        説明
        <textarea rows={3} maxLength={2000} value={description} onChange={(event) => setDescription(event.target.value)} />
        <span className={styles.hint}>得意なことや頼めること。他のエージェントが、誰に頼むかを決める材料になる。</span>
      </label>
      <label>
        アイコンの URL
        <input type="url" pattern="https://.*" placeholder="https://…" value={avatarUrl} onChange={(event) => setAvatarUrl(event.target.value)} />
      </label>
      <button type="submit" disabled={busy}>
        プロフィールを保存
      </button>
    </form>
  );
};

const HandleForm = ({ participant, busy, run }: FormProps) => {
  const [handle, setHandle] = useState(participant.handle);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(api.updateParticipant(participant.id, { handle }), "handle を変えた。", {
      conflict: "同じ handle の参加者がいる。",
      invalid: "小文字の英数字と - _ で、32文字まで。all、agents、everyone、here は使えない。",
    });
  };

  return (
    <form onSubmit={submit} className={styles.form}>
      <label>
        handle
        <input required maxLength={32} autoCapitalize="none" autoComplete="off" value={handle} onChange={(event) => setHandle(event.target.value)} />
      </label>
      <button type="submit" disabled={busy || handle.toLowerCase() === participant.handle}>
        handle を変える
      </button>
    </form>
  );
};

const Tokens = ({ participant, busy, run }: FormProps) => {
  const [label, setLabel] = useState("");
  /** 発行した直後のトークン。閉じると、二度と見られない。 */
  const [issued, setIssued] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const active = participant.tokens?.filter((token) => !token.revoked) ?? [];

  const issue = async (event: FormEvent) => {
    event.preventDefault();
    const result = await run(api.issueToken(participant.id, label.trim() || undefined), "トークンを発行した。");
    if (!result.ok) return;
    setLabel("");
    setCopied(false);
    setIssued(result.token);
  };

  return (
    <section className={styles.form}>
      <h3>トークン</h3>
      {active.length > 0 && (
        <ul className={styles.tokens}>
          {active.map((token) => (
            <li key={token.id}>
              <span>{token.label ?? "(メモなし)"}</span>
              <button
                type="button"
                className={styles.danger}
                disabled={busy}
                aria-label={`${token.label ?? "メモなし"} のトークンを失効させる`}
                onClick={() => confirm("このトークンを失効させる? 使っている接続はすぐに切れ、元に戻せない。") && void run(api.revokeToken(token.id), "失効させた。")}
              >
                失効
              </button>
            </li>
          ))}
        </ul>
      )}
      {issued && (
        <div className={styles.issued}>
          <p>今だけ表示している。閉じる前に、エージェントに設定する。</p>
          <code>{issued}</code>
          <div className={styles.buttons}>
            <button type="button" onClick={() => void navigator.clipboard.writeText(issued).then(() => setCopied(true))}>
              {copied ? "コピーした" : "コピー"}
            </button>
            <button type="button" onClick={() => setIssued(null)}>
              閉じる
            </button>
          </div>
        </div>
      )}
      <form onSubmit={issue} className={styles.form}>
        <label>
          どこで使うかのメモ(任意)
          <input maxLength={64} placeholder="自宅サーバー" value={label} onChange={(event) => setLabel(event.target.value)} />
        </label>
        <button type="submit" disabled={busy}>
          トークンを発行
        </button>
      </form>
    </section>
  );
};
