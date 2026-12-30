import {
  AnimationClip, AnimationMixer, Bone, Box3, BufferGeometry, Float32BufferAttribute, Group, InterpolateLinear,
  Matrix4, MeshBasicMaterial, Object3D, Quaternion, QuaternionKeyframeTrack, Skeleton, SkinnedMesh,
  Uint16BufferAttribute, Vector3, VectorKeyframeTrack
} from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js'
import { FBXLoader } from '../io/FBXLoader'
import { type CustomRig, type CustomRigClip } from './CustomRig'

/** The file can't be used as a rig. The message is shown to the user as is. */
export class CustomRigError extends Error {}

interface SourceBone {
  source: Object3D
  name: string
  parent_index: number // -1 for a root bone
}

interface RigidTransform {
  position: Vector3
  quaternion: Quaternion
}

/**
 * Turns a GLB or FBX file into the same shape the built-in rigs have: a skeleton GLB, plus one GLB per clip.
 *
 * The rest of the app expects every bone to be unscaled, in meters, under an armature with no transform.
 * Files rarely look like that (centimeters, Z-up, scaled armatures, extra nodes between bones), so
 * the skeleton is rebuilt from the world transforms of the original bones, and so is each clip.
 */
export class CustomRigImporter {
  private static readonly max_height: number = 20 // anything taller is taken to be in centimeters
  private static readonly curved_sample_rate: number = 30
  // GLTFLoader renames nodes that share a name, so these must not clash with a bone
  private static readonly armature_name: string = '__m2m_armature'
  private static readonly stub_mesh_name: string = '__m2m_skin_holder'

