import { IconArrowDown } from "@tabler/icons-react";
import { Fragment, useLayoutEffect, useRef, useState } from "react";
import { useChat } from "../../chat/context";
import { explain } from "../../chat/errors";
import { emptyTimeline, unreadAfter } from "../../chat/state";
import { formatDate, isSameDay, sentAt } from "../../chat/time";
import type { MessageView } from "../../chat/types";
import { SYSTEM_ID } from "../../db/ids";
import { Button } from "../Button";
import { Message, RecordMessage } from "../Message";
import styles from "./index.module.css";

/** 同じ人の発言を、続きとしてまとめる間隔。 */
const CONTINUED_WITHIN_MS = 5 * 60 * 1000;
/** 端からこの距離までは、端にいるものとして扱う。 */
const EDGE_PX = 80;
/** 未読の線の上に残す余白。 */
const DIVIDER_MARGIN_PX = 64;

const isContinued = (previous: MessageView | undefined, message: MessageView) =>
  previous?.author.id === message.author.id &&
  previous.audience === message.audience &&
  sentAt(message.id).getTime() - sentAt(previous.id).getTime() < CONTINUED_WITHIN_MS;

/** ルームの会話。 */
export const Timeline = ({ roomId, writable }: { roomId: string; /** 投稿できるルームか。できなければ、書き直しもできない。 */ writable: boolean }) => {
  const { client, state } = useChat();
  const { messages, loaded, hasOlder, error } = state.timelines[roomId] ?? emptyTimeline;
  const scroller = useRef<HTMLDivElement>(null);
  /** 一番下を見ているか。見ていれば、新着に合わせて下へ動かす。 */
  const atBottom = useRef(true);
  const shown = useRef<{ first?: string; last?: string; height: number }>({ height: 0 });
  const [hasNew, setHasNew] = useState(false);
  /** 未読の線に合わせて動かした位置。そこが上端に近くても、自分で動かすまでは、古い分を読み込まない。 */
  const placedAt = useRef<number | null>(null);
  const dividerRow = useRef<HTMLLIElement>(null);
  const divider = state.divider?.roomId === roomId ? state.divider : null;
  const firstUnread = divider && unreadAfter(state, roomId, divider.after)[0]?.id;
  /** 手元にある一番古いものより前にも、未読がある。 */
  const moreUnread = divider !== null && hasOlder && messages.length > 0 && messages[0]!.id > divider.after;
  const participants = new Map(state.participants?.map((participant) => [participant.id, participant]));

  const toBottom = () => {
    const element = scroller.current!;
    element.scrollTop = element.scrollHeight;
  };

  useLayoutEffect(() => {
    const element = scroller.current!;
    const previous = shown.current;
    const first = messages[0]?.id;
    const last = messages.at(-1)?.id;
    // 自分の発言は、上を見ていても見せる。送れたことが分かるように。
    // 最後の発言が取り消されると、前より古いものが最後になる。
    const added = (last ?? "") > (previous.last ?? "");
    const posted = added && messages.at(-1)?.author.id === state.me?.id;
    if (atBottom.current || posted) toBottom();
    else {
      // 古いメッセージが上に足されたら、その分だけ動かして、見ていた場所を保つ。
      if (first !== previous.first) element.scrollTop += element.scrollHeight - previous.height;
      if (added) setHasNew(true);
    }
    shown.current = { first, last, height: element.scrollHeight };
  }, [messages]);

  // 未読があれば、一番下ではなく、その先頭から見せる。すぐ上の発言も少し見えるようにする。
  useLayoutEffect(() => {
    const row = dividerRow.current;
    if (!row) return;
    const element = scroller.current!;
    element.scrollTop = row.offsetTop - DIVIDER_MARGIN_PX;
    placedAt.current = element.scrollTop;
    onScroll();
  }, [divider]);

  // 入力欄が伸びたり、画面のキーボードが出たりして高さが変わっても、一番下を見続ける。
  useLayoutEffect(() => {
    const observer = new ResizeObserver(() => {
      if (atBottom.current) toBottom();
      shown.current.height = scroller.current!.scrollHeight;
    });
    observer.observe(scroller.current!);
    return () => observer.disconnect();
  }, []);

  const onScroll = () => {
    const element = scroller.current!;
    atBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < EDGE_PX;
    if (atBottom.current) setHasNew(false);
    if (element.scrollTop === placedAt.current) return;
    placedAt.current = null;
    if (element.scrollTop < EDGE_PX && !atBottom.current) void client.loadOlder(roomId);
  };

  return (
    <div className={styles.frame}>
      <div ref={scroller} className={styles.scroller} onScroll={onScroll} tabIndex={0} role="log" aria-label="メッセージ一覧">
        {error && (
          <div role="alert" className={styles.note}>
            <p>メッセージを読み込めませんでした。{explain(error)}</p>
            <Button onClick={() => client.retryHistory(roomId)}>再試行</Button>
          </div>
        )}
        {!loaded && !error && messages.length === 0 && <p className={styles.note}>読み込み中…</p>}
        {loaded && messages.length === 0 && <p className={styles.note}>まだメッセージはありません。</p>}
        {messages.length > 0 && (
          <ol className={styles.list}>
            {hasOlder && (
              <li className={styles.older}>
                <Button onClick={() => client.loadOlder(roomId)}>以前のメッセージを表示</Button>
              </li>
            )}
            {messages.map((message, index) => {
              const previous = messages[index - 1];
              const time = sentAt(message.id);
              const newDay = !previous || !isSameDay(sentAt(previous.id), time);
              return (
                <Fragment key={message.id}>
                  {message.id === firstUnread && (
                    <li ref={dividerRow} className={styles.unread}>
                      {moreUnread ? "これより前にも未読があります" : "ここから未読"}
                    </li>
                  )}
                  {newDay && <li className={styles.date}>{formatDate(time)}</li>}
                  {message.author.id === SYSTEM_ID ? (
                    <RecordMessage message={message} />
                  ) : (
                    <Message
                      message={message}
                      author={participants.get(message.author.id)}
                      meId={state.me?.id}
                      onRewrite={writable && message.author.id === state.me?.id ? client.rewrite : undefined}
                      onRetract={writable && message.author.id === state.me?.id ? client.retract : undefined}
                      continued={!newDay && message.id !== firstUnread && isContinued(previous, message)}
                    />
                  )}
                </Fragment>
              );
            })}
          </ol>
        )}
      </div>
      {hasNew && (
        <Button variant="primary" className={styles.jump} onClick={toBottom}>
          <IconArrowDown size={16} />
          <span>新着メッセージ</span>
        </Button>
      )}
    </div>
  );
};
