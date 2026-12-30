export interface CustomRigClip {
  name: string
  glb: ArrayBuffer // skeleton + this one clip
  frame_count: number
  duration: number // seconds
}

/** A user-supplied rig after normalizing. This is also the record saved in the browser. */
export interface CustomRig {
  id: string // 'custom:<uuid>', used wherever a built-in rig uses its SkeletonType
  name: string
  position_tracking_bone_name: string
  bone_names: string[]
  height: number // meters, before the user scales the skeleton
  skeleton_glb: ArrayBuffer
  clips: CustomRigClip[]
}
