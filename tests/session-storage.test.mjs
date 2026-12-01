import assert from "node:assert/strict";
import { test } from "node:test";
import { SessionStorage } from "../session-storage.js";

function memoryStorage() {
  const entries = new Map();
  return {
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: key => entries.delete(key)
  };
}

const key = "adventure";
const recoveryKey = `${key}:pending-save`;

test("one queued lock writes the latest snapshot and clears recovery after saving", async () => {
  const localStorage = memoryStorage();
  const sessionStorage = memoryStorage();
  let release;
  const locks = {
    request(name, write) {
      assert.equal(name, key);
      assert.equal(release, undefined);
      return new Promise(resolve => {
        release = () => resolve(write());
      });
    }
  };
  const store = new SessionStorage({ localStorage, sessionStorage, navigator: { locks } });
  assert.equal(store.read(key), null);
  const saving = store.save(key, "first", "First edit");
  assert.equal(store.save(key, "second", "Second edit"), saving);
  assert.equal(store.pending, saving);
  assert.equal(localStorage.getItem(key), null);
  assert.deepEqual(JSON.parse(sessionStorage.getItem(recoveryKey)), { before: null, after: "second" });

  release();
  assert.equal(await saving, "Second edit");
  assert.equal(store.pending, undefined);
  assert.equal(localStorage.getItem(key), "second");
  assert.equal(sessionStorage.getItem(recoveryKey), null);
});

test("failed writes leave a recovery copy and reading a legacy key keeps the current baseline", async () => {
  const localStorage = memoryStorage();
  const sessionStorage = memoryStorage();
  localStorage.setItem("legacy", "old save");
  const blockedStorage = { ...localStorage, setItem: () => { throw new Error("Storage unavailable"); } };
  const store = new SessionStorage({ localStorage: blockedStorage, sessionStorage });
  assert.equal(store.read(key), null);
  assert.equal(store.read("legacy"), "old save");
  assert.match(await store.save(key, "draft", "Saved"), /Could not save/);
  assert.equal(store.pending, undefined);

  const reopened = new SessionStorage({ localStorage, sessionStorage });
  assert.equal(reopened.read(key), "draft");
  assert.equal(reopened.recovered, true);
  const first = reopened.save(key, "recovered", "Saved");
  const second = reopened.save(key, "new edit", "Saved again");
  assert.equal(await first, "Saved");
  assert.equal(await second, "Saved again");
  assert.equal(localStorage.getItem(key), "new edit");
  assert.equal(sessionStorage.getItem(recoveryKey), null);
});

test("another tab's saved snapshot wins a conflict", async () => {
  const localStorage = memoryStorage();
  const sessionStorage = memoryStorage();
  localStorage.setItem(key, "baseline");
  const store = new SessionStorage({ localStorage, sessionStorage });
  assert.equal(store.read(key), "baseline");
  localStorage.setItem(key, "other tab");

  assert.match(await store.save(key, "local edit", "Saved"), /saved in another tab/);
  assert.equal(localStorage.getItem(key), "other tab");
  assert.equal(sessionStorage.getItem(recoveryKey), null);
});
