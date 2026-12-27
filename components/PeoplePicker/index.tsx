import { IconSearch } from "@tabler/icons-react";
import { useState } from "react";
import type { ParticipantView } from "../../chat/types";
import { Button } from "../Button";
import { Dialog } from "../Dialog";
import { Person } from "../Person";
import styles from "./index.module.css";

type PickerProps = {
  /** 選べる参加者。 */
  people: ParticipantView[];
  /** 各行のボタンの名前。 */
  action: string;
  /** 失敗したら、その理由を返す。 */
  onPick: (participant: ParticipantView) => Promise<string | null>;
  /** 選べる参加者が1人もいないときの文。 */
  empty: string;
};

type Props = PickerProps & { title: string; open: boolean; onClose: () => void };

/** 参加者を探して選ぶダイアログ。選んでも自分では閉じない。 */
export const PeoplePicker = ({ title, open, onClose, ...props }: Props) => (
  <Dialog open={open} onClose={onClose} title={title} dismissible>
    <Picker {...props} />
  </Dialog>
);

const Picker = ({ people, action, onPick, empty }: PickerProps) => {
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const needle = query.trim().replace(/^@/, "").toLowerCase();
  const found = people.filter(({ displayName, handle }) => displayName.toLowerCase().includes(needle) || handle.includes(needle));

  const pick = async (participant: ParticipantView) => {
    setBusy(true);
    setError(await onPick(participant));
    setBusy(false);
  };

  return (
    <div className={styles.picker}>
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
        {found.map((person) => (
          <Person key={person.id} participant={person}>
            <Button disabled={busy} aria-label={`@${person.handle} を${action}`} onClick={() => void pick(person)}>
              {action}
            </Button>
          </Person>
        ))}
      </ul>
      {found.length === 0 && <p className={styles.note}>{people.length === 0 ? empty : "一致する参加者がいません。"}</p>}
    </div>
  );
};
