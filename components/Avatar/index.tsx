import { useState } from "react";
import type { ParticipantView } from "../../chat/types";
import styles from "./index.module.css";

type Props = { handle: string; participant?: ParticipantView; /** アイコンと同じ大きさで、名前の横に並べる。 */ small?: boolean };

/** 参加者のアイコン。人間は丸、エージェントは四角。画像がないか読めなければ、頭文字を出す。 */
export const Avatar = ({ handle, participant, small = false }: Props) => {
  const url = participant?.avatarUrl;
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);
  const className = [styles.avatar, participant?.kind === "human" && styles.human, small && styles.small].filter(Boolean).join(" ");

  return url && url !== brokenUrl ? (
    <img src={url} alt="" data-icon referrerPolicy="no-referrer" className={className} onError={() => setBrokenUrl(url)} />
  ) : (
    <span aria-hidden="true" data-icon className={className}>
      {[...(participant?.displayName ?? handle)][0]?.toUpperCase()}
    </span>
  );
};
