import { access, mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { MessageView } from "../../chat/types";

/**
 * 添付を `<dir>/<添付の ID>/<ファイル名>` に保存する。一度保存したものは取り直さない。消すことはしない。
 * ファイル名はサーバーが確かめているが、ここでも区切りを取り除いてから使う。
 * 取れなかったものと書けなかったものは null にする。1件の失敗で、本文や他の添付を渡せなくならないように。
 */
export const createAttachmentSaver =
  (dir: string, download: (attachmentId: string) => Promise<Uint8Array | null>) =>
  (message: MessageView): Promise<(string | null)[]> =>
    Promise.all(
      message.attachments.map(async ({ id, filename }) => {
        const name = basename(filename);
        const path = join(dir, id, name === "" || name === "." || name === ".." ? "file" : name);
        if (await access(path).then(() => true, () => false)) return path;
        const data = await download(id);
        if (!data) return null;
        try {
          await mkdir(join(dir, id), { recursive: true, mode: 0o700 });
          await writeFile(path, data, { mode: 0o600 });
          return path;
        } catch (error) {
          console.error(error);
          return null;
        }
      }),
    );
