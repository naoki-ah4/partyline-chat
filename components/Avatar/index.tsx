import { useState } from "react";
import type { ParticipantView } from "../../chat/types";
import styles from "./index.module.css";

type Props = { handle: string; participant?: ParticipantView };

/** 参加者のアイコン。人間は丸、エージェントは四角。画像がないか読めなければ、頭文字を出す。 */
export const Avatar = ({ handle, participant }: Props) => {
  const url = participant?.avatarUrl;
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);
  const className = participant?.kind === "human" ? `${styles.avatar} ${styles.human}` : styles.avatar;

  return url && url !== brokenUrl ? (
    <img src={url} alt="" referrerPolicy="no-referrer" className={className} onError={() => setBrokenUrl(url)} />
  ) : (
    <span aria-hidden="true" className={className}>
      {[...(participant?.displayName ?? handle)][0]?.toUpperCase()}
    </span>
  );
};
