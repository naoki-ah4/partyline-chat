import { IconArrowBackUp, IconFile, IconInfoCircle, IconSpeakerphone, IconTrash } from "@tabler/icons-react";
import { memo, useMemo } from "react";
import type { AttachmentView } from "../../attachments/attachments";
import { INLINE_TYPES } from "../../attachments/inline";
import { fileUrl } from "../../chat/api";
import { formatSize } from "../../chat/size";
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
  /** 取り消すだけ。添付は入力欄に戻せないので、添付付きのメッセージではこちらを出す。 */
  onRetract?: (message: MessageView) => void;
};

export const Message = memo(({ message, author, meId, continued, onRewrite, onRetract }: Props) => {
  const withAttachments = message.attachments.length > 0;
  const action =
    withAttachments && onRetract
      ? { label: "取り消す", icon: <IconTrash size={18} />, onSelect: () => onRetract(message) }
      : !withAttachments && onRewrite
        ? { label: "取り消して書き直す", icon: <IconArrowBackUp size={18} />, onSelect: () => onRewrite(message) }
        : null;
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
    <li className={[styles.message, continued && styles.continued, forMe && styles.forMe, action && styles.editable].filter(Boolean).join(" ")}>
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
        {message.body !== "" && <Markdown id={message.id} body={message.body} highlights={highlights} />}
        {message.attachments.length > 0 && <Attachments attachments={message.attachments} />}
      </div>
      {action && (
        <div className={styles.actions}>
          <ActionMenu label="メッセージの操作" actions={[action]} />
        </div>
      )}
    </li>
  );
});

/** 添付。画面で開いてよい画像はその場に出し、それ以外はダウンロードのリンクにする。 */
const Attachments = ({ attachments }: { attachments: AttachmentView[] }) => {
  const images = attachments.filter(({ contentType }) => INLINE_TYPES.has(contentType));
  const files = attachments.filter(({ contentType }) => !INLINE_TYPES.has(contentType));
  return (
    <>
      {images.length > 0 && (
        <ul className={styles.images}>
          {images.map(({ id, filename }) => (
            <li key={id}>
              <a href={fileUrl(id)} target="_blank" rel="noreferrer" className={styles.image}>
                <img src={fileUrl(id)} alt={filename} loading="lazy" />
              </a>
            </li>
          ))}
        </ul>
      )}
      {files.length > 0 && (
        <ul className={styles.files}>
          {files.map(({ id, filename, size }) => (
            <li key={id}>
              <a href={fileUrl(id)} download={filename} className={styles.file}>
                <IconFile size={18} />
                <span className={styles.fileName}>{filename}</span>
                <span className={styles.fileSize}>{formatSize(size)}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </>
  );
};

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
