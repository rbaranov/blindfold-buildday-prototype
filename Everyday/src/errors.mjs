// One error type for everything a user or an agent can cause.
// `code` is stable and machine-readable, `hint` says what to do next.
export class BlindfoldError extends Error {
  constructor(code, message, hint) {
    super(message);
    this.name = 'BlindfoldError';
    this.code = code;
    this.hint = hint;
  }

  toJSON() {
    return { error: this.code, message: this.message, ...(this.hint ? { hint: this.hint } : {}) };
  }
}
