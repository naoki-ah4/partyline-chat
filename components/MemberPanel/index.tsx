import { useState } from "react";
import { api } from "../../chat/api";
import { useChat } from "../../chat/context";
import { explain } from "../../chat/errors";
import type { ParticipantView, Room } from "../../chat/types";
import { Avatar } from "../Avatar";
import styles from "./index.module.css";

type Props = { room: Room; members: ParticipantView[]; onClose: () => void };

/** ルームのメンバー。admin は、ここで参加させたり外したりする。 */
export const MemberPanel = ({ room, members, onClose }: Props) => {
  const { client, state, isAdmin } = useChat();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const candidates = (state.participants ?? []).filter(({ id, disabled }) => !disabled && !room.members.includes(id));

  const setMember = async (participant: ParticipantView, member: boolean) => {
    if (!member && !confirm(`@${participant.handle} をこのルームから外しますか?`)) return;
    setBusy(true);
    const result = await api.setMember(room.id, participant.id, member);
    await client.refresh();
    setBusy(false);
    setError(result.ok ? null : explain(result.error));
  };

  return (
    <aside aria-label="メンバー" className={styles.panel}>
      <div className={styles.head}>
        <h2>メンバー</h2>
        <button type="button" onClick={onClose}>
          閉じる
        </button>
      </div>
      <ul className={styles.list}>
        {members.map((member) => (
          <li key={member.id} className={styles.member}>
            <Avatar handle={member.handle} participant={member} />
            <div className={styles.who}>
              <p className={styles.name}>{member.displayName}</p>
              <p className={styles.handle}>
                @{member.handle}
                {member.disabled && "(無効)"}
              </p>
              {member.description && <p className={styles.description}>{member.description}</p>}
            </div>
            {isAdmin && (
              <button type="button" disabled={busy} aria-label={`@${member.handle} を外す`} onClick={() => setMember(member, false)}>
                外す
              </button>
            )}
          </li>
        ))}
      </ul>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      {isAdmin && candidates.length > 0 && (
        <>
          <h3 className={styles.heading}>メンバーを追加</h3>
          <ul className={styles.list}>
            {candidates.map((candidate) => (
              <li key={candidate.id} className={styles.member}>
                <Avatar handle={candidate.handle} participant={candidate} />
                <div className={styles.who}>
                  <p className={styles.name}>{candidate.displayName}</p>
                  <p className={styles.handle}>@{candidate.handle}</p>
                </div>
                <button type="button" disabled={busy} aria-label={`@${candidate.handle} を追加`} onClick={() => setMember(candidate, true)}>
                  追加
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </aside>
  );
};
