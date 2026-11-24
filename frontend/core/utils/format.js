const BYTES_PER_UNIT = 1024;
const UNITS = ["B", "KB", "MB", "GB", "TB"];

/**
 * Format a byte count as a short human-readable string (base 2 units).
 *
 * Shared by the upload monitor, the archive modal and the quota widget so the
 * whole UI renders sizes consistently.
 *
 * @param {number} value - Byte count.
 * @returns {string} Formatted value, e.g. "512 B", "1.5 MB".
 */
export const formatBytes = (value) => {
  const bytes = Number(value) || 0;
  if (bytes <= 0) {
    return "0 B";
  }
  const exponent = Math.min(
    UNITS.length - 1,
    Math.floor(Math.log(bytes) / Math.log(BYTES_PER_UNIT)),
  );
  return `${(bytes / (BYTES_PER_UNIT ** exponent)).toFixed(exponent === 0 ? 0 : 1)} ${UNITS[exponent]}`;
};
