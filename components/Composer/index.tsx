import { IconArrowUp, IconPaperclip, IconX } from "@tabler/icons-react";
import { useId, useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { agentCommandOf, applySuggestion, complete, parseCommand, type Command } from "../../chat/composer";
import { useChat } from "../../chat/context";
import { explain } from "../../chat/errors";
import { isComposing } from "../../chat/ime";
import { emptyComposer, type ComposerState, type Notice } from "../../chat/state";
import { formatSize } from "../../chat/size";
import type { ParticipantView } from "../../chat/types";
import { ATTACHMENT_MAX_BYTES, ATTACHMENTS_PER_MESSAGE, BODY_MAX_LENGTH } from "../../messages/limits";
import { IconButton } from "../IconButton";
import styles from "./index.module.css";

/** 入力欄。`@` で宛先、`/` でコマンドを補完する。ファイルは、ボタン、貼り付け、ドロップで添付できる。 */
export const Composer = ({ roomId, members, dm }: { roomId: string; members: ParticipantView[]; dm: boolean }) => {
  const { client, state } = useChat();
  const listId = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const { text, sending, notice, restored, attachments } = state.composers[roomId] ?? emptyComposer;
  const ready = attachments.filter(({ status }) => status === "ready");
  const [caret, setCaret] = useState(0);
  const [selected, setSelected] = useState(0);
  const [dismissed, setDismissed] = useState(false);

  const mentionable = members.filter((member) => !member.disabled && member.id !== state.me?.id);
  const toAgent = dm && mentionable.some(({ kind }) => kind === "agent");
  const completion = dismissed || sending ? null : complete(text, caret, mentionable, dm);
  const active = completion && Math.min(selected, completion.suggestions.length - 1);

  const handled = useRef(restored);
  useLayoutEffect(() => {
    if (!restored || restored === handled.current) return;
    handled.current = restored;
    field.current!.focus();
    field.current!.setSelectionRange(restored.end, restored.end);
    setCaret(restored.end);
    // 戻した本文の終わりがメンションでも、候補は書き始めるまで出さない。
    setDismissed(true);
  }, [restored]);

  const write = (value: string, position: number) => {
    client.changeComposer(roomId, { text: value });
    setCaret(position);
    setSelected(0);
    setDismissed(false);
  };

  const choose = (index: number) => {
    const next = applySuggestion(text, caret, completion!.start, completion!.suggestions[index]!.value);
    // カーソルを置けるのは、書き換えた本文が入力欄に入ってから。
    flushSync(() => write(next.text, next.caret));
    field.current!.focus();
    field.current!.setSelectionRange(next.caret, next.caret);
  };

  const setNotice = (next: Notice | null) => client.changeComposer(roomId, { notice: next });

  const addFiles = (files: File[]) => {
    if (files.length === 0) return;
    const large = files.filter(({ size }) => size > ATTACHMENT_MAX_BYTES);
    if (large.length > 0) {
      setNotice({ kind: "error", text: `${large.map(({ name }) => name).join("、")} は大きすぎるため、添付できません(1件${formatSize(ATTACHMENT_MAX_BYTES)}まで)。` });
      return;
    }
    if (attachments.length + files.length > ATTACHMENTS_PER_MESSAGE) {
      setNotice({ kind: "error", text: `添付できるのは、1件の投稿につき${ATTACHMENTS_PER_MESSAGE}個までです。` });
      return;
    }
    setNotice(null);
    client.attach(roomId, files);
  };

  const onPaste = (event: ClipboardEvent) => {
    const files = [...event.clipboardData.files];
    if (files.length === 0) return;
    event.preventDefault();
    addFiles(files);
  };

  const onDrop = (event: DragEvent) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    addFiles([...event.dataTransfer.files]);
  };

  const submit = async () => {
    if (sending || (text.trim() === "" && attachments.length === 0)) return;
    if (attachments.some(({ status }) => status === "uploading")) {
      setNotice({ kind: "info", text: "添付のアップロードが終わってから送信してください。" });
      return;
    }
    if (attachments.some(({ status }) => status === "failed")) {
      setNotice({ kind: "error", text: "アップロードできなかった添付があります。外してから送信してください。" });
      return;
    }
    const parsed = parseCommand(text);
    if (parsed && attachments.length > 0) {
      setNotice({ kind: "error", text: "コマンドには添付できません。" });
      return;
    }
    if (parsed && "malformed" in parsed) {
      setNotice({ kind: "error", text: `/${parsed.malformed} の後に続く文字を認識できません。コマンドだけを送信してください。` });
      return;
    }
    if (parsed && dm && !parsed.command.all) {
      setNotice({ kind: "error", text: `/${parsed.command.name} は DM では使用できません。${toAgent && parsed.command.name === "stop" ? "作業を中止するには /cancel を送信してください。" : ""}` });
      return;
    }
    const agentCommand = agentCommandOf(text);
    if (agentCommand && !dm) {
      setNotice({ kind: "error", text: `ルームでは「@メンション名 /${agentCommand}」のように、宛先を付けて送信してください。` });
      return;
    }
    if (text.length > BODY_MAX_LENGTH) {
      setNotice({ kind: "error", text: `メッセージは${BODY_MAX_LENGTH.toLocaleString()}文字までです(現在${text.length.toLocaleString()}文字)。` });
      return;
    }

    // 返事を待つ間に別のルームへ移ると、この部品は消える。結果は client に書いておく。
    client.changeComposer(roomId, { sending: true, notice: null });
    const outcome = parsed ? await runCommand(parsed.command) : await send();
    client.changeComposer(roomId, { sending: false, ...outcome });
  };

  const runCommand = async ({ type, all }: Command): Promise<Partial<ComposerState>> => {
    const result = await client.control(type, all ? null : roomId);
    return result.ok ? { text: "" } : { notice: { kind: "error", text: explain(result.error) } };
  };

  const send = async (): Promise<Partial<ComposerState>> => {
    const result = await client.post(
      roomId,
      text,
      ready.map(({ id }) => id!),
    );
    if (!result.ok) {
      const text = explain(result.error, {
        forbidden: dm ? "この DM には投稿できません。" : "このルームには投稿できません。",
        disconnected: "接続が切れたため、送信できたか確認できませんでした。再接続後に、メッセージが表示されているか確認してください。",
      });
      return { notice: { kind: "error", text } };
    }
    const unresolved = result.unresolved.map((name) => `@${name}`).join(" ");
    return { text: "", attachments: [], notice: unresolved ? { kind: "info", text: `${unresolved} はこの${dm ? " DM " : "ルーム"}にいないため、通知されませんでした。` } : null };
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (isComposing(event)) return;
    // 画面のキーボードでは Shift+Enter が打てないので、Enter は改行にする。
    const sends = event.key === "Enter" && !event.shiftKey && !matchMedia("(pointer: coarse)").matches;

    if (completion && active !== null) {
      const count = completion.suggestions.length;
      if (event.key === "ArrowDown") setSelected((active + 1) % count);
      else if (event.key === "ArrowUp") setSelected((active + count - 1) % count);
      else if (event.key === "Escape") setDismissed(true);
      else if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey && !isTyped(active))) choose(active);
      else if (sends) void submit();
      else return;
      event.preventDefault();
      return;
    }
    if (sends) {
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
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDrop={onDrop}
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
      {attachments.length > 0 && (
        <ul aria-label="添付" className={styles.attachments}>
          {attachments.map(({ key, name, size, status }) => (
            <li key={key} className={[styles.attachment, status === "failed" && styles.failed].filter(Boolean).join(" ")}>
              <span className={styles.attachmentName}>{name}</span>
              <span className={styles.attachmentState}>{status === "uploading" ? "アップロード中" : status === "failed" ? "失敗しました" : formatSize(size)}</span>
              <IconButton label={`${name} を外す`} onClick={() => client.detach(roomId, key)} className={styles.detach}>
                <IconX size={16} />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
      <div className={styles.row}>
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            addFiles([...(event.target.files ?? [])]);
            // 同じファイルをもう一度選んでも、変更として届くように。
            event.target.value = "";
          }}
        />
        <IconButton label="ファイルを添付" disabled={sending} onClick={() => picker.current!.click()}>
          <IconPaperclip size={20} />
        </IconButton>
        <textarea
          ref={field}
          rows={1}
          aria-label="メッセージ"
          placeholder="メッセージを入力"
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
          onPaste={onPaste}
        />
        <IconButton type="submit" label="送信" variant="primary" disabled={sending || (text.trim() === "" && ready.length === 0) || state.status !== "online"}>
          <IconArrowUp size={20} />
        </IconButton>
      </div>
    </form>
  );
};
