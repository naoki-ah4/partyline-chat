/** 一括指令を表す予約語。 */
const BROADCAST = "agents";

const ID = "[0-9A-HJKMNP-TV-Z]{26}";

// 1: インラインコード  2: <@参加者ID>  3: @handle
// @ の直前がメールアドレスの一部になりうる文字のときは、メンションとして拾わない。
// バッククォートの並びは、途中で区切らずひとまとまりとして扱う。区切り方を総当たりさせると、長い本文で処理が終わらなくなる。
const INLINE = new RegExp(`((?<!\`)(\`+)(?!\`)[^\\n]*?(?<!\`)\\2(?!\`))|<@(${ID})>|(?<![A-Za-z0-9_.+@-])@([A-Za-z0-9_-]+)`, "g");
// コードブロックの始まり。1: 引用や箇条書きの記号と字下げ  2: 柵
// 同じ行で閉じている ``` は、柵ではなくインラインコード。
const FENCE_OPEN = /^((?:\s|>|[-*+]\s|\d+[.)]\s)*)(`{3,}(?!`)(?![^\n]*`)|~{3,}(?!~))/;
// コードブロックの終わり。柵のほかには何も書けない。
const FENCE_CLOSE = /^([\s>]*)(`{3,}(?!`)|~{3,}(?!~))\s*$/;

type Fence = {
  marker: string;
  /** 引用の中で始まったか。 */
  quoted: boolean;
  /** 箇条書きの中で始まったときの、中身の字下げ。箇条書きでなければ 0。 */
  indent: number;
};

const openFence = (line: string): Fence | null => {
  const match = line.match(FENCE_OPEN);
  if (!match) return null;
  const [, prefix, marker] = match as unknown as [string, string, string];
  const quoted = prefix.includes(">");
  return { marker, quoted, indent: !quoted && prefix.trim() !== "" ? prefix.length : 0 };
};

const closesFence = (line: string, fence: Fence) => {
  const match = line.match(FENCE_CLOSE);
  if (!match) return false;
  const [, prefix, marker] = match as unknown as [string, string, string];
  return marker[0] === fence.marker[0] && marker.length >= fence.marker.length && prefix.includes(">") === fence.quoted;
};

/** 引用や箇条書きが終わったか。その中で始まったコードブロックは、閉じていなくてもそこで終わる。 */
const leavesContainer = (line: string, fence: Fence) =>
  fence.quoted ? !/^\s*>/.test(line) : line.trim() !== "" && line.search(/\S/) < fence.indent;

/** コードブロックとインラインコードを除いた部分に、置き換えを適用する。 */
const replaceOutsideCode = (body: string, replace: (match: { id?: string; handle?: string; text: string }) => string) => {
  let fence: Fence | null = null;
  return body
    .split("\n")
    .map((line) => {
      if (fence && !leavesContainer(line, fence)) {
        if (closesFence(line, fence)) fence = null;
        return line;
      }
      fence = openFence(line);
      if (fence) return line;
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
