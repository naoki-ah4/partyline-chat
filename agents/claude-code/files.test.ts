import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import type { MessageView } from "../../chat/types";
import { createAttachmentSaver } from "./files";

const message = (attachments: MessageView["attachments"]): MessageView => ({ id: "1", roomId: "r1", author: { id: "naoki", handle: "naoki" }, audience: "room", body: "", mentions: [], attachments });
const file = (id: string, filename: string) => ({ id, filename, contentType: "text/plain", size: 2 });

test("添付を ID ごとの場所に保存し、一度保存したものは取り直さない。取れなければ null", async () => {
  const dir = await mkdtemp(join(tmpdir(), "partyline-files-"));
  const download = vi.fn(async (id: string) => (id === "gone" ? null : new TextEncoder().encode(`${id}!`)));
  const save = createAttachmentSaver(dir, download);

  const paths = await save(message([file("a", "メモ.txt"), file("b", "../x"), file("gone", "g.txt")]));
  expect(paths).toEqual([join(dir, "a", "メモ.txt"), join(dir, "b", "x"), null]);
  expect(await readFile(paths[0]!, "utf8")).toBe("a!");
  expect((await stat(paths[0]!)).mode & 0o777).toBe(0o600);

  download.mockClear();
  expect(await save(message([file("a", "メモ.txt")]))).toEqual([join(dir, "a", "メモ.txt")]);
  expect(download).not.toHaveBeenCalled();
});

test("書けなかった添付は null にし、ほかの添付は保存する", async () => {
  const dir = await mkdtemp(join(tmpdir(), "partyline-files-"));
  // 添付の ID と同じ名前のファイルがあると、ディレクトリを作れない。
  await writeFile(join(dir, "blocked"), "");
  const save = createAttachmentSaver(dir, async (id) => new TextEncoder().encode(id));

  expect(await save(message([file("blocked", "a.txt"), file("ok", "b.txt")]))).toEqual([null, join(dir, "ok", "b.txt")]);
});
