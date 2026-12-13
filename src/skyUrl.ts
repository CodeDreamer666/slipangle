/** Returns the embedded sky HDRI as a base64 data URL. Babylon decodes it in memory, so no request is made
 *  (sandboxed pages may block fetches of blob: or unusual file types). */
export async function skyHdrUrl(): Promise<string> {
  const b64 = (await import('./generated/skyHdr')).default;
  return 'data:application/octet-stream;base64,' + b64;
}
