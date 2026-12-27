/**
 * Decode downloaded file bytes as text for the editor.
 *
 * UTF-8 is decoded strictly first so non-UTF-8 content (e.g. windows-1251) is
 * detected instead of silently mangled. When the strict decode fails, a lenient
 * decode replaces the invalid sequences so the user can still edit, and the
 * caller is told the result is lossy (it must confirm before overwriting).
 *
 * @param {ArrayBuffer} buffer - Raw file bytes.
 * @returns {{text: string, lossy: boolean, size: number}} Decoded text, whether
 *   the decode had to replace invalid bytes, and the original byte count.
 */
export function decodeTextFile(buffer) {
  const size = buffer.byteLength;
  try {
    // Strict decode: throws on any invalid UTF-8 sequence.
    const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    return { text, lossy: false, size };
  } catch {
    // Not valid UTF-8: decode leniently so invalid bytes become U+FFFD.
    const text = new TextDecoder("utf-8").decode(buffer);
    return { text, lossy: true, size };
  }
}