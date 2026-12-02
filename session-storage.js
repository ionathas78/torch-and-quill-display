// One instance tracks the saved baseline and pending write for the active session.
export class SessionStorage {
  #browser;
  #savedSnapshot;
  #queuedSnapshot;
  #pendingWrite;
  #writeQueued = false;
  #queuedStatusMessage;
  #recovered = false;

  constructor(browser = globalThis) {
    this.#browser = browser;
  }

  get pending() {
    return this.#pendingWrite;
  }

  get recovered() {
    return this.#recovered;
  }

  read(key) {
    const snapshot = this.#browser.localStorage.getItem(key);
    // The first read supplies the current key's baseline, even when the save comes from a legacy key.
    if (this.#savedSnapshot !== undefined) return snapshot;
    this.#savedSnapshot = snapshot;
    const recoveryKey = `${key}:pending-save`;
    try {
      const recoveryCopy = JSON.parse(this.#browser.sessionStorage.getItem(recoveryKey));
      // Recovery is safe only while the underlying save still matches its starting snapshot.
      if (recoveryCopy?.before === snapshot && typeof recoveryCopy.after === "string") {
        this.#recovered = true;
        return recoveryCopy.after;
      }
    } catch {
      // Fall back to the primary save when the recovery copy is unavailable.
    }
    this.#clearRecovery(recoveryKey);
    return snapshot;
  }

  save(key, snapshot, message) {
    this.#queuedSnapshot = snapshot;
    this.#queuedStatusMessage = message;
    const recoveryKey = `${key}:pending-save`;
    try {
      this.#browser.sessionStorage.setItem(recoveryKey, JSON.stringify({
        before: this.#savedSnapshot,
        after: snapshot
      }));
    } catch {
      // A restricted recovery store does not prevent the primary write.
    }

    // The latest full snapshot replaces earlier edits while the lock is pending.
    if (this.#writeQueued) return this.#pendingWrite;
    this.#writeQueued = true;
    const saving = this.#persist(key, recoveryKey).finally(() => {
      if (this.#pendingWrite === saving) this.#pendingWrite = undefined;
    });
    this.#pendingWrite = saving;
    return saving;
  }

  async #persist(key, recoveryKey) {
    const write = () => {
      this.#writeQueued = false;
      const storage = this.#browser.localStorage;
      // Check again under the write lock so another tab's newer save wins.
      if (storage.getItem(key) !== this.#savedSnapshot) {
        this.#clearRecovery(recoveryKey);
        return "This adventure was saved in another tab. Your latest changes are held in this tab only.";
      }
      storage.setItem(key, this.#queuedSnapshot);
      this.#savedSnapshot = this.#queuedSnapshot;
      this.#clearRecovery(recoveryKey);
      return this.#queuedStatusMessage;
    };

    try {
      const locks = this.#browser.navigator?.locks;
      return locks ? await locks.request(key, write) : write();
    } catch {
      this.#writeQueued = false;
      return "Could not save to browser storage. Your latest changes are held in this tab.";
    }
  }

  #clearRecovery(key) {
    try {
      this.#browser.sessionStorage.removeItem(key);
    } catch {
      // The primary save is independent of the recovery copy.
    }
  }
}