  public static async import_file (file: File): Promise<CustomRig> {
    const base_name = file.name.replace(/\.[^.]+$/, '')
    const extension = file.name.toLowerCase().split('.').pop()
    if (extension !== 'glb' && extension !== 'fbx') {
      throw new CustomRigError('Unsupported file type. Please select a GLB or FBX file.')
    }

    const buffer = await file.arrayBuffer()
    let scene: Object3D
    let animations: AnimationClip[]
    try {
      if (extension === 'fbx') {
        const fbx = new FBXLoader().parse(buffer, '')
        scene = fbx
        animations = fbx.animations
      } else {
        const gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(buffer, '')
        scene = gltf.scene
        animations = gltf.animations
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new CustomRigError(`The file could not be read: ${reason}`)
    }
    return await this.from_scene(scene, animations, base_name)
  }

  public static async from_scene (scene: Object3D, animations: AnimationClip[], base_name: string): Promise<CustomRig> {
    scene.updateMatrixWorld(true)
    const bones = this.collect_bones(scene)
    const rest_world = this.rest_world_matrices(scene, bones)

    const unit_scale = this.unit_scale(rest_world)
    const rest = this.to_local_transforms(rest_world, bones, unit_scale)

    const clips: CustomRigClip[] = []
    const used_names = new Set<string>()
    const usable_animations = animations.filter(clip => clip.tracks.length > 0)
    for (const animation of usable_animations) {
      // Mixamo names every clip "mixamo.com", so a single clip is better off named after its file
      const wanted_name = usable_animations.length === 1 && animation.name.includes('mixamo')
        ? base_name
        : animation.name.trim()
      const name = this.unique_name(wanted_name === '' ? base_name : wanted_name, used_names)
      const { clip, frame_count } = this.bake_clip(animation, name, scene, bones, unit_scale)
      const { armature } = this.build_armature(bones, rest)
      clips.push({ name, glb: await this.export_glb(armature, [clip]), frame_count, duration: clip.duration })
    }

    const bone_names = bones.map(bone => bone.name)
    return {
      id: `custom:${this.random_id()}`,
      name: base_name,
      position_tracking_bone_name: this.guess_position_tracking_bone(bones),
      bone_names,
      height: this.extent(rest_world) * unit_scale,
      skeleton_glb: await this.export_glb(this.build_skeleton_scene(bones, rest), []),
      clips
    }
  }

  // parents always come before their children
  private static collect_bones (scene: Object3D): SourceBone[] {
    const bones: SourceBone[] = []
    const index_of = new Map<Object3D, number>()

    const visit = (object: Object3D, parent_index: number): void => {
      let index = parent_index
      if (object instanceof Bone) {
        // The FBX loader adds a copy of a bone inside itself when several meshes share it
        const is_shared_copy = parent_index >= 0 && object.name !== '' && bones[parent_index].name === object.name
        if (!is_shared_copy) {
          index = bones.length
          bones.push({ source: object, name: object.name === '' ? `bone_${index}` : object.name, parent_index })
        }
        index_of.set(object, index)
      }
      object.children.forEach(child => { visit(child, index) })
    }
    visit(scene, -1)

    if (bones.length === 0) {
      throw new CustomRigError('No bones were found in this file. The rig needs to be exported with its armature. For a GLB, that also means a mesh skinned to it, or a skin.')
    }

    const root_parents = new Set(bones.filter(bone => bone.parent_index === -1).map(bone => bone.source.parent))
    if (root_parents.size > 1) {
      throw new CustomRigError('This file has more than one skeleton. Please export a single armature.')
    }

    const names = new Set<string>()
    for (const bone of bones) {
      if (names.has(bone.name)) {
        throw new CustomRigError(`More than one bone is named "${bone.name}". Bone names have to be unique.`)
      }
      names.add(bone.name)
    }

    for (const bone of bones.filter(candidate => candidate.parent_index === -1)) {
      const { x, y, z } = new Vector3().setFromMatrixScale(bone.source.matrixWorld)
      const is_mirrored = bone.source.matrixWorld.determinant() <= 0
      if (is_mirrored || Math.max(x, y, z) > Math.min(x, y, z) * 1.01) {
        throw new CustomRigError('The armature is mirrored or has a different scale on each axis. Please apply its transforms and export it again.')
      }
    }
    return bones
  }

  /**
   * World matrix of each bone at rest. A file can be saved in the middle of a pose, so this uses the pose the mesh
   * was bound in when there is one, and the pose in the file otherwise.
   */
  private static rest_world_matrices (scene: Object3D, bones: SourceBone[]): Matrix4[] {
    const file_pose = bones.map(bone => bone.source.matrixWorld.clone())

    const bind_by_name = new Map<string, Matrix4>()
    scene.traverse((object) => {
      if (!(object instanceof SkinnedMesh)) return
      object.skeleton.bones.forEach((bone, i) => {
        const inverse = object.skeleton.boneInverses[i]
        if (bone !== undefined && inverse !== undefined && !bind_by_name.has(bone.name) && Math.abs(inverse.determinant()) > 0) {
          bind_by_name.set(bone.name, inverse.clone().invert())
        }
      })
    })
    if (bind_by_name.size === 0) return file_pose

    // Exporters disagree about the space bind matrices are in: the world, the scene or the armature.
    // Use the one that lines up best with the pose in the file, as long as its bone scale agrees too
    const candidates: Matrix4[] = [new Matrix4(), scene.matrixWorld.clone()]
    const armature = bones[0].source.parent
    if (armature !== null) candidates.push(armature.matrixWorld.clone())

    const size = Math.max(this.extent(file_pose), 1e-6)
    let best: Matrix4 | null = null
    let best_error = Infinity
    for (const candidate of candidates) {
      let error = 0
      let scale_matches = true
      bones.forEach((bone, i) => {
        const bind = bind_by_name.get(bone.name)
        if (bind === undefined) return
        const world = candidate.clone().multiply(bind)
        const scale_ratio = world.getMaxScaleOnAxis() / file_pose[i].getMaxScaleOnAxis()
        if (Math.abs(scale_ratio - 1) > 0.02) scale_matches = false
        const a = this.rigid(world, 1)
        const b = this.rigid(file_pose[i], 1)
        error += a.position.distanceTo(b.position) / size + a.quaternion.angleTo(b.quaternion)
      })
      if (scale_matches && error < best_error) {
        best = candidate
        best_error = error
      }
    }
    if (best === null) return file_pose

    // bones no mesh is bound to follow their parent
    const rest: Matrix4[] = []
    bones.forEach((bone, i) => {
      const bind = bind_by_name.get(bone.name)
      if (bind !== undefined) {
        rest.push((best as Matrix4).clone().multiply(bind))
      } else if (bone.parent_index === -1) {
        rest.push(file_pose[i])
      } else {
        const local = file_pose[bone.parent_index].clone().invert().multiply(file_pose[i])
        rest.push(rest[bone.parent_index].clone().multiply(local))
      }
    })
    return rest
  }

  private static extent (matrices: Matrix4[]): number {
    const box = new Box3().setFromPoints(matrices.map(matrix => new Vector3().setFromMatrixPosition(matrix)))
    const size = box.getSize(new Vector3())
    return Math.max(size.x, size.y, size.z)
  }

  private static unit_scale (rest_world: Matrix4[]): number {
    return this.extent(rest_world) > this.max_height ? 0.01 : 1
  }

  private static rigid (world: Matrix4, unit_scale: number): RigidTransform {
    const position = new Vector3()
    const quaternion = new Quaternion()
    world.decompose(position, quaternion, new Vector3())
    return { position: position.multiplyScalar(unit_scale), quaternion }
  }

  // The bone scale is dropped, but every bone keeps its world position and rotation
  private static to_local_transforms (world: Matrix4[], bones: SourceBone[], unit_scale: number): RigidTransform[] {
    const rigid_world = world.map(matrix => this.rigid(matrix, unit_scale))
    return bones.map((bone, i) => {
      if (bone.parent_index === -1) return rigid_world[i]
      const parent = rigid_world[bone.parent_index]
      const inverse = parent.quaternion.clone().invert()
      return {
        position: rigid_world[i].position.clone().sub(parent.position).applyQuaternion(inverse),
        quaternion: inverse.clone().multiply(rigid_world[i].quaternion).normalize()
      }
    })
  }

  /** Plays the clip on the original scene and records the rebuilt bones at every keyframe */
  private static bake_clip (
    animation: AnimationClip, name: string, scene: Object3D, bones: SourceBone[], unit_scale: number
  ): { clip: AnimationClip, frame_count: number } {
    const all_times = animation.tracks.flatMap(track => Array.from(track.times))
    const end = Math.max(0, ...animation.tracks.map(track => track.times[track.times.length - 1]))
    if (animation.tracks.some(track => track.getInterpolation() !== InterpolateLinear)) {
      const steps = Math.ceil(end * this.curved_sample_rate)
      for (let i = 0; i < steps; i++) all_times.push(i / this.curved_sample_rate)
    }
    const sorted_times = all_times.sort((a, b) => a - b)
    const source_times = sorted_times.filter((time, i) => i === 0 || time - sorted_times[i - 1] > 1e-5)
    // clips can start later than 0 when they were cut from a longer timeline
    const start = source_times[0]
    const times = source_times.map(time => time - start)

    const positions: number[][] = bones.map(() => [])
    const quaternions: number[][] = bones.map(() => [])
    const mixer = new AnimationMixer(scene)
    const source_clip = animation.clone()
    source_clip.duration = end + 1 // otherwise the last key wraps around to the first
    mixer.clipAction(source_clip).play()

    for (const time of source_times) {
      mixer.setTime(time)
      scene.updateMatrixWorld(true)
      const local = this.to_local_transforms(bones.map(bone => bone.source.matrixWorld), bones, unit_scale)
      local.forEach(({ position, quaternion }, i) => {
        positions[i].push(position.x, position.y, position.z)
        // q and -q are the same rotation. Stay on one side so interpolation takes the short way
        const values = quaternions[i]
        const [x, y, z, w] = values.slice(-4)
        const flip = values.length > 0 && x * quaternion.x + y * quaternion.y + z * quaternion.z + w * quaternion.w < 0
        const sign = flip ? -1 : 1
        values.push(quaternion.x * sign, quaternion.y * sign, quaternion.z * sign, quaternion.w * sign)
      })
    }
    mixer.stopAllAction()
    mixer.uncacheRoot(scene)
    scene.updateMatrixWorld(true)

    const tracks = bones.flatMap((bone, i) => {
      const position = this.drop_repeated_keys(times, positions[i], 3)
      const quaternion = this.drop_repeated_keys(times, quaternions[i], 4)
      return [
        new VectorKeyframeTrack(`${bone.name}.position`, position.times, position.values),
        new QuaternionKeyframeTrack(`${bone.name}.quaternion`, quaternion.times, quaternion.values)
      ]
    })
    return { clip: new AnimationClip(name, times[times.length - 1], tracks), frame_count: times.length }
  }

  // Most bones hold one value for position. The last key is kept so the clip has the same length on every track
  private static drop_repeated_keys (times: number[], values: number[], size: number): { times: number[], values: number[] } {
    const is_constant = values.every((value, i) => Math.abs(value - values[i % size]) < 1e-6)
    if (!is_constant || times.length < 3) return { times, values }
    return { times: [times[0], times[times.length - 1]], values: [...values.slice(0, size), ...values.slice(-size)] }
  }

  private static build_armature (bones: SourceBone[], rest: RigidTransform[]): { armature: Object3D, new_bones: Bone[] } {
    const armature = new Object3D()
    armature.name = this.armature_name
    const new_bones: Bone[] = []
    bones.forEach((source, i) => {
      const bone = new Bone()
      bone.name = source.name
      bone.position.copy(rest[i].position)
      bone.quaternion.copy(rest[i].quaternion)
      new_bones.push(bone)
      const parent = source.parent_index === -1 ? armature : new_bones[source.parent_index]
      parent.add(bone)
    })
    armature.updateMatrixWorld(true)
    return { armature, new_bones }
  }

  // GLTFLoader only makes a node a Bone when a skin uses it, and GLTFExporter only writes a skin for a skinned mesh.
  // So the skeleton comes with an empty triangle. It sits outside the armature, which is the only part the app keeps
  private static build_skeleton_scene (bones: SourceBone[], rest: RigidTransform[]): Object3D {
    const { armature, new_bones } = this.build_armature(bones, rest)
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new Float32BufferAttribute(new Array(9).fill(0), 3))
    geometry.setAttribute('skinIndex', new Uint16BufferAttribute(new Array(12).fill(0), 4))
    geometry.setAttribute('skinWeight', new Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4))
    const stub = new SkinnedMesh(geometry, new MeshBasicMaterial())
    stub.name = this.stub_mesh_name
    stub.bind(new Skeleton(new_bones), new Matrix4())

