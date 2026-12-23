/** Saves bytes or text as a file through the browser's download. */
export function downloadFile(data: Blob | string | Uint8Array, name: string, type = 'application/json'): void {
  const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data as BlobPart], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
