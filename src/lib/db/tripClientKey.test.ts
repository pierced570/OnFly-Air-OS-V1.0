import { describe, expect, it } from 'vitest'
import { restoredTripClientId } from '@/lib/db/tripClientKey'

describe('restoredTripClientId', () => {
  it('keeps the database client id when present', () => {
    expect(
      restoredTripClientId('uuid-1', {
        client_key: 'client-local',
        quick: { client_id: 'client-quick' },
      }),
    ).toBe('uuid-1')
  })

  it('restores the Quick Dispatch client when the trip row lost client_id', () => {
    expect(
      restoredTripClientId(null, {
        quick: { client_id: 'client-854dd864' },
      }),
    ).toBe('client-854dd864')
  })
})
