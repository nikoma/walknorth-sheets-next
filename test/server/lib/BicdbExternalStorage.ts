import { BicdbExternalStorage } from "app/server/lib/BicdbExternalStorage";

import { strict as assert } from "node:assert";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("BicdbExternalStorage", function() {
  const connectionString = process.env.GRIST_BICDB_TEST_URL;
  this.timeout(20000);

  it("preserves complete versions across connections and rolls back failed uploads", async function() {
    if (!connectionString) { this.skip(); }
    const dir = await mkdtemp(join(tmpdir(), "grist-bicdb-"));
    const source = join(dir, "source");
    const target = join(dir, "target");
    const key = `test/${randomUUID()}`;
    let store = new BicdbExternalStorage(connectionString);
    try {
      await store.initialize();
      const data = randomBytes(2 * 1024 * 1024 + 1);
      const metadata = { n: 12, label: "checkpoint" };
      await writeFile(source, data);
      const first = await store.upload(key, source, metadata);
      await writeFile(source, "");
      const second = await store.upload(key, source);
      await assert.rejects(store.upload(key, join(dir, "missing")), { code: "ENOENT" });

      await store.close();
      store = new BicdbExternalStorage(connectionString);
      assert.deepEqual((await store.versions(key)).map(v => v.snapshotId), [second, first]);
      assert.deepEqual((await store.head(key, first))?.metadata, metadata);
      assert.equal(await store.download(key, target, first), first);
      assert.deepEqual(await readFile(target), data);
      assert.equal(await store.download(key, target), second);
      assert.equal((await readFile(target)).length, 0);

      await store.remove(key, [second]);
      assert.equal((await store.head(key))?.snapshotId, first);
      await store.remove(key);
      assert.equal(await store.exists(key), false);
    } finally {
      try {
        await store.remove(key);
      } finally {
        await store.close();
        await rm(dir, { recursive: true, force: true });
      }
    }
  });
});
