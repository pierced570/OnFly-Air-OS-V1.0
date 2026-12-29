import { describe, expect, it } from 'vitest'
import { clientCargoLines } from './clientCargoLines'

describe('clientCargoLines', () => {
  it('gives sizes and weights, and none of the words around them', () => {
    expect(clientCargoLines('48x40x36 @ 400ea\nZulu quoted 5200, try to get 5000. Do not use Larry.')).toEqual([
      '48 x 40 x 36 in, 400 lb',
    ])
  })

  it('says nothing when the notes hold no sizes', () => {
    for (const notes of [null, '', 'Two boxes. Operator quoted 5200, try to get 5000', 'PAX: 2, call at 0300']) {
      expect(clientCargoLines(notes)).toEqual([])
    }
  })
})
