import type { Reason } from "./types";

const MESSAGES: Record<Reason, string> = {
  invalid: "入力内容が正しくありません。",
  unauthenticated: "ログインの有効期限が切れました。ページを再読み込みしてください。",
  forbidden: "この操作を行う権限がありません。",
  not_found: "対象が見つかりません。",
  conflict: "現在の状態では、この操作を行えません。",
  internal: "サーバーでエラーが発生しました。しばらくしてからもう一度お試しください。",
  not_connected: "接続していないため、送信していません。",
  disconnected: "サーバーと通信できず、処理が完了したか確認できませんでした。",
};

/** 失敗の理由を、画面に出す文にする。操作ごとに言い換えたいものは `overrides` で渡す。 */
export const explain = (reason: Reason, overrides: Partial<Record<Reason, string>> = {}) => overrides[reason] ?? MESSAGES[reason];
