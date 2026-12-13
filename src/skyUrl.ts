/** Loads the embedded sky HDRI and returns a blob URL Babylon can read. */
export async function skyHdrUrl(): Promise<string> {
  const b64 = (await import('./generated/skyHdr')).default;
  const bin = atob(b64); const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
}
