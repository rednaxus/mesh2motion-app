import { type Bone, type BufferAttribute, type BufferGeometry, type InterleavedBufferAttribute, type Matrix4, type Object3D, Skeleton, type SkinnedMesh, Uint16BufferAttribute } from 'three'

/**
 * Characters are often split into several skinned meshes (body, shirt, shoes...) that share one
 * bone hierarchy, where each mesh's skeleton only lists the bones that deform it. Mixamo exports
 * these. Retargeting reads the skeleton of the first skinned mesh, so on its own that could be
 * just the few bones of a pair of shorts.
 *
 * This binds every mesh to a single skeleton holding all of the bones in use.
 */
export class SharedSkeletonResolver {
  // relative, since bone inverses hold translations in whatever unit the file uses
  private static readonly matrix_tolerance: number = 1e-3

  /**
   * Must run before the model is posed or scaled, and before anything holds on to a skeleton.
   * @returns true if the meshes were bound to a new shared skeleton
   */
  public static unify_skeletons (model: Object3D): boolean {
    const skinned_meshes: SkinnedMesh[] = []
    model.traverse((child) => {
      if (child.type === 'SkinnedMesh') {
        skinned_meshes.push(child as SkinnedMesh)
      }
    })

    if (skinned_meshes.length < 2 || this.have_same_bones(skinned_meshes)) {
      return false
    }

    const inverse_by_bone: Map<Bone, Matrix4> | null = this.collect_bone_inverses(skinned_meshes)
    if (inverse_by_bone === null) {
      console.warn('SharedSkeletonResolver: skinned meshes were bound in different poses, so their skeletons cannot be combined.')
      return false
    }

    // scene order, so parents always come before their children
    const bones: Bone[] = []
    model.traverse((child) => {
      if (inverse_by_bone.has(child as Bone)) {
        bones.push(child as Bone)
      }
    })

    if (bones.length !== inverse_by_bone.size) {
      console.warn('SharedSkeletonResolver: some bones are not part of the model, so the skeletons cannot be combined.')
      return false
    }

    const index_by_bone = new Map<Bone, number>(bones.map((bone, index) => [bone, index]))
    const shared_skeleton = new Skeleton(bones, bones.map((bone) => inverse_by_bone.get(bone) as Matrix4))
    const original_skin_indices = new Map<BufferGeometry, BufferAttribute | InterleavedBufferAttribute>()

    skinned_meshes.forEach((skinned_mesh) => {
      const new_index_of: number[] = skinned_mesh.skeleton.bones.map((bone) => index_by_bone.get(bone) as number)

      // meshes can share a geometry while their indices mean different bones, so only the
      // first mesh keeps it and the others remap a copy
      let skin_index = original_skin_indices.get(skinned_mesh.geometry)
      if (skin_index === undefined) {
        skin_index = skinned_mesh.geometry.getAttribute('skinIndex')
        original_skin_indices.set(skinned_mesh.geometry, skin_index)
      } else {
        skinned_mesh.geometry = skinned_mesh.geometry.clone()
      }
      skinned_mesh.geometry.setAttribute('skinIndex', this.remap_skin_index(skin_index, new_index_of))

      // passing the bind matrix keeps bind() from recalculating the inverses from the current pose
      skinned_mesh.bind(shared_skeleton, skinned_mesh.bindMatrix)
    })

    return true
  }

  private static have_same_bones (skinned_meshes: SkinnedMesh[]): boolean {
    const first_bones: Bone[] = skinned_meshes[0].skeleton.bones
    return skinned_meshes.every(({ skeleton }) =>
      skeleton.bones.length === first_bones.length &&
      skeleton.bones.every((bone, index) => bone === first_bones[index])
    )
  }

  /**
   * One skeleton can only hold one inverse per bone.
   * @returns null if the meshes disagree about a bone's inverse, or the space they were bound in
   */
  private static collect_bone_inverses (skinned_meshes: SkinnedMesh[]): Map<Bone, Matrix4> | null {
    const inverse_by_bone = new Map<Bone, Matrix4>()

    for (const { skeleton, bindMatrix } of skinned_meshes) {
      if (!this.matrices_match(bindMatrix, skinned_meshes[0].bindMatrix)) {
        return null
      }

      for (let index = 0; index < skeleton.bones.length; index++) {
        const bone: Bone = skeleton.bones[index]
        const inverse: Matrix4 = skeleton.boneInverses[index]
        const known_inverse: Matrix4 | undefined = inverse_by_bone.get(bone)

        if (known_inverse === undefined) {
          inverse_by_bone.set(bone, inverse)
        } else if (!this.matrices_match(inverse, known_inverse)) {
          return null
        }
      }
    }

    return inverse_by_bone
  }

  private static matrices_match (a: Matrix4, b: Matrix4): boolean {
    return a.elements.every((value, index) => {
      const other: number = b.elements[index]
      return Math.abs(value - other) <= this.matrix_tolerance * Math.max(1, Math.abs(value), Math.abs(other))
    })
  }

  private static remap_skin_index (
    skin_index: BufferAttribute | InterleavedBufferAttribute,
    new_index_of: number[]
  ): Uint16BufferAttribute {
    // the source can be 8-bit, which may be too small for the combined bone list
    const remapped = new Uint16BufferAttribute(new Uint16Array(skin_index.count * 4), 4)
    for (let vertex = 0; vertex < skin_index.count; vertex++) {
      for (let influence = 0; influence < 4; influence++) {
        remapped.setComponent(vertex, influence, new_index_of[skin_index.getComponent(vertex, influence)] ?? 0)
      }
    }
    return remapped
  }
}
