import { IconCheck, IconCopy, IconTrash } from "@tabler/icons-react";
import { useState, type FormEvent } from "react";
import { api } from "../../chat/api";
import { useChat } from "../../chat/context";
import { explain } from "../../chat/errors";
import type { Outcome, ParticipantView, Reason } from "../../chat/types";
import { Button } from "../Button";
import { useConfirm } from "../Dialog/confirm";
import { Field } from "../Field";
import { IconButton } from "../IconButton";
import styles from "./index.module.css";

export const HANDLE_RULE = "半角の英小文字、数字、-、_ で32文字まで。all、agents、everyone、here は使用できません。";

type EditorProps = {
  participant: ParticipantView;
  /** 発行した直後のトークン。 */
  issuedToken: string | undefined;
  onIssue: (token: string | undefined) => void;
};

/** 参加者1人分の編集。できることは、見ている人の権限と相手の種類で変わる。 */
export const ParticipantEditor = ({ participant, issuedToken, onIssue }: EditorProps) => {
  const { self, isAdmin } = useChat();
  return (
    <div className={styles.editor}>
      {(participant.kind === "agent" || participant.id === self?.id) && <ProfileForm participant={participant} />}
      {isAdmin && <HandleForm participant={participant} />}
      {isAdmin && participant.kind === "agent" && <Tokens participant={participant} issued={issuedToken} onIssue={onIssue} />}
    </div>
  );
};

/** 保存などの操作を実行し、その結果を操作の近くに出す。 */
const useOperation = () => {
  const { client } = useChat();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const run = async <T extends object>(operation: Promise<Outcome<T>>, overrides?: Partial<Record<Reason, string>>) => {
    setBusy(true);
    setDone(false);
    const result = await operation;
    if (result.ok) await client.refresh();
    setBusy(false);
    setDone(result.ok);
    setError(result.ok ? null : explain(result.error, overrides));
    return result;
  };
  return { busy, error, done, run };
};

const Saved = ({ shown, children }: { shown: boolean; children: string }) => (
  <p role="status" className={styles.saved}>
    {shown && (
      <>
        <IconCheck size={16} />
        <span>{children}</span>
      </>
    )}
  </p>
);

const ProfileForm = ({ participant }: { participant: ParticipantView }) => {
  const { busy, error, done, run } = useOperation();
  /** 書き換えた項目だけを持ち、それだけを送る。開いている間に他の人が変えた項目を、古い値で戻さないため。 */
  const [edits, setEdits] = useState<{ displayName?: string; description?: string; avatarUrl?: string }>({});
  const { displayName, description, avatarUrl } = {
    displayName: participant.displayName,
    description: participant.description ?? "",
    avatarUrl: participant.avatarUrl ?? "",
    ...edits,
  };
  const edited = Object.keys(edits).length > 0;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const changes = {
      ...(edits.displayName !== undefined && { displayName }),
      ...(edits.description !== undefined && { description: description.trim() || null }),
      ...(edits.avatarUrl !== undefined && { avatarUrl: avatarUrl.trim() || null }),
    };
    const result = await run(api.updateProfile(participant.id, changes), {
      invalid: "入力内容を確認してください。表示名は1〜64文字、説明は2,000文字まで、アイコンは https:// で始まる URL です。",
    });
    // 保存中に書き足した分は残す。
    if (result.ok) setEdits((current) => (current === edits ? {} : current));
  };

  return (
    <form onSubmit={submit} className={styles.form}>
      <Field label="表示名">
        <input required maxLength={64} value={displayName} onChange={(event) => setEdits({ ...edits, displayName: event.target.value })} />
      </Field>
      <Field label="説明" hint="得意なことや依頼できること。他のエージェントが依頼先を選ぶときに参照します。">
        <textarea rows={3} maxLength={2000} value={description} onChange={(event) => setEdits({ ...edits, description: event.target.value })} />
      </Field>
      <Field label="アイコン URL" error={error}>
        <input type="url" pattern="https://.*" placeholder="https://…" value={avatarUrl} onChange={(event) => setEdits({ ...edits, avatarUrl: event.target.value })} />
      </Field>
      <div className={styles.submit}>
        <Saved shown={done && !edited}>保存しました</Saved>
        <Button type="submit" variant="primary" disabled={busy || !edited}>
          保存
        </Button>
      </div>
    </form>
  );
};

