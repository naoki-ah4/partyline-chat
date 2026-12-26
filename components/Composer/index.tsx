import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { applySuggestion, complete, parseCommand } from "../../chat/composer";
import { useChat } from "../../chat/context";
import { explain } from "../../chat/errors";
import type { ParticipantView } from "../../chat/types";
import { BODY_MAX_LENGTH } from "../../messages/limits";
import styles from "./index.module.css";

type Notice = { kind: "error" | "info"; text: string };

/** 入力欄。`@` で宛先、`/` でコマンドを補完する。 */
export const Composer = ({ roomId, members }: { roomId: string; members: ParticipantView[] }) => {
  const { client, state } = useChat();
  const listId = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(() => client.drafts.get(roomId) ?? "");
  const [caret, setCaret] = useState(0);
  const [selected, setSelected] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  /** 補完で本文を書き換えたあとに、カーソルを置く位置。 */
  const nextCaret = useRef<number | null>(null);

  const mentionable = members.filter((member) => !member.disabled && member.id !== state.me?.id);
  const completion = dismissed || sending ? null : complete(text, caret, mentionable);
  const active = completion && Math.min(selected, completion.suggestions.length - 1);

  useLayoutEffect(() => {
    const element = field.current!;
    element.style.height = "auto";
    element.style.height = `${element.scrollHeight + 2}px`;
    if (nextCaret.current !== null) {
      element.setSelectionRange(nextCaret.current, nextCaret.current);
      nextCaret.current = null;
    }
  }, [text]);

  const write = (value: string, position: number) => {
    client.drafts.set(roomId, value);
    setText(value);
    setCaret(position);
    setSelected(0);
    setDismissed(false);
  };

  const choose = (index: number) => {
    const next = applySuggestion(text, caret, completion!.start, completion!.suggestions[index]!.value);
    nextCaret.current = next.caret;
    write(next.text, next.caret);
    field.current!.focus();
  };

  const submit = async () => {
    if (sending || text.trim() === "") return;
    const parsed = parseCommand(text);
    if (parsed?.malformed) {
      setNotice({ kind: "error", text: `/${parsed.command.name} は、それだけを書いて送る。` });
      return;
    }
    if (text.length > BODY_MAX_LENGTH) {
      setNotice({ kind: "error", text: `長すぎて送れない(${text.length.toLocaleString()}文字)。${BODY_MAX_LENGTH.toLocaleString()}文字まで。` });
      return;
    }

    setSending(true);
    setNotice(null);
    const failure = parsed ? await runCommand(parsed.command.type) : await send();
    setSending(false);
    if (failure) setNotice(failure);
  };

  const runCommand = async (type: "pause" | "resume" | "refill"): Promise<Notice | null> => {
    const result = await client.control(type, roomId);
    if (!result.ok) return { kind: "error", text: explain(result.error) };
    write("", 0);
    return null;
  };

  const send = async (): Promise<Notice | null> => {
    const result = await client.post(roomId, text);
    if (!result.ok) {
      return {
        kind: "error",
        text: explain(result.error, {
          forbidden: "このルームには書き込めない。",
          disconnected: "送れたか分からない。繋がったら、会話に出ているかを確かめてから送り直す。",
        }),
      };
    }
    write("", 0);
    return result.unresolved.length > 0
      ? { kind: "info", text: `届かなかった宛先: ${result.unresolved.map((name) => `@${name}`).join(" ")}(このルームにいない名前)` }
      : null;
  };

  const onKeyDown = (event: KeyboardEvent) => {
    // 日本語の変換を確定する Enter では送らない。Safari は isComposing が先に false になるので、keyCode も見る。
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;

    if (completion && active !== null) {
      const count = completion.suggestions.length;
      if (event.key === "ArrowDown") setSelected((active + 1) % count);
      else if (event.key === "ArrowUp") setSelected((active + count - 1) % count);
      else if (event.key === "Escape") setDismissed(true);
      else if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey && !isTyped(active))) choose(active);
      else if (event.key === "Enter" && !event.shiftKey) void submit();
      else return;
      event.preventDefault();
      return;
    }
    // 画面のキーボードでは Shift+Enter が打てないので、Enter は改行にする。
    if (event.key === "Enter" && !event.shiftKey && !matchMedia("(pointer: coarse)").matches) {
      event.preventDefault();
      void submit();
    }
  };

  /** 候補をもう最後まで打ち終えているか。そのときの Enter は、補完ではなく送信にする。 */
  const isTyped = (index: number) => text.slice(completion!.start, caret).toLowerCase() === completion!.suggestions[index]!.value;

  return (
    <form
      className={styles.composer}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {completion && (
        <ul id={listId} role="listbox" aria-label="候補" className={styles.suggestions}>
          {completion.suggestions.map(({ value, label, description }, index) => (
            <li
              key={value}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === active}
              className={styles.suggestion}
              // 入力欄からフォーカスを奪わない。
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(index)}
            >
              <span className={styles.value}>{label}</span>
              <span className={styles.description}>{description}</span>
            </li>
          ))}
        </ul>
      )}
      {notice && (
        <p role={notice.kind === "error" ? "alert" : "status"} className={notice.kind === "error" ? styles.error : styles.info}>
          {notice.text}
        </p>
      )}
      <div className={styles.row}>
        <textarea
          ref={field}
          rows={1}
          aria-label="メッセージ"
          placeholder="@ で宛先、/ でコマンド"
          autoComplete="off"
          aria-autocomplete="list"
          aria-controls={completion ? listId : undefined}
          aria-activedescendant={completion ? `${listId}-${active}` : undefined}
          className={styles.field}
          value={text}
          // disabled にすると、送るたびにフォーカスが外れる。
          readOnly={sending}
          onChange={(event) => write(event.target.value, event.target.selectionStart)}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
          onKeyDown={onKeyDown}
        />
        <button type="submit" className={styles.send} disabled={sending || text.trim() === "" || state.status !== "online"}>
          送る
        </button>
      </div>
    </form>
  );
};
