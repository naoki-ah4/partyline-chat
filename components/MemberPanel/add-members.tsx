import { IconSearch } from "@tabler/icons-react";
import { useState } from "react";
import { useChat } from "../../chat/context";
import type { ParticipantView, Room } from "../../chat/types";
import { Button } from "../Button";
import { Dialog } from "../Dialog";
import { Person } from "../Person";
import styles from "./index.module.css";

type Props = { room: Room; open: boolean; onClose: () => void; /** 失敗したら、その理由を返す。 */ onAdd: (participant: ParticipantView) => Promise<string | null> };

/** まだルームにいない参加者を探して、追加するダイアログ。続けて何人も追加できるように、追加しても閉じない。 */
export const AddMembersDialog = ({ open, onClose, ...props }: Props) => (
  <Dialog open={open} onClose={onClose} title="メンバーを追加" dismissible>
    <Candidates {...props} />
  </Dialog>
);

const Candidates = ({ room, onAdd }: Pick<Props, "room" | "onAdd">) => {
  const { state } = useChat();
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const candidates = (state.participants ?? []).filter(({ id, disabled }) => !disabled && !room.members.includes(id));
  const needle = query.trim().replace(/^@/, "").toLowerCase();
  const found = candidates.filter(({ displayName, handle }) => displayName.toLowerCase().includes(needle) || handle.includes(needle));

  const add = async (participant: ParticipantView) => {
    setBusy(true);
    setError(await onAdd(participant));
    setBusy(false);
  };

  return (
    <div className={styles.candidates}>
      <label className={styles.search}>
        <IconSearch size={18} />
        <input type="search" aria-label="参加者を検索" placeholder="名前で検索" autoComplete="off" autoCapitalize="none" value={query} onChange={(event) => setQuery(event.target.value)} />
      </label>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      <ul className={styles.found}>
        {found.map((candidate) => (
          <Person key={candidate.id} participant={candidate}>
            <Button disabled={busy} aria-label={`@${candidate.handle} を追加`} onClick={() => void add(candidate)}>
              追加
            </Button>
          </Person>
        ))}
      </ul>
      {found.length === 0 && <p className={styles.note}>{candidates.length === 0 ? "追加できる参加者はいません。" : "一致する参加者がいません。"}</p>}
    </div>
  );
};
