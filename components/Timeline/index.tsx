import { Fragment, useLayoutEffect, useRef, useState } from "react";
import { useChat } from "../../chat/context";
import { explain } from "../../chat/errors";
import { emptyTimeline } from "../../chat/state";
import { formatDate, isSameDay, sentAt } from "../../chat/time";
import type { MessageView } from "../../chat/types";
import { SYSTEM_ID } from "../../db/ids";
import { Message, RecordMessage } from "../Message";
import styles from "./index.module.css";

/** 同じ人の発言を、続きとしてまとめる間隔。 */
const CONTINUED_WITHIN_MS = 5 * 60 * 1000;
/** 端からこの距離までは、端にいるものとして扱う。 */
const EDGE_PX = 80;

const isContinued = (previous: MessageView | undefined, message: MessageView) =>
  previous?.author.id === message.author.id &&
  previous.audience === message.audience &&
  sentAt(message.id).getTime() - sentAt(previous.id).getTime() < CONTINUED_WITHIN_MS;

/** ルームの会話。左の線にみんなが繋がっていて、停止中は線が途切れる。 */
export const Timeline = ({ roomId, paused }: { roomId: string; paused: boolean }) => {
  const { client, state } = useChat();
  const { messages, loaded, hasOlder, error } = state.timelines[roomId] ?? emptyTimeline;
  const scroller = useRef<HTMLDivElement>(null);
  /** 一番下を見ているか。見ていれば、新着に合わせて下へ動かす。 */
  const atBottom = useRef(true);
  const shown = useRef<{ first?: string; last?: string; height: number }>({ height: 0 });
  const [hasNew, setHasNew] = useState(false);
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
    const posted = last !== previous.last && messages.at(-1)?.author.id === state.me?.id;
    if (atBottom.current || posted) toBottom();
    else {
      // 古いメッセージが上に足されたら、その分だけ動かして、見ていた場所を保つ。
      if (first !== previous.first) element.scrollTop += element.scrollHeight - previous.height;
      if (last !== previous.last) setHasNew(true);
    }
    shown.current = { first, last, height: element.scrollHeight };
  }, [messages]);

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
    if (element.scrollTop < EDGE_PX && !atBottom.current) void client.loadOlder(roomId);
  };

  return (
    <div className={styles.frame}>
      <div ref={scroller} className={styles.scroller} onScroll={onScroll} tabIndex={0} role="log" aria-label="メッセージ一覧">
        {error && (
          <p role="alert" className={styles.note}>
            メッセージを読み込めませんでした。{explain(error)}
            <button type="button" onClick={() => client.retryHistory(roomId)}>
              再試行
            </button>
          </p>
        )}
        {!loaded && !error && messages.length === 0 && <p className={styles.note}>読み込み中…</p>}
        {loaded && messages.length === 0 && <p className={styles.note}>まだメッセージはありません。</p>}
        {messages.length > 0 && (
          <ol className={paused ? `${styles.wire} ${styles.cut}` : styles.wire}>
            {hasOlder && (
              <li className={styles.older}>
                <button type="button" onClick={() => client.loadOlder(roomId)}>
                  以前のメッセージを表示
                </button>
              </li>
            )}
            {messages.map((message, index) => {
              const previous = messages[index - 1];
              const time = sentAt(message.id);
              const newDay = !previous || !isSameDay(sentAt(previous.id), time);
              return (
                <Fragment key={message.id}>
                  {newDay && <li className={styles.date}>{formatDate(time)}</li>}
                  {message.author.id === SYSTEM_ID ? (
                    <RecordMessage message={message} />
                  ) : (
                    <Message
                      message={message}
                      author={participants.get(message.author.id)}
                      meId={state.me?.id}
                      continued={!newDay && isContinued(previous, message)}
                    />
                  )}
                </Fragment>
              );
            })}
          </ol>
        )}
      </div>
      {hasNew && (
        <button type="button" className={styles.jump} onClick={toBottom}>
          新着メッセージへ
        </button>
      )}
    </div>
  );
};
