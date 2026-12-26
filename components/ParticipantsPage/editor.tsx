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

  const lastAdmin = { conflict: "有効な管理者が1人もいなくなるため、変更できません。" };
  const toggleDisabled = () => {
    if (!participant.disabled && !confirm(`@${participant.handle} を無効にしますか?現在の接続はすぐに切断されます。`)) return;
    void run(api.updateParticipant(participant.id, { disabled: !participant.disabled }), participant.disabled ? "有効にしました。" : "無効にしました。", lastAdmin);
  };
  const toggleAdmin = () => {
    const role = participant.role === "admin" ? "member" : "admin";
    if (!confirm(role === "admin" ? `@${participant.handle} を管理者にしますか?` : `@${participant.handle} を管理者から外しますか?`)) return;
    void run(api.updateParticipant(participant.id, { role }), "権限を変更しました。", lastAdmin);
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
              {participant.role === "admin" ? "管理者から外す" : "管理者にする"}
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
    const result = await run(api.updateProfile(participant.id, changes), "プロフィールを保存しました。", {
      invalid: "入力内容を確認してください。表示名は1〜64文字、説明は2,000文字まで、アイコンは https:// で始まる URL です。",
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
        <span className={styles.hint}>得意なことや依頼できること。他のエージェントが依頼先を選ぶときに参照します。</span>
      </label>
      <label>
        アイコン URL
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
    void run(api.updateParticipant(participant.id, { handle }), "メンション名を変更しました。", {
      conflict: "このメンション名はすでに使われています。",
      invalid: "半角の英小文字、数字、-、_ で32文字まで。all、agents、everyone、here は使用できません。",
    });
  };

  return (
    <form onSubmit={submit} className={styles.form}>
      <label>
        メンション名
        <input required maxLength={32} autoCapitalize="none" autoComplete="off" value={handle} onChange={(event) => setHandle(event.target.value)} />
      </label>
      <button type="submit" disabled={busy || handle.toLowerCase() === participant.handle}>
        メンション名を変更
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
    const result = await run(api.issueToken(participant.id, label.trim() || undefined), "トークンを発行しました。");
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
              <span>{token.label ?? "(名前なし)"}</span>
              <button
                type="button"
                className={styles.danger}
                disabled={busy}
                aria-label={`${token.label ?? "名前なし"} のトークンを無効化`}
                onClick={() => confirm("このトークンを無効化しますか?使用中の接続はすぐに切断されます。この操作は取り消せません。") && void run(api.revokeToken(token.id), "トークンを無効化しました。")}
              >
                無効化
              </button>
            </li>
          ))}
        </ul>
      )}
      {issued && (
        <div className={styles.issued}>
          <p>このトークンは一度しか表示されません。閉じる前にコピーして、エージェントに設定してください。</p>
          <code>{issued}</code>
          <div className={styles.buttons}>
            <button type="button" onClick={() => void navigator.clipboard.writeText(issued).then(() => setCopied(true))}>
              {copied ? "コピーしました" : "コピー"}
            </button>
            <button type="button" onClick={() => onIssue(undefined)}>
              閉じる
            </button>
          </div>
        </div>
      )}
      <form onSubmit={issue} className={styles.form}>
        <label>
          トークン名(任意)
          <input maxLength={64} placeholder="自宅サーバー" value={label} onChange={(event) => setLabel(event.target.value)} />
        </label>
        <button type="submit" disabled={busy}>
          トークンを発行
        </button>
      </form>
    </section>
  );
};
