// 画面とサーバーの両方で使う。サーバーのモジュールを画面に持ち込まないよう、ここには依存を置かない。

/** 画面でその場に表示してよい種類。それ以外は、ダウンロードとして返す。SVG はスクリプトを含められるので入れない。 */
export const INLINE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
