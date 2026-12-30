// In the existing public asset Worker, after its access checks and OPTIONS
// handler, call: const response = await readPatch(request, env.BUCKET);
// if (response) return response; Otherwise keep the existing routing.
export async function readPatch(request, bucket) {
  const key = new URL(request.url).pathname.slice(1);
  if (
    !["GET", "HEAD"].includes(request.method) ||
    !/^patches\/(?:[\w.-]+\.zip|inventory\/[a-f0-9]{64}\.json)$/.test(key)
  )
    return null;
  const headers = new Headers({
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Expose-Headers":
      "Content-Length, Content-Range, Accept-Ranges, ETag",
    "Accept-Ranges": "bytes",
    "Content-Type": key.endsWith(".zip")
      ? "application/zip"
      : "application/json",
  });
  const head = await bucket.head(key);
  if (!head) return new Response(null, { status: 404, headers });
  headers.set("ETag", head.httpEtag);
  headers.set("Cache-Control", "public, max-age=31536000, immutable");
  headers.set("Content-Length", String(head.size));
  if (request.method === "HEAD") return new Response(null, { headers });
  const match = /^bytes=(\d+)-(\d*)$/.exec(request.headers.get("Range") ?? "");
  const ifRange = request.headers.get("If-Range");
  let range;
  if (match && (!ifRange || ifRange === head.httpEtag)) {
    const offset = Number(match[1]);
    const end = match[2]
      ? Math.min(Number(match[2]), head.size - 1)
      : head.size - 1;
    if (offset > end) {
      headers.set("Content-Range", "bytes */" + head.size);
      headers.delete("Content-Length");
      headers.set("Cache-Control", "no-store");
      return new Response(null, { status: 416, headers });
    }
    range = { offset, length: end - offset + 1 };
    headers.set("Content-Length", String(range.length));
    headers.set("Content-Range", `bytes ${offset}-${end}/${head.size}`);
    headers.set("Cache-Control", "no-store");
  }
  const object = await bucket.get(key, {
    ...(range ? { range } : {}),
    onlyIf: { etagMatches: head.etag },
  });
  if (!object?.body) return new Response(null, { status: 503 });
  return new Response(object.body, { headers, status: range ? 206 : 200 });
}
