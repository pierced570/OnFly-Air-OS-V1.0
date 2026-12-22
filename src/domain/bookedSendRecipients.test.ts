import { describe, expect, it } from 'vitest'
import {
  bookedInvoiceSelection,
  bookedTrackerSelection,
  bookedTripClientKey,
} from '@/domain/bookedSendRecipients'

describe('bookedInvoiceSelection', () => {
  it('keeps the Quick Dispatch invoice address when the directory is empty', () => {
    expect(
      bookedInvoiceSelection({
        invoiceEmail: 'RocketBoy118@yahoo.com',
        ccEmails: ['pierce.demetriades@gmail.com'],
        bcc: ['info@onflyair.com'],
      }),
    ).toEqual({
      to: ['rocketboy118@yahoo.com'],
      cc: ['pierce.demetriades@gmail.com'],
      bcc: ['info@onflyair.com'],
    })
  })

  it('does not repeat an address that is already on To', () => {
    expect(
      bookedInvoiceSelection({
        directoryTo: ['ap@client.com'],
        invoiceEmail: 'ap@client.com',
        ccEmails: ['ap@client.com', 'ops@client.com'],
      }),
    ).toEqual({
      to: ['ap@client.com'],
      cc: ['ops@client.com'],
      bcc: [],
    })
  })
})

describe('bookedTrackerSelection', () => {
  it('uses the ETA addresses typed on Quick Dispatch', () => {
    expect(
      bookedTrackerSelection({
        etaEmails: ['pierce@onflyair.com', ''],
      }).to,
    ).toEqual(['pierce@onflyair.com'])
  })
})

describe('bookedTripClientKey', () => {
  it('falls back to the Quick Dispatch client id', () => {
    expect(
      bookedTripClientKey({
        client_id: null,
        quick: { client_id: 'client-854dd864' },
      }),
    ).toBe('client-854dd864')
  })
})
