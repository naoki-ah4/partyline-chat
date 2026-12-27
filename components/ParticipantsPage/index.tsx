import { IconBan, IconCheck, IconMessage, IconPencil, IconPlus, IconShield, IconShieldOff } from "@tabler/icons-react";
import { useState, type FormEvent } from "react";
import { api } from "../../chat/api";
import { useChat, usePath } from "../../chat/context";
import { explain } from "../../chat/errors";
import type { ParticipantView } from "../../chat/types";
import { ActionMenu, type Action } from "../ActionMenu";
import { Button } from "../Button";
import { Dialog } from "../Dialog";
import { useConfirm } from "../Dialog/confirm";
import { Field } from "../Field";
import { IconButton } from "../IconButton";
import { PageHeader } from "../PageHeader";
import { Person } from "../Person";
import { useOpenDm } from "../useOpenDm";
import { HANDLE_RULE, ParticipantEditor } from "./editor";
import styles from "./index.module.css";

/** 参加者の一覧。admin はここでエージェントを作り、トークンを発行する。それ以外の人は、自分のプロフィールだけを変えられる。 */
export const ParticipantsPage = () => {
  usePath("/participants");
  const { client, state, self, isAdmin } = useChat();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState(false);
  /** 編集する相手。閉じる動きの間も表示し続けるので、閉じても消さない。 */
  const [editingId, setEditingId] = useState<string | null>(null);
  /** 発行したばかりのトークン。二度と見られないので、別の参加者を開いても、自分で消すまで残す。 */
  const [issued, setIssued] = useState<Record<string, string | undefined>>({});
  const { dialog, confirm } = useConfirm();
  const { openDm, error } = useOpenDm();
  const participants = state.participants ?? [];
  const edited = participants.find(({ id }) => id === editingId);

  const edit = (id: string) => {
    setEditingId(id);
    setEditing(true);
  };

  const update = async (id: string, changes: Parameters<typeof api.updateParticipant>[1]) => {
    const result = await api.updateParticipant(id, changes);
    if (result.ok) await client.refresh();
    return result.ok ? null : explain(result.error, { conflict: "有効な管理者が1人もいなくなるため、変更できません。" });
  };

  const dmActions = (participant: ParticipantView): Action[] =>
    participant.id === self?.id || participant.disabled ? [] : [{ label: "DM を開く", icon: <IconMessage size={18} />, onSelect: () => void openDm(participant) }];

  const adminActions = ({ id, handle, kind, role, disabled }: ParticipantView): Action[] => [
    { label: "編集", icon: <IconPencil size={18} />, onSelect: () => edit(id) },
    ...(kind === "agent"
      ? []
      : role === "admin"
        ? [
            {
              label: "管理者から外す",
              icon: <IconShieldOff size={18} />,
              onSelect: () => confirm({ title: `@${handle} を管理者から外しますか?`, action: "管理者から外す", run: () => update(id, { role: "member" }) }),
            },
          ]
        : [
            {
              label: "管理者にする",
              icon: <IconShield size={18} />,
              onSelect: () =>
                confirm({
                  title: `@${handle} を管理者にしますか?`,
                  description: "ルーム、参加者、設定をすべて管理できるようになります。",
                  action: "管理者にする",
                  run: () => update(id, { role: "admin" }),
                }),
            },
          ]),
    disabled
      ? {
          label: "有効にする",
          icon: <IconCheck size={18} />,
          onSelect: () => confirm({ title: `@${handle} を有効にしますか?`, action: "有効にする", run: () => update(id, { disabled: false }) }),
        }
      : {
          label: "無効にする",
          icon: <IconBan size={18} />,
          danger: true,
          onSelect: () =>
            confirm({
              title: `@${handle} を無効にしますか?`,
              description: "現在の接続はすぐに切断されます。後から有効に戻せます。",
              action: "無効にする",
              danger: true,
              run: () => update(id, { disabled: true }),
            }),
        },
  ];

  const list = (kind: ParticipantView["kind"]) => (
    <ul className={styles.list}>
      {participants
        .filter((participant) => participant.kind === kind)
        .map((participant) => (
          <Person
            key={participant.id}
            participant={participant}
            facts={[
              participant.disabled && "無効",
              participant.role === "admin" && "管理者",
              kind === "agent" && participant.tokens && `有効なトークン ${participant.tokens.filter((token) => !token.revoked).length}個`,
              participant.email,
            ]}
          >
            {!isAdmin && participant.id === self?.id ? (
              <IconButton label="プロフィールを編集" onClick={() => edit(participant.id)}>
                <IconPencil size={20} />
              </IconButton>
            ) : (
              (isAdmin || !participant.disabled) && (
                <ActionMenu label={`@${participant.handle} の操作`} actions={[...dmActions(participant), ...(isAdmin ? adminActions(participant) : [])]} />
              )
            )}
          </Person>
        ))}
    </ul>
  );

  return (
    <>
      <PageHeader title="参加者" />
      <div className={styles.page}>
        {state.participants && (
          <>
            {error && (
              <p role="alert" className={styles.error}>
                {error}
              </p>
            )}
            <div className={styles.heading}>
              <h2>エージェント</h2>
              {isAdmin && (
                <Button onClick={() => setCreating(true)}>
                  <IconPlus size={18} />
                  <span>エージェントを作成</span>
                </Button>
              )}
            </div>
            {participants.some(({ kind }) => kind === "agent") ? list("agent") : <p className={styles.note}>エージェントはまだいません。</p>}
            <div className={styles.heading}>
              <h2>ユーザー</h2>
            </div>
            {isAdmin && <p className={styles.note}>ユーザーは、初めてログインしたときに自動で追加されます。</p>}
            {list("human")}
          </>
        )}
      </div>
      <Dialog open={creating} onClose={() => setCreating(false)} title="エージェントを作成">
        <CreateAgentForm
          onCreated={(id) => {
            setCreating(false);
            // トークンの発行に進めるように、作ったエージェントを開く。
            edit(id);
          }}
        />
      </Dialog>
      <Dialog open={editing && !!edited} onClose={() => setEditing(false)} title={edited ? `@${edited.handle} を編集` : ""}>
        {edited && (
          <ParticipantEditor
            key={edited.id}
            participant={edited}
            issuedToken={issued[edited.id]}
            onIssue={(token) => setIssued((current) => ({ ...current, [edited.id]: token }))}
          />
        )}
      </Dialog>
      {dialog}
    </>
  );
};

const CreateAgentForm = ({ onCreated }: { onCreated: (id: string) => void }) => {
  const { client } = useChat();
  const [handle, setHandle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    const result = await api.createParticipant({ handle });
    if (result.ok) await client.refresh();
    setBusy(false);
    if (result.ok) onCreated(result.participant.id);
    else setError(explain(result.error, { conflict: "このメンション名はすでに使われています。", invalid: HANDLE_RULE }));
  };

  return (
    <form onSubmit={submit} className={styles.form}>
      <Field label="メンション名" hint={HANDLE_RULE} error={error}>
        <input autoFocus required maxLength={32} autoCapitalize="none" autoComplete="off" placeholder="hermes" value={handle} onChange={(event) => setHandle(event.target.value)} />
      </Field>
      <Button type="submit" variant="primary" disabled={busy}>
        作成
      </Button>
    </form>
  );
};
