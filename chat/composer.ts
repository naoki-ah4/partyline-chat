// 入力欄の文字列を解釈する。

/** `all` が付くものは、全ルームが対象。 */
export const COMMANDS = [
  { name: "stop", type: "pause", all: false, description: "このルームでエージェント同士の呼び出しを停止" },
  { name: "stop all", type: "pause", all: true, description: "全ルームでエージェント同士の呼び出しを停止" },
  { name: "resume", type: "resume", all: false, description: "このルームの停止を解除" },
  { name: "resume all", type: "resume", all: true, description: "全ルームの停止を解除(管理者のみ)" },
  { name: "refill", type: "refill", all: false, description: "エージェント同士の呼び出し回数をリセット" },
] as const;

/** エージェントへのコマンド。画面では解釈せず、そのまま投稿して、受け取ったエージェントが実行する。 */
const AGENT_COMMANDS = [
  { name: "cancel", description: "作業を中止" },
  { name: "new", description: "新しい会話を始める" },
  { name: "compact", description: "これまでの会話を要約して圧縮" },
];

/** 本文が、宛先のないエージェントへのコマンドなら、その名前を返す。DM では宛先が要らないが、ルームでは誰にも届かない。 */
export const agentCommandOf = (body: string) => AGENT_COMMANDS.find(({ name }) => body.trim().toLowerCase() === `/${name}`)?.name ?? null;

export type Command = (typeof COMMANDS)[number];

/**
 * 本文がコマンドなら返す。
 * コマンドの名前で始まるのに、どのコマンドとも一致しなければ `malformed`。止めたつもりの人の `/stop 全部` や `/stop al` を、ただの文字として投稿しないため。
 */
export const parseCommand = (body: string): { command: Command } | { malformed: string } | null => {
  // `/stop all` の空白の付け間違い。
  const joined = /^\s*\/(stop|resume)[_-]?all(?![a-z0-9_/-])/i.exec(body);
  if (joined) return { malformed: joined[1]!.toLowerCase() };

  const [, word, rest] = /^\s*\/([a-z]+)(?![a-z0-9_/-])([\s\S]*)$/i.exec(body) ?? [];
  const name = word?.toLowerCase();
  if (!name || !COMMANDS.some((command) => command.name === name)) return null;
  const written = `${name}${rest!.toLowerCase()}`.trim().replace(/\s+/g, " ");
  const command = COMMANDS.find((candidate) => candidate.name === written);
  return command ? { command } : { malformed: name };
};

export type Suggestion = { value: string; label: string; description: string };

/** 補完の対象。`start` は、`@` か `/` の位置。 */
type Completion = { start: number; suggestions: Suggestion[] };

type Mentionable = { handle: string; displayName: string; kind: string };

const SUGGESTION_LIMIT = 8;

/**
 * カーソルの手前にある書きかけの `@名前` か、先頭の `/コマンド` に対する候補を返す。なければ null。
 * DM では、全ルームへのコマンドと相手だけを出す。相手がエージェントなら、エージェントへのコマンドも出す。
 */
export const complete = (text: string, caret: number, members: Mentionable[], dm = false): Completion | null => {
  const before = text.slice(0, caret);

  // 空白だけでは候補を出さない。`/stop` を選んだ直後の Enter が、`/stop all` を選んでしまうため。
  const command = /^\/([a-z]*(?: +[a-z]+)?)$/i.exec(before);
  if (command) {
    const typed = command[1]!.toLowerCase().replace(/ +/, " ");
    const toAgent = dm && members.some(({ kind }) => kind === "agent") ? AGENT_COMMANDS : [];
    const available = [...toAgent, ...COMMANDS.filter(({ all }) => all || !dm)];
    const suggestions = available.filter(({ name }) => name.startsWith(typed)).map(({ name, description }) => ({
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
    ...(!dm && members.some(({ kind }) => kind === "agent") ? [{ value: "@agents", label: "@agents", description: "ルームの全エージェント" }] : []),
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
