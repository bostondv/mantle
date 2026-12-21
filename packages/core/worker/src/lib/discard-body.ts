/**
 * Cancels a request body that nobody read, before the response that answers the request goes out. Left unread, the runtime
 * reads the rest of the body after the response was sent and logs "Can't read from request stream". The usual cases are a
 * refusal before the handler runs (a stale cookie's household, the gate, a CSRF or size refusal). A body that was read, or is
 * held by a reader, is left alone.
 */
export async function discardBody(request: Request): Promise<void> {
  if (request.bodyUsed || request.body === null || request.body.locked) return;
  // a cancel fails only when the stream has already errored: there is nothing left to discard
  await request.body.cancel().catch(() => {});
}
