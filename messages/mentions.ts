/** 一括指令を表す予約語。 */
const BROADCAST = "agents";

const ID = "[0-9A-HJKMNP-TV-Z]{26}";

// 1: インラインコード  2: <@参加者ID>  3: @handle
// @ の直前がメールアドレスの一部になりうる文字のときは、メンションとして拾わない。
// バッククォートの並びは、途中で区切らずひとまとまりとして扱う。区切り方を総当たりさせると、長い本文で処理が終わらなくなる。
const INLINE = new RegExp(`((?<!\`)(\`+)(?!\`)[^\\n]*?(?<!\`)\\2(?!\`))|<@(${ID})>|(?<![A-Za-z0-9_.+@-])@([A-Za-z0-9_-]+)`, "g");
// 引用と箇条書きの中の柵も拾う。同じ行で閉じている ``` は、柵ではなくインラインコード。
const FENCE = /^(?:\s|>|[-*+]\s|\d+[.)]\s)*(`{3,}(?!`)(?!.*`)|~{3,})(.*)$/;

/** コードブロックとインラインコードを除いた部分に、置き換えを適用する。 */
const replaceOutsideCode = (body: string, replace: (match: { id?: string; handle?: string; text: string }) => string) => {
  let fence: string | null = null;
  return body
    .split("\n")
    .map((line) => {
      const [, marker, rest = ""] = line.match(FENCE) ?? [];
      if (fence) {
        if (marker && marker[0] === fence[0] && marker.length >= fence.length && rest.trim() === "") fence = null;
        return line;
      }
      if (marker) {
        fence = marker;
        return line;
      }
      return line.replace(INLINE, (text, code, _ticks, id, handle) => (code ? text : replace({ id, handle, text })));
    })
    .join("\n");
};

export type ParsedMentions = {
  /** 保存する本文。メンションは `<@参加者ID>` に置き換えてある。 */
  body: string;
  /** 宛先の参加者 ID。本文に現れた順で、重複はない。 */
  mentioned: string[];
  /** 該当する参加者がいなかった handle。 */
  unresolved: string[];
  /** `@agents` が書かれていたか。 */
  broadcast: boolean;
};

/**
 * 本文からメンションを抽出する。
 * `members` は、そのルームのメンバーの handle から参加者 ID への対応。メンバーでない相手はメンションにならない。
 */
export const parseMentions = (body: string, members: ReadonlyMap<string, string>): ParsedMentions => {
  const memberIds = new Set(members.values());
  const mentioned = new Set<string>();
  const unresolved = new Set<string>();
  let broadcast = false;

  const stored = replaceOutsideCode(body, ({ id, handle, text }) => {
    if (id) {
      if (memberIds.has(id)) mentioned.add(id);
      return text;
    }

    const name = handle!.toLowerCase();
    if (name === BROADCAST) {
      broadcast = true;
      return text;
    }
    // 文末の「@hermes-」のように、続く記号まで拾ってしまった分は切り離して探す。
    const trimmed = name.replace(/(?<![-_])[-_]+$/, "");
    const found = [name, trimmed].find((candidate) => members.has(candidate));
    if (!found) {
      unresolved.add(name);
      return text;
    }
    const memberId = members.get(found)!;
    mentioned.add(memberId);
    return `<@${memberId}>${text.slice(1 + found.length)}`;
  });

  return { body: stored, mentioned: [...mentioned], unresolved: [...unresolved], broadcast };
};

/** 保存された本文の `<@参加者ID>` を、今の handle に展開する。知らない ID はそのまま残す。 */
export const expandMentions = (body: string, handles: ReadonlyMap<string, string>) =>
  replaceOutsideCode(body, ({ id, text }) => (id && handles.has(id) ? `@${handles.get(id)}` : text));
