// One instance tracks the saved baseline and pending write for the active session.
export class SessionStorage {
  #browser;
  #snapshot;
  #pendingSnapshot;
  #pending;
  #queued = false;
  #message;
  #recovered = false;

  constructor(browser = globalThis) {
    this.#browser = browser;
  }

  get pending() {
    return this.#pending;
  }

  get recovered() {
    return this.#recovered;
  }

  read(key) {
    const snapshot = this.#browser.localStorage.getItem(key);
    // Session reads the current key first and may then read a legacy key.
    if (this.#snapshot !== undefined) return snapshot;
    this.#snapshot = snapshot;
    const recoveryKey = `${key}:pending-save`;
    try {
      const pending = JSON.parse(this.#browser.sessionStorage.getItem(recoveryKey));
      if (pending?.before === snapshot && typeof pending.after === "string") {
        this.#recovered = true;
        return pending.after;
      }
    } catch {
      // Fall back to the primary save when the recovery copy is unavailable.
    }
    this.#clearRecovery(recoveryKey);
    return snapshot;
  }

  save(key, snapshot, message) {
    this.#pendingSnapshot = snapshot;
    this.#message = message;
    const recoveryKey = `${key}:pending-save`;
    try {
      this.#browser.sessionStorage.setItem(recoveryKey, JSON.stringify({
        before: this.#snapshot,
        after: snapshot
      }));
    } catch {
      // A restricted recovery store does not prevent the primary write.
    }

    // The latest full snapshot replaces earlier edits while the lock is pending.
    if (this.#queued) return this.#pending;
    this.#queued = true;
    const saving = this.#persist(key, recoveryKey).finally(() => {
      if (this.#pending === saving) this.#pending = undefined;
    });
    this.#pending = saving;
    return saving;
  }

  async #persist(key, recoveryKey) {
    const write = () => {
      this.#queued = false;
      const storage = this.#browser.localStorage;
      if (storage.getItem(key) !== this.#snapshot) {
        this.#clearRecovery(recoveryKey);
        return "This adventure was saved in another tab. Your latest changes are held in this tab only.";
      }
      storage.setItem(key, this.#pendingSnapshot);
      this.#snapshot = this.#pendingSnapshot;
      this.#clearRecovery(recoveryKey);
      return this.#message;
    };

    try {
      const locks = this.#browser.navigator?.locks;
      return locks ? await locks.request(key, write) : write();
    } catch {
      this.#queued = false;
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