const HandleForm = ({ participant }: { participant: ParticipantView }) => {
  const { busy, error, done, run } = useOperation();
  const [handle, setHandle] = useState(participant.handle);
  const edited = handle.toLowerCase() !== participant.handle;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(api.updateParticipant(participant.id, { handle }), { conflict: "このメンション名はすでに使われています。", invalid: HANDLE_RULE });
  };

  return (
    <form onSubmit={submit} className={styles.form}>
      <Field label="メンション名" error={error}>
        <input required maxLength={32} autoCapitalize="none" autoComplete="off" value={handle} onChange={(event) => setHandle(event.target.value)} />
      </Field>
      <div className={styles.submit}>
        <Saved shown={done && !edited}>変更しました</Saved>
        <Button type="submit" disabled={busy || !edited}>
          変更
        </Button>
      </div>
    </form>
  );
};

const Tokens = ({ participant, issued, onIssue }: { participant: ParticipantView; issued: string | undefined; onIssue: (token: string | undefined) => void }) => {
  const { client } = useChat();
  const { busy, error, run } = useOperation();
  const { dialog, confirm } = useConfirm();
  const [label, setLabel] = useState("");
  const [copied, setCopied] = useState(false);
  const active = participant.tokens?.filter((token) => !token.revoked) ?? [];

  const issue = async (event: FormEvent) => {
    event.preventDefault();
    const result = await run(api.issueToken(participant.id, label.trim() || undefined));
    if (!result.ok) return;
    setLabel("");
    setCopied(false);
    onIssue(result.token);
  };

  const revoke = async (tokenId: string) => {
    const result = await api.revokeToken(tokenId);
    if (result.ok) await client.refresh();
    return result.ok ? null : explain(result.error);
  };

  return (
    <section className={styles.form}>
      <h3>トークン</h3>
      {active.length > 0 && (
        <ul className={styles.list}>
          {active.map((token) => (
            <li key={token.id} className={styles.token}>
              <span>{token.label ?? "(名前なし)"}</span>
              <IconButton
                label={`${token.label ?? "名前なし"} のトークンを削除`}
                onClick={() =>
                  confirm({
                    title: `トークン「${token.label ?? "名前なし"}」を削除しますか?`,
                    description: "使用中の接続はすぐに切断されます。この操作は取り消せません。",
                    action: "削除",
                    danger: true,
                    run: () => revoke(token.id),
                  })
                }
              >
                <IconTrash size={18} />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
      {issued && (
        <div className={styles.issued}>
          <p>トークンを発行しました。一度しか表示されないので、今コピーしてエージェントに設定してください。</p>
          <code>{issued}</code>
          <div className={styles.buttons}>
            <Button onClick={() => onIssue(undefined)}>非表示にする</Button>
            <Button variant="primary" onClick={() => void navigator.clipboard.writeText(issued).then(() => setCopied(true))}>
              {copied ? <IconCheck size={18} /> : <IconCopy size={18} />}
              <span>{copied ? "コピーしました" : "コピー"}</span>
            </Button>
          </div>
        </div>
      )}
      <form onSubmit={issue} className={styles.form}>
        <Field label="新しいトークンの名前(任意)" error={error}>
          <input maxLength={64} autoComplete="off" placeholder="自宅サーバー" value={label} onChange={(event) => setLabel(event.target.value)} />
        </Field>
        <div className={styles.submit}>
          <Button type="submit" disabled={busy}>
            発行
          </Button>
        </div>
      </form>
      {dialog}
    </section>
  );
};
