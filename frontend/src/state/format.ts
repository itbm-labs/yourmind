/** A file size for display, such as `12 B`, `3.4 KB`, or `5.6 MB`. */
export function formatFileSize(bytes = 0): string {
  if (bytes < 1024) return `${Math.max(0, bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
