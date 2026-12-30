import { describe, it, expect } from 'vitest'
import { BufferGeometry, Float32BufferAttribute, LoadingManager, Matrix4, TextureLoader, Uint16BufferAttribute } from 'three'
import { FBXTreeParser } from './FBXTreeParser'

/** One vertex, influenced by the four clusters passed in. */
function make_skinned_geometry (cluster_indices: number[], weights: number[]): BufferGeometry {
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute([0, 0, 0], 3))
  geometry.setAttribute('skinIndex', new Uint16BufferAttribute(cluster_indices, 4))
  geometry.setAttribute('skinWeight', new Float32BufferAttribute(weights, 4))
  return geometry
}

function make_parser (): FBXTreeParser {
  return new FBXTreeParser(new TextureLoader(), new LoadingManager())
}

describe('FBXTreeParser.remapSkinIndices', () => {
  it('points skin indices at the compacted bone list', () => {
    // cluster 1 had no bone in the file, so clusters 0, 2 and 3 shifted down
    const geometry = make_skinned_geometry([0, 2, 3, 0], [0.25, 0.25, 0.25, 0.25])

    make_parser().remapSkinIndices(geometry, [0, -1, 1, 2])

    expect(Array.from(geometry.attributes.skinIndex.array)).toEqual([0, 1, 2, 0])
  })

  it('drops influences of a missing bone and renormalizes what is left', () => {
    const geometry = make_skinned_geometry([0, 1, 2, 0], [0.5, 0.25, 0.25, 0])

    make_parser().remapSkinIndices(geometry, [0, -1, 1, 2])

    expect(Array.from(geometry.attributes.skinIndex.array)).toEqual([0, 0, 1, 0])

    const weights = Array.from(geometry.attributes.skinWeight.array)
    expect(weights[0]).toBeCloseTo(2 / 3)
    expect(weights[1]).toBe(0)
    expect(weights[2]).toBeCloseTo(1 / 3)
    expect(weights[0] + weights[1] + weights[2] + weights[3]).toBeCloseTo(1)
  })

  it('leaves an unweighted vertex alone', () => {
    const geometry = make_skinned_geometry([0, 0, 0, 0], [0, 0, 0, 0])

    make_parser().remapSkinIndices(geometry, [0, 1])

    expect(Array.from(geometry.attributes.skinWeight.array)).toEqual([0, 0, 0, 0])
  })
})

describe('FBXTreeParser.buildSkeleton', () => {
  it('gives meshes that share a bone the same instance', () => {
    const raw_bone = (ID: number): object => ({ ID, transformLink: new Matrix4() })
    const skeletons: Record<string, { rawBones: object[], bones: unknown[] }> = {
      1: { rawBones: [raw_bone(10)], bones: [] },
      2: { rawBones: [raw_bone(20), raw_bone(21)], bones: [] }
    }

    const bone = make_parser().buildSkeleton({ parents: [{ ID: 10 }, { ID: 21 }] }, skeletons, 5, 'Hips')

    expect(bone?.name).toBe('Hips')
    expect(bone?.children).toHaveLength(0)
    expect(skeletons[1].bones[0]).toBe(bone)
    expect(skeletons[2].bones[1]).toBe(bone)
  })

  it('returns null for a node no skin uses', () => {
    expect(make_parser().buildSkeleton({ parents: [{ ID: 10 }] }, {}, 5, 'Hips')).toBeNull()
  })
})
