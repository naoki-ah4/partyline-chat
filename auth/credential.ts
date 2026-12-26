/**
 * Worker が認証の結果として Durable Object に渡すもの。
 * Worker は暗号の計算だけを行い、参加者との照合は Durable Object が行う。
 */
export type Credential =
  | { kind: "access"; sub: string; email: string }
  | { kind: "token"; hash: string };
