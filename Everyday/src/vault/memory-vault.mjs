// The smallest possible vault. Used by the tests to prove that the broker
// depends only on the four-method vault interface: get, set, list, delete.
export class MemoryVault {
  #entries = new Map();

  async get(ref) {
    return this.#entries.get(ref) ?? null;
  }

  async set(ref, entry) {
    this.#entries.set(ref, structuredClone(entry));
  }

  async list() {
    return [...this.#entries.keys()].sort();
  }

  async delete(ref) {
    return this.#entries.delete(ref);
  }
}
