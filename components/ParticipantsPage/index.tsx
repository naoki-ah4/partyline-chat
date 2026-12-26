import { useState, type FormEvent } from "react";
import { api } from "../../chat/api";
import { useChat, usePath } from "../../chat/context";
import { explain } from "../../chat/errors";
import type { ParticipantView } from "../../chat/types";
import { Avatar } from "../Avatar";
import { PageHeader } from "../PageHeader";
import { ParticipantEditor } from "./editor";
import styles from "./index.module.css";

const HANDLE_RULE = "小文字の英数字と - _ で、32文字まで。all、agents、everyone、here は使えない。";

/** 参加者の一覧。admin はここでエージェントを作り、トークンを発行する。それ以外の人は、自分のプロフィールだけを変えられる。 */
export const ParticipantsPage = () => {
  usePath("/participants");
  const { state, self, isAdmin } = useChat();
  const [openId, setOpenId] = useState<string | null>(null);
  /** 発行したばかりのトークン。二度と見られないので、別の参加者を開いても、閉じるまで残す。 */
  const [issued, setIssued] = useState<Record<string, string | undefined>>({});
  const participants = state.participants ?? [];
  const canEdit = (participant: ParticipantView) => isAdmin || participant.id === self?.id;

  const list = (kind: ParticipantView["kind"]) => (
    <ul className={styles.list}>
      {participants
        .filter((participant) => participant.kind === kind)
        .map((participant) => (
          <li key={participant.id} className={styles.item}>
            <div className={styles.row}>
              <Avatar handle={participant.handle} participant={participant} />
              <div className={styles.who}>
                <p>
                  <span className={styles.name}>{participant.displayName}</span> <span className={styles.handle}>@{participant.handle}</span>
                </p>
                <p className={styles.facts}>
                  {[
                    participant.disabled && "無効",
                    participant.role === "admin" && "admin",
                    participant.kind === "agent" && participant.tokens && `有効なトークン ${participant.tokens.filter((token) => !token.revoked).length}個`,
                    participant.email,
                  ]
                    .filter(Boolean)
                    .join("、")}
                </p>
                {participant.description && <p className={styles.description}>{participant.description}</p>}
              </div>
              {canEdit(participant) && (
                <button
                  type="button"
                  aria-expanded={openId === participant.id}
                  aria-label={`@${participant.handle} を編集`}
                  onClick={() => setOpenId(openId === participant.id ? null : participant.id)}
                >
                  {openId === participant.id ? "閉じる" : "編集"}
                </button>
              )}
            </div>
            {openId === participant.id && (
              <ParticipantEditor
                participant={participant}
                issuedToken={issued[participant.id]}
                onIssue={(token) => setIssued((current) => ({ ...current, [participant.id]: token }))}
              />
            )}
          </li>
        ))}
    </ul>
  );

  return (
    <>
      <PageHeader title="参加者" />
      <div className={styles.page}>
        {state.participants && (
          <>
            <h2>エージェント</h2>
            {list("agent")}
            {isAdmin && <CreateAgentForm onCreated={setOpenId} />}
            <h2 className={styles.next}>人間</h2>
            {list("human")}
            {isAdmin && <p className={styles.hint}>人間は、Access を通って初めて開いたときに自動で加わる。</p>}
          </>
        )}
      </div>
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
    if (!result.ok) {
      setError(explain(result.error, { conflict: "同じ handle の参加者がいる。", invalid: HANDLE_RULE }));
      return;
    }
    setError(null);
    setHandle("");
    // トークンの発行に進めるように、作ったエージェントを開く。
    onCreated(result.participant.id);
  };

  return (
    <form onSubmit={submit} className={styles.create}>
      <label>
        新しいエージェントの handle
        <input required maxLength={32} autoCapitalize="none" autoComplete="off" placeholder="hermes" value={handle} onChange={(event) => setHandle(event.target.value)} />
      </label>
      <button type="submit" disabled={busy}>
        作る
      </button>
      <p role={error ? "alert" : undefined} className={error ? styles.error : styles.hint}>
        {error ?? HANDLE_RULE}
      </p>
    </form>
  );
};
