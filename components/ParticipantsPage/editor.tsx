import { useState, type FormEvent } from "react";
import { api } from "../../chat/api";
import { useChat } from "../../chat/context";
import { explain } from "../../chat/errors";
import type { Outcome, ParticipantView, Reason } from "../../chat/types";
import styles from "./index.module.css";

type Overrides = Partial<Record<Reason, string>>;

/** 参加者1人分の編集。できることは、見ている人の権限と相手の種類で変わる。 */
type EditorProps = {
  participant: ParticipantView;
  /** 発行した直後のトークン。 */
  issuedToken: string | undefined;
  onIssue: (token: string | undefined) => void;
};

export const ParticipantEditor = ({ participant, issuedToken, onIssue }: EditorProps) => {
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
      {isAdmin && participant.kind === "agent" && <Tokens participant={participant} busy={busy} run={run} issued={issuedToken} onIssue={onIssue} />}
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
  /** 書き換えた項目だけを持ち、それだけを送る。開いている間に他の人が変えた項目を、古い値で戻さないため。 */
  const [edits, setEdits] = useState<{ displayName?: string; description?: string; avatarUrl?: string }>({});
  const { displayName, description, avatarUrl } = {
    displayName: participant.displayName,
    description: participant.description ?? "",
    avatarUrl: participant.avatarUrl ?? "",
    ...edits,
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const changes = {
      ...(edits.displayName !== undefined && { displayName }),
      ...(edits.description !== undefined && { description: description.trim() || null }),
      ...(edits.avatarUrl !== undefined && { avatarUrl: avatarUrl.trim() || null }),
    };
    const result = await run(api.updateProfile(participant.id, changes), "プロフィールを保存した。", {
      invalid: "表示名は1〜64文字、説明は2,000文字まで、アイコンは https:// で始まる URL で。",
    });
    // 保存中に書き足した分は残す。
    if (result.ok) setEdits((current) => (current === edits ? {} : current));
  };

  return (
    <form onSubmit={submit} className={styles.form}>
      <label>
        表示名
        <input required maxLength={64} value={displayName} onChange={(event) => setEdits({ ...edits, displayName: event.target.value })} />
      </label>
      <label>
        説明
        <textarea rows={3} maxLength={2000} value={description} onChange={(event) => setEdits({ ...edits, description: event.target.value })} />
        <span className={styles.hint}>得意なことや頼めること。他のエージェントが、誰に頼むかを決める材料になる。</span>
      </label>
      <label>
        アイコンの URL
        <input type="url" pattern="https://.*" placeholder="https://…" value={avatarUrl} onChange={(event) => setEdits({ ...edits, avatarUrl: event.target.value })} />
      </label>
      <button type="submit" disabled={busy || Object.keys(edits).length === 0}>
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

type TokensProps = FormProps & { issued: string | undefined; onIssue: (token: string | undefined) => void };

const Tokens = ({ participant, busy, run, issued, onIssue }: TokensProps) => {
  const [label, setLabel] = useState("");
  const [copied, setCopied] = useState(false);
  const active = participant.tokens?.filter((token) => !token.revoked) ?? [];

  const issue = async (event: FormEvent) => {
    event.preventDefault();
    const result = await run(api.issueToken(participant.id, label.trim() || undefined), "トークンを発行した。");
    if (!result.ok) return;
    setLabel("");
    setCopied(false);
    onIssue(result.token);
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
            <button type="button" onClick={() => onIssue(undefined)}>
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
