// Finds secret values in text a model could read, and removes them from text
// that is about to be returned. Looks for the raw value and for its base64,
// base64url, hex and URL-encoded forms. Partial or otherwise transformed
// values are not detected: the main defence is that values never travel
// through tool results at all; this is the second layer.

export function encodings(value) {
  const buf = Buffer.from(String(value), 'utf8');
  const forms = {
    raw: String(value),
    base64: buf.toString('base64'),
    base64url: buf.toString('base64url'),
    hex: buf.toString('hex'),
    urlencoded: encodeURIComponent(String(value)),
  };
  // base64 of a value embedded in a longer string shifts by alignment; the
  // unpadded prefix still matches when the value starts the encoded block.
  forms.base64 = forms.base64.replace(/=+$/, '');
  return forms;
}

/**
 * @param {Record<string, string>} surfaces name -> text
 * @param {{ref: string, value: string}[]} secrets
 * @returns {{surface: string, ref: string, form: string}[]}
 */
export function scan(surfaces, secrets) {
  const findings = [];
  for (const [surface, text] of Object.entries(surfaces)) {
    if (!text) continue;
    for (const { ref, value } of secrets) {
      if (!value) continue;
      const seen = new Set();
      for (const [form, needle] of Object.entries(encodings(value))) {
        if (needle.length < 8 || seen.has(needle)) continue;
        seen.add(needle);
        if (text.includes(needle)) findings.push({ surface, ref, form });
      }
    }
  }
  return findings;
}

/** Replace every known secret value (in any detected form) with its reference. */
export function redact(text, secrets) {
  let out = String(text ?? '');
  for (const { ref, value } of secrets) {
    if (!value) continue;
    for (const needle of new Set(Object.values(encodings(value)))) {
      if (needle.length < 8) continue;
      out = out.split(needle).join(`[${ref}]`);
    }
  }
  return out;
}
