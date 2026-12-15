/**
 * Downloads a file the server builds (B-06 export service): the request goes
 * to an `/api/exports/...` route, which journals the export, and the answer
 * is saved under the name the server gives (`Content-Disposition`), or
 * `fallbackName`. Rejects when the server refuses, so the screen can say so.
 */
export async function downloadFromServer(url: string, fallbackName: string): Promise<void> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed: ${res.status}`);
  const fileName =
    /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? fallbackName;
  const href = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = href;
  a.download = fileName;
  document.body.append(a);
  a.click();
  a.remove();
  // Revoke after the click is handled; revoking at once can cancel the download in some browsers.
  setTimeout(() => URL.revokeObjectURL(href), 0);
}
