/**
 * Recover the desk client key after hydrate.
 * trips.client_id is a UUID and can be null when the directory row
 * was never linked. Quick Dispatch keeps the original key on session_meta.
 */
export function restoredTripClientId(
  rowClientId: unknown,
  meta: Record<string, unknown> | null | undefined,
): string | undefined {
  if (typeof rowClientId === 'string' && rowClientId.trim()) {
    return rowClientId.trim()
  }
  const record = meta ?? {}
  if (typeof record.client_key === 'string' && record.client_key.trim()) {
    return record.client_key.trim()
  }
  const quick = record.quick
  if (quick && typeof quick === 'object') {
    const clientId = (quick as { client_id?: unknown }).client_id
    if (typeof clientId === 'string' && clientId.trim()) return clientId.trim()
  }
  return undefined
}