    const scene = new Group()
    scene.add(armature, stub)
    return scene
  }

  private static async export_glb (object: Object3D, animations: AnimationClip[]): Promise<ArrayBuffer> {
    const result = await new GLTFExporter().parseAsync(object, { binary: true, onlyVisible: false, trs: true, animations })
    return result as ArrayBuffer
  }

  private static guess_position_tracking_bone (bones: SourceBone[]): string {
    const by_name = bones
      .filter(bone => /hips?(?![a-z])|pelvis/i.test(bone.name) && !/[._-](l|r)$|left|right/i.test(bone.name))
      .sort((a, b) => a.name.length - b.name.length)
    if (by_name.length > 0) return by_name[0].name

    // where the legs and spine split off
    const child_count = new Array<number>(bones.length).fill(0)
    bones.forEach(bone => { if (bone.parent_index >= 0) child_count[bone.parent_index]++ })
    const branching = bones.find((bone, i) => child_count[i] > 1 && bone.name.toLowerCase() !== 'root')
    return (branching ?? bones.find(bone => bone.name.toLowerCase() !== 'root') ?? bones[0]).name
  }

  private static unique_name (name: string, used_names: Set<string>): string {
    let unique = name
    for (let i = 2; used_names.has(unique); i++) unique = `${name} ${i}`
    used_names.add(unique)
    return unique
  }

  // crypto.randomUUID only exists on https and localhost, and the dev server can be opened over the network
  private static random_id (): string {
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
  }
}
