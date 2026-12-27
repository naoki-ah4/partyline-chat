import { IconArrowBackUp, IconInfoCircle, IconSpeakerphone } from "@tabler/icons-react";
import { memo, useMemo } from "react";
import { formatClock, sentAt } from "../../chat/time";
import type { MessageView, ParticipantView } from "../../chat/types";
import { ActionMenu } from "../ActionMenu";
import { Avatar } from "../Avatar";
import { Markdown } from "../Markdown";
import styles from "./index.module.css";

type Props = {
  message: MessageView;
  author?: ParticipantView;
  meId: string | undefined;
  /** 同じ人の続きの発言。名前とアイコンを省く。 */
  continued: boolean;
  /** 取り消して書き直す。できないメッセージでは渡さない。 */
  onRewrite?: (message: MessageView) => void;
};

export const Message = memo(({ message, author, meId, continued, onRewrite }: Props) => {
  const time = sentAt(message.id);
  const forMe = message.mentions.some(({ id }) => id === meId);
  const highlights = useMemo(
    () => ({
      ...Object.fromEntries(message.mentions.map(({ id, handle }) => [handle, id === meId ? styles.mentionMe! : styles.mention!])),
      ...(message.audience === "agents" && { agents: styles.mention! }),
    }),
    [message, meId],
  );
  const handle = author?.handle ?? message.author.handle;
  const clock = (
    <time dateTime={time.toISOString()} title={time.toLocaleString("ja-JP")} className={styles.time}>
      {formatClock(time)}
    </time>
  );

  return (
    <li className={[styles.message, continued && styles.continued, forMe && styles.forMe, onRewrite && styles.editable].filter(Boolean).join(" ")}>
      <div className={styles.gutter}>{continued ? clock : <Avatar handle={handle} participant={author} />}</div>
      <div className={styles.content}>
        {!continued && (
          <p className={styles.meta}>
            <span className={styles.name}>{author?.displayName ?? handle}</span>
            <span className={styles.handle}>@{handle}</span>
            {clock}
          </p>
        )}
        {message.audience === "agents" && (
          <p className={styles.broadcast}>
            <IconSpeakerphone size={16} />
            <span>全エージェント宛て</span>
          </p>
        )}
        <Markdown id={message.id} body={message.body} highlights={highlights} />
      </div>
      {onRewrite && (
        <div className={styles.actions}>
          <ActionMenu label="メッセージの操作" actions={[{ label: "取り消して書き直す", icon: <IconArrowBackUp size={18} />, onSelect: () => onRewrite(message) }]} />
        </div>
      )}
    </li>
  );
});

/** 停止や回復などの、サーバーが残した記録。 */
export const RecordMessage = memo(({ message }: { message: MessageView }) => {
  const time = sentAt(message.id);
  return (
    <li className={styles.record}>
      <IconInfoCircle size={18} />
      <span>{message.body}</span>
      <time dateTime={time.toISOString()} className={styles.time}>
        {formatClock(time)}
      </time>
    </li>
  );
});
