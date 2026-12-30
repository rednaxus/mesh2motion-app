import { AnimationClip, VectorKeyframeTrack } from 'three'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { build_api_files } from '../../api/StaticApi'
import { DOMUtilities } from '../DOMUtilities'
import { AnimationUtility } from '../processes/animations-listing/AnimationUtility'
import { RigConfig } from '../RigConfig'
import { type CustomRig } from './CustomRig'
import { CustomRigRegistry } from './CustomRigRegistry'
import { CustomRigStore } from './CustomRigStore'

const rig: CustomRig = {
  id: 'custom:test',
  name: '<b>Crab</b>',
  position_tracking_bone_name: 'Hips',
  bone_names: ['Hips'],
  height: 1,
  skeleton_glb: new ArrayBuffer(4),
  clips: [{ name: 'Walk', glb: new ArrayBuffer(4), frame_count: 2, duration: 1 }]
}

describe('CustomRigRegistry', () => {
  let revoke: ReturnType<typeof vi.fn>

  beforeEach(() => {
    let count = 0
    revoke = vi.fn()
    URL.createObjectURL = () => `blob:test/${count++}`
    URL.revokeObjectURL = revoke as unknown as typeof URL.revokeObjectURL
    vi.spyOn(CustomRigStore, 'save').mockResolvedValue()
    vi.spyOn(CustomRigStore, 'delete').mockResolvedValue()
  })

  afterEach(async () => {
    await CustomRigRegistry.remove(rig.id)
    vi.restoreAllMocks()
  })

  it('finds a custom rig by key without adding it to the built-in rigs', async () => {
    const api_before = Object.keys(build_api_files())
    expect(await CustomRigRegistry.add(rig)).toBe(true)
    const entry = RigConfig.by_key(rig.id)
    expect(entry?.rig_file).toMatch(/^blob:/)
    expect(entry?.animations[0].file).toMatch(/^blob:/)
    expect(RigConfig.all).not.toContain(entry)
    expect(Object.keys(build_api_files())).toEqual(api_before)
  })

  it('releases its files when removed', async () => {
    await CustomRigRegistry.add(rig)
    await CustomRigRegistry.remove(rig.id)
    expect(RigConfig.by_key(rig.id)).toBeUndefined()
    expect(revoke).toHaveBeenCalledTimes(2)
  })

  it('keeps the rig for this visit when it cannot be saved', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(CustomRigStore, 'save').mockRejectedValue(new Error('full'))
    expect(await CustomRigRegistry.add(rig)).toBe(false)
    expect(RigConfig.by_key(rig.id)).toBeDefined()
  })

  it('is only listed in a skeleton dropdown that asks for it', async () => {
    await CustomRigRegistry.add(rig)
    const select = document.createElement('select')
    DOMUtilities.populate_skeleton_select(select)
    expect(select.querySelector('optgroup')).toBeNull()
    DOMUtilities.populate_skeleton_select(select, true, true)
    expect(select.querySelector('optgroup option')?.textContent).toBe(rig.name)
  })
})

describe('position tracking bone', () => {
  it('keeps position keys when the bone name has capitals', () => {
    const clip = new AnimationClip('Walk', 1, [
      new VectorKeyframeTrack('Hips.position', [0], [0, 1, 0]),
      new VectorKeyframeTrack('Leg.position', [0], [0, 1, 0])
    ])
    AnimationUtility.clean_track_data([clip], 'Hips')
    expect(clip.tracks.map(track => track.name)).toEqual(['Hips.position'])
  })
})
