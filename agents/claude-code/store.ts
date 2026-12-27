import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type RoomState = {
  /** Claude Code のセッション。なければ、次に話しかけられたときに新しく始める。 */
  sessionId: string | null;
  /** Claude に渡し終えた、最後のメッセージの ID。 */
  seen: string | null;
  /** 返事をしていない依頼がある。起動したときに残っていれば、途中で止まったということ。 */
  working: boolean;
};

export type State = {
  /** ここまでのメッセージは受け取った。 */
  cursor: string | null;
  rooms: Record<string, RoomState>;
};

export type Store = { state: State; save: () => void };

/** 再起動しても続きから始められるように、状態をファイルに持つ。 */
export const openStore = (path: string): Store => {
  let state: State = { cursor: null, rooms: {} };
  try {
    state = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    // 壊れているときに空から始めると、すべての会話を忘れてしまう。初回だけを許す。
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  mkdirSync(dirname(path), { recursive: true });
  return {
    state,
    save() {
      // 書いている途中で止まっても、前の内容が残るように。
      writeFileSync(`${path}.tmp`, JSON.stringify(state, null, 2), { mode: 0o600 });
      renameSync(`${path}.tmp`, path);
    },
  };
};
