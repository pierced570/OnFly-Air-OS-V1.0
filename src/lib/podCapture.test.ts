import { describe, expect, it, vi } from 'vitest'
import {
  dataUrlToBlob,
  resolveLegToken,
  resolvePodPhotoUrl,
  storePodPhoto,
  type PodPhotoDeps,
} from '@/lib/podCapture'

const DATA_URL = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ=='
const scaled = { dataUrl: DATA_URL, width: 1280, height: 960 }

function deps(over: Partial<PodPhotoDeps>): PodPhotoDeps {
  return {
    downscale: async () => scaled,
    canUpload: () => false,
    upload: async () => {
      throw new Error('upload should not be called')
    },
    ...over,
  }
}

describe('storePodPhoto', () => {
  it('keeps a downscaled data URL when storage is not configured (mock mode)', async () => {
    const r = await storePodPhoto(
      { tripId: 't1', file: new Blob(['x']) },
      deps({}),
    )
    expect(r.photo).toEqual({ kind: 'inline', data_url: DATA_URL })
    expect(r.previewUrl).toBe(DATA_URL)
    expect(r.uploadFailed).toBe(false)
  })

  it('uploads the downscaled JPEG to trip-docs when storage is available', async () => {
    const upload = vi.fn(async (input: { tripId: string; file: File }) => {
      expect(input.tripId).toBe('t1')
      expect(input.file.type).toBe('image/jpeg')
      expect(input.file.name).toMatch(/^pod_\d+\.jpg$/)
      return { bucket: 'trip-docs', path: 't1/pod/1_pod.jpg' }
    })
    const r = await storePodPhoto(
      { tripId: 't1', file: new Blob(['x']) },
      deps({ canUpload: () => true, upload }),
    )
    expect(upload).toHaveBeenCalledOnce()
    expect(r.photo).toEqual({
      kind: 'storage',
      bucket: 'trip-docs',
      path: 't1/pod/1_pod.jpg',
    })
    expect(r.previewUrl).toBe(DATA_URL)
  })

  it('falls back to the inline photo when the upload fails (no signal)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const r = await storePodPhoto(
      { tripId: 't1', file: new Blob(['x']) },
      deps({
        canUpload: () => true,
        upload: async () => {
          throw new Error('network')
        },
      }),
    )
    expect(r.photo.kind).toBe('inline')
    expect(r.uploadFailed).toBe(true)
    warn.mockRestore()
  })

  it('surfaces a photo that cannot be read', async () => {
    await expect(
      storePodPhoto(
        { tripId: 't1', file: new Blob(['x']) },
        deps({
          downscale: async () => {
            throw new Error('Could not read that photo. Please take it again.')
          },
        }),
      ),
    ).rejects.toThrow(/Could not read/)
  })
})

describe('photo helpers', () => {
  it('turns a data URL back into a typed blob', () => {
    const blob = dataUrlToBlob(DATA_URL)
    expect(blob.type).toBe('image/jpeg')
    expect(blob.size).toBeGreaterThan(0)
  })

  it('resolves inline photos directly and storage refs to null without Supabase', async () => {
    expect(await resolvePodPhotoUrl(null)).toBeNull()
    expect(
      await resolvePodPhotoUrl({ kind: 'inline', data_url: DATA_URL }),
    ).toBe(DATA_URL)
    expect(
      await resolvePodPhotoUrl({ kind: 'storage', bucket: 'trip-docs', path: 'a/b.jpg' }),
    ).toBeNull()
  })
})

describe('resolveLegToken', () => {
  it('is a miss in mock mode when the token is not on this device', async () => {
    expect(await resolveLegToken('del-does-not-exist')).toBeNull()
    expect(await resolveLegToken('  ')).toBeNull()
  })

  it('asks the remote loader only when the token is not local', async () => {
    const hit = { trip: { id: 't' }, leg: { id: 'l' } } as never
    const remote = vi.fn(async () => hit)
    expect(await resolveLegToken('trk-remote-only', remote)).toBe(hit)
    expect(remote).toHaveBeenCalledWith('trk-remote-only')
  })

  it('treats a failing remote lookup as not found', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(
      await resolveLegToken('trk-x', async () => {
        throw new Error('offline')
      }),
    ).toBeNull()
    warn.mockRestore()
  })
})
