// drizzle-kit が生成した SQL を、Durable Object の起動時に流せる形にまとめる。
// drizzle-kit が出す migrations.js は .sql を直接 import するので、Vite では使わずここで組み立てる。

import journal from "./migrations/meta/_journal.json";

const files = import.meta.glob<string>("./migrations/*.sql", {
  query: "?raw",
  import: "default",
  eager: true,
});

/** キーは drizzle の migrator が期待する m0000, m0001, ... の形。 */
const migrations = Object.fromEntries(
  Object.entries(files).map(([path, sql]) => [`m${path.match(/\/(\d{4})_[^/]*\.sql$/)![1]}`, sql]),
);

export default { journal, migrations };
