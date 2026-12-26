import type { Reason } from "./types";

const MESSAGES: Record<Reason, string> = {
  invalid: "入力の形が正しくない。",
  unauthenticated: "ログインが切れている。ページを読み込み直すと戻れる。",
  forbidden: "この操作をする権限がない。",
  not_found: "対象が見つからない。消えたか、変わった可能性がある。",
  conflict: "すでに使われているか、今の状態ではできない。",
  internal: "サーバーで問題が起きた。少し待ってからやり直す。",
  not_connected: "まだ繋がっていないので、送っていない。",
  disconnected: "サーバーと通信できなかった。届いたかどうかは分からない。",
};

/** 失敗の理由を、画面に出す文にする。操作ごとに言い換えたいものは `overrides` で渡す。 */
export const explain = (reason: Reason, overrides: Partial<Record<Reason, string>> = {}) => overrides[reason] ?? MESSAGES[reason];
