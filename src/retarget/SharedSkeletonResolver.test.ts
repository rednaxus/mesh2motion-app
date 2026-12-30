import { describe, it, expect } from 'vitest'
import {
  Bone, BufferGeometry, Float32BufferAttribute, Matrix4, MeshBasicMaterial, Scene, Skeleton, SkinnedMesh,
  Uint8BufferAttribute, Vector3
} from 'three'
import { SharedSkeletonResolver } from './SharedSkeletonResolver'

/** hips -> spine -> head, each one unit above the last */
function make_scene (): { scene: Scene, hips: Bone, spine: Bone, head: Bone } {
  const [hips, spine, head] = ['hips', 'spine', 'head'].map((name) => {
    const bone = new Bone()
    bone.name = name
    bone.position.y = 1
    return bone
  })
  const scene = new Scene()
  scene.add(hips)
  hips.add(spine)
  spine.add(head)
  scene.updateMatrixWorld(true)
  return { scene, hips, spine, head }
}

/** One vertex per bone, fully weighted to it */
function make_geometry (bone_count: number): BufferGeometry {
  const slots = Array.from({ length: bone_count }, (_, index) => index)
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute(slots.flatMap((slot) => [1, slot, 0]), 3))
  geometry.setAttribute('skinIndex', new Uint8BufferAttribute(slots.flatMap((slot) => [slot, 0, 0, 0]), 4))
  geometry.setAttribute('skinWeight', new Float32BufferAttribute(slots.flatMap(() => [1, 0, 0, 0]), 4))
  return geometry
}

function add_mesh (scene: Scene, bones: Bone[], geometry: BufferGeometry = make_geometry(bones.length)): SkinnedMesh {
  const mesh = new SkinnedMesh(geometry, new MeshBasicMaterial())
  scene.add(mesh)
  mesh.bind(new Skeleton(bones), new Matrix4())
  return mesh
}

function skinned_positions (mesh: SkinnedMesh): number[] {
  const positions: number[] = []
  for (let vertex = 0; vertex < mesh.geometry.getAttribute('position').count; vertex++) {
    positions.push(...mesh.getVertexPosition(vertex, new Vector3()).toArray())
  }
  return positions
}

function expect_same_positions (actual: number[], expected: number[]): void {
  expect(actual).toHaveLength(expected.length)
  actual.forEach((value, index) => { expect(value).toBeCloseTo(expected[index]) })
}

describe('SharedSkeletonResolver', () => {
  it('binds meshes with partial skeletons to one full skeleton without deforming them', () => {
    const { scene, hips, spine, head } = make_scene()
    const shirt = add_mesh(scene, [head, spine])
    const shorts = add_mesh(scene, [spine, hips])

    // pose it, so a vertex that ends up on the wrong bone moves
    spine.rotation.z = 0.7
    head.rotation.x = 0.4
    scene.updateMatrixWorld(true)
    const before = [skinned_positions(shirt), skinned_positions(shorts)]

    expect(SharedSkeletonResolver.unify_skeletons(scene)).toBe(true)

    expect(shirt.skeleton).toBe(shorts.skeleton)
    expect(shirt.skeleton.bones).toEqual([hips, spine, head])
    expect_same_positions(skinned_positions(shirt), before[0])
    expect_same_positions(skinned_positions(shorts), before[1])
  })

  it('handles meshes that share a geometry but not a bone order', () => {
    const { scene, hips, spine, head } = make_scene()
    const geometry = make_geometry(2)
    const first = add_mesh(scene, [head, spine], geometry)
    const second = add_mesh(scene, [spine, hips], geometry)
    spine.rotation.z = 0.7
    scene.updateMatrixWorld(true)
    const before = [skinned_positions(first), skinned_positions(second)]

    SharedSkeletonResolver.unify_skeletons(scene)

    expect_same_positions(skinned_positions(first), before[0])
    expect_same_positions(skinned_positions(second), before[1])
  })

  it('leaves meshes alone when they were bound in different poses', () => {
    const { scene, hips, spine, head } = make_scene()
    const first = add_mesh(scene, [hips, spine])
    spine.rotation.z = 0.7
    scene.updateMatrixWorld(true)
    const second = add_mesh(scene, [spine, head])
    const skeletons = [first.skeleton, second.skeleton]

    expect(SharedSkeletonResolver.unify_skeletons(scene)).toBe(false)
    expect([first.skeleton, second.skeleton]).toEqual(skeletons)
    expect(first.skeleton).not.toBe(second.skeleton)
  })

  it('does nothing when there is nothing to combine', () => {
    const { scene, hips, spine } = make_scene()
    const mesh = add_mesh(scene, [hips, spine])
    const skeleton = mesh.skeleton
    expect(SharedSkeletonResolver.unify_skeletons(scene)).toBe(false)

    add_mesh(scene, [hips, spine])
    expect(SharedSkeletonResolver.unify_skeletons(scene)).toBe(false)
    expect(mesh.skeleton).toBe(skeleton)
  })
})
