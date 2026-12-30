import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  AnimationClip, AnimationMixer, Bone, BufferGeometry, Float32BufferAttribute, Group, Matrix4, MeshBasicMaterial, Object3D,
  Quaternion, QuaternionKeyframeTrack, Skeleton, SkinnedMesh, Uint16BufferAttribute, Vector3, VectorKeyframeTrack
} from 'three'
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { describe, expect, it } from 'vitest'
import { CustomRigError, CustomRigImporter } from './CustomRigImporter'

const load = async (glb: ArrayBuffer): Promise<GLTF> => await new GLTFLoader().parseAsync(glb, '')

function world_positions (scene: Object3D, names: string[]): Vector3[] {
  scene.updateMatrixWorld(true)
  return names.map(name => (scene.getObjectByName(name) as Object3D).getWorldPosition(new Vector3()))
}

function expect_close (actual: Vector3[], expected: Vector3[], tolerance = 1e-3): void {
  actual.forEach((position, i) => { expect(position.distanceTo(expected[i])).toBeLessThan(tolerance) })
}

const names = ['root', 'Hips', 'spine', 'leg_l']

/** Z-up, centimeter-like armature, with an extra node between two bones */
function make_scene (): { scene: Group, armature: Object3D, bones: Bone[] } {
  const scene = new Group()
  const armature = new Object3D()
  armature.name = 'Armature'
  armature.rotation.x = -Math.PI / 2
  armature.scale.setScalar(0.01)
  const bones = names.map(name => { const bone = new Bone(); bone.name = name; return bone })
  const [root, hips, spine, leg] = bones
  hips.position.set(0, 0, 100)
  hips.rotation.set(0.3, 0, 0.2)
  const between = new Group()
  between.name = 'between'
  between.position.set(0, 5, 0)
  between.rotation.y = 0.4
  spine.position.set(0, 0, 40)
  leg.position.set(10, 0, -50)
  root.add(hips)
  hips.add(between, leg)
  between.add(spine)
  armature.add(root)
  scene.add(armature)
  scene.updateMatrixWorld(true)
  return { scene, armature, bones }
}

function make_clip (name = 'Move'): AnimationClip {
  const turn = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 1.2)
  return new AnimationClip(name, 1, [
    new VectorKeyframeTrack('Hips.position', [0, 1], [0, 0, 100, 30, 0, 120]),
    new QuaternionKeyframeTrack('Hips.quaternion', [0, 0.5, 1], [0, 0, 0, 1, ...turn.toArray(), 0, 0, 0, 1])
  ])
}

describe('CustomRigImporter', () => {
  it('bakes the armature transform without moving any bone', async () => {
    const { scene } = make_scene()
    const expected = world_positions(scene, names)
    const rig = await CustomRigImporter.from_scene(scene, [], 'test')
    const gltf = await load(rig.skeleton_glb)

    expect_close(world_positions(gltf.scene, names), expected)
    const bones: Bone[] = []
    gltf.scene.traverse(object => { if (object instanceof Bone) bones.push(object) })
    expect(bones.map(bone => bone.name)).toEqual(names)
    expect(bones[0].parent?.scale.x).toBe(1)
    bones.forEach(bone => { expect(bone.scale.x).toBeCloseTo(1) })
    expect(rig.position_tracking_bone_name).toBe('Hips')
    expect(rig.clips).toEqual([])
  })

  it('plays clips with the same world motion as the original', async () => {
    const { scene } = make_scene()
    const clip = make_clip()
    const rig = await CustomRigImporter.from_scene(scene, [clip], 'test')
    const gltf = await load(rig.clips[0].glb)
    expect(gltf.animations).toHaveLength(1)
    expect(gltf.animations[0].name).toBe('Move')
    expect(rig.clips[0].duration).toBeCloseTo(1)

    const original_mixer = new AnimationMixer(scene)
    original_mixer.clipAction(clip).play()
    const baked_mixer = new AnimationMixer(gltf.scene)
    baked_mixer.clipAction(gltf.animations[0]).play()
    for (const time of [0, 0.25, 0.5, 0.8]) {
      original_mixer.setTime(time)
      baked_mixer.setTime(time)
      expect_close(world_positions(gltf.scene, names), world_positions(scene, names), 5e-3)
    }
  })

  it('uses the bind pose when the file was saved mid-pose', async () => {
    const { scene, bones } = make_scene()
    const expected = world_positions(scene, names)
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new Float32BufferAttribute(new Array(9).fill(0), 3))
    geometry.setAttribute('skinIndex', new Uint16BufferAttribute(new Array(12).fill(0), 4))
    geometry.setAttribute('skinWeight', new Float32BufferAttribute(new Array(12).fill(0), 4))
    const mesh = new SkinnedMesh(geometry, new MeshBasicMaterial())
    mesh.bind(new Skeleton(bones), new Matrix4())
    scene.add(mesh)
    bones[1].rotation.x += 0.7

    const rig = await CustomRigImporter.from_scene(scene, [], 'test')
    expect_close(world_positions((await load(rig.skeleton_glb)).scene, names), expected)
  })

  it('converts centimeters to meters', async () => {
    const { scene, armature } = make_scene()
    armature.scale.setScalar(1)
    const rig = await CustomRigImporter.from_scene(scene, [], 'test')
    expect(rig.height).toBeGreaterThan(1)
    expect(rig.height).toBeLessThan(2)
  })

  it('gives clips unique names', async () => {
    const { scene } = make_scene()
    const rig = await CustomRigImporter.from_scene(scene, [make_clip('Walk'), make_clip('Walk'), make_clip('')], 'file')
    expect(rig.clips.map(clip => clip.name)).toEqual(['Walk', 'Walk 2', 'file'])
  })

  it('rejects files that are not one usable skeleton', async () => {
    const reject = async (scene: Object3D, message: RegExp): Promise<void> => {
      const result = CustomRigImporter.from_scene(scene, [], 'test')
      await expect(result).rejects.toThrow(CustomRigError)
      await expect(result).rejects.toThrow(message)
    }
    await reject(new Group(), /No bones/)

    const two = new Group()
    two.add(make_scene().scene, make_scene().scene)
    await reject(two, /more than one skeleton/)

    const duplicate = make_scene()
    duplicate.bones[3].name = 'spine'
    await reject(duplicate.scene, /named "spine"/)

    const stretched = make_scene()
    stretched.armature.scale.set(0.01, 0.02, 0.01)
    await reject(stretched.scene, /different scale/)

    await expect(CustomRigImporter.import_file(new File([], 'rig.obj'))).rejects.toThrow(/Unsupported/)
  })

  it.each(['test-files/retarget testing/mixamo-original-rig.fbx', 'test-files/retarget testing/mixamo-sample-rig.glb', 'assets/human/skeleton.glb'])('imports %s', async (file_name) => {
    const data = readFileSync(resolve(import.meta.dirname, '../../../static', file_name))
    const file = { name: file_name, arrayBuffer: async () => new Uint8Array(data).buffer } as unknown as File
    const rig = await CustomRigImporter.import_file(file)
    expect(rig.position_tracking_bone_name).toMatch(/hips|pelvis/i)
    expect(rig.height).toBeGreaterThan(1)
    expect(rig.height).toBeLessThan(3)

    // standing upright: the head is above the hips
    const { scene } = await load(rig.skeleton_glb)
    const head = rig.bone_names.find(name => /head$/i.test(name)) as string
    const [head_position, hips_position] = world_positions(scene, [head, rig.position_tracking_bone_name])
    expect(head_position.y).toBeGreaterThan(hips_position.y + 0.3)
  })
})
