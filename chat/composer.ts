// 入力欄の文字列を解釈する。

export const COMMANDS = [
  { name: "stop", type: "pause", description: "このルームでエージェント同士の呼び出しを停止" },
  { name: "resume", type: "resume", description: "停止を解除" },
  { name: "refill", type: "refill", description: "エージェント同士の呼び出し回数をリセット" },
] as const;

export type Command = (typeof COMMANDS)[number];

/**
 * 本文がコマンドなら返す。
 * 余分な文字が続くときは `malformed`。止めたつもりの人の `/stop 全部` や `/stop全部` を、ただの文字として投稿しないため。
 */
export const parseCommand = (body: string): { command: Command; malformed: boolean } | null => {
  const [, name, rest] = /^\s*\/([a-z]+)(?![a-z0-9_/-])([\s\S]*)$/i.exec(body) ?? [];
  const command = COMMANDS.find((candidate) => candidate.name === name?.toLowerCase());
  return command ? { command, malformed: Boolean(rest?.trim()) } : null;
};

export type Suggestion = { value: string; label: string; description: string };

/** 補完の対象。`start` は、`@` か `/` の位置。 */
type Completion = { start: number; suggestions: Suggestion[] };

type Mentionable = { handle: string; displayName: string; kind: string };

const SUGGESTION_LIMIT = 8;

/** カーソルの手前にある書きかけの `@名前` か、先頭の `/コマンド` に対する候補を返す。なければ null。 */
export const complete = (text: string, caret: number, members: Mentionable[]): Completion | null => {
  const before = text.slice(0, caret);

  const command = /^\/([a-z]*)$/i.exec(before);
  if (command) {
    const typed = command[1]!.toLowerCase();
    const suggestions = COMMANDS.filter(({ name }) => name.startsWith(typed)).map(({ name, description }) => ({
      value: `/${name}`,
      label: `/${name}`,
      description,
    }));
    return suggestions.length > 0 ? { start: 0, suggestions } : null;
  }

  // `@` の直前に置けない文字は、サーバーのメンションの解析と揃える。
  const mention = /(?<![A-Za-z0-9._+@-])@([A-Za-z0-9_-]*)$/.exec(before);
  if (!mention) return null;
  const typed = mention[1]!.toLowerCase();
  const candidates = [
    ...members.map(({ handle, displayName }) => ({ value: `@${handle}`, label: `@${handle}`, description: displayName === handle ? "" : displayName })),
    ...(members.some(({ kind }) => kind === "agent") ? [{ value: "@agents", label: "@agents", description: "ルームの全エージェント" }] : []),
  ];
  const suggestions = candidates
    .filter(({ value, description }) => value.slice(1).startsWith(typed) || (typed !== "" && description.toLowerCase().includes(typed)))
    .slice(0, SUGGESTION_LIMIT);
  return suggestions.length > 0 ? { start: mention.index, suggestions } : null;
};

/** 候補を選んだあとの本文とカーソルの位置。続けて書けるように空白を1つ入れる。 */
export const applySuggestion = (text: string, caret: number, start: number, value: string) => {
  const rest = text.slice(caret).replace(/^ /, "");
  return { text: `${text.slice(0, start)}${value} ${rest}`, caret: start + value.length + 1 };
};
