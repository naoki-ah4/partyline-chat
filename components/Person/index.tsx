import type { ReactNode } from "react";
import type { ParticipantView } from "../../chat/types";
import { Avatar } from "../Avatar";
import styles from "./index.module.css";

type Props = {
  participant: ParticipantView;
  /** 名前の下に並べる補足。 */
  facts?: (string | false | null | undefined)[];
  /** 右端に置く操作。 */
  children?: ReactNode;
};

/** 参加者1人分の行。一覧の `<ul>` に入れる。 */
export const Person = ({ participant, facts = [], children }: Props) => {
  const shown = facts.filter(Boolean);
  return (
    <li className={styles.person}>
      <Avatar handle={participant.handle} participant={participant} />
      <div className={styles.who}>
        <p className={styles.names}>
          <span className={styles.name}>{participant.displayName}</span>
          <span className={styles.sub}>@{participant.handle}</span>
        </p>
        {shown.length > 0 && <p className={styles.sub}>{shown.join("、")}</p>}
        {participant.description && <p className={styles.description}>{participant.description}</p>}
      </div>
      {children}
    </li>
  );
};
