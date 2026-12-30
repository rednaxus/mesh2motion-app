import { type SkeletonType } from '../enums/SkeletonType'
import { type RigConfigEntry } from '../interfaces/RigConfigEntry'
import { RigConfig } from '../RigConfig'
import { type CustomRig } from './CustomRig'
import { CustomRigStore } from './CustomRigStore'

/** Makes custom rigs available through RigConfig, so the rest of the app can treat them like built-in ones. */
export class CustomRigRegistry {
  private static readonly object_urls = new Map<string, string[]>()

  /** Adds the rigs saved in this browser on an earlier visit */
  public static async load_saved (): Promise<void> {
    for (const rig of await CustomRigStore.list()) this.register(rig)
  }

  /**
   * The rig can be used until the page closes even if saving it fails.
   * @returns false if it could not be saved
   */
  public static async add (rig: CustomRig): Promise<boolean> {
    this.register(rig)
    try {
      await CustomRigStore.save(rig)
      return true
    } catch (error) {
      console.warn('Could not save the custom rig in this browser', error)
      return false
    }
  }

  public static async remove (id: string): Promise<void> {
    await CustomRigStore.delete(id)
    this.unregister(id)
  }

  public static register (rig: CustomRig): void {
    this.unregister(rig.id)
    const urls: string[] = []
    const to_url = (glb: ArrayBuffer): string => {
      const url = URL.createObjectURL(new Blob([glb], { type: 'model/gltf-binary' }))
      urls.push(url)
      return url
    }

    const rig_file = to_url(rig.skeleton_glb)
    const entry: RigConfigEntry = {
      skeleton_type: rig.id as SkeletonType,
      manifest_key: rig.id,
      rig_display_name: rig.name,
      animation_preview_folder: '', // no preview videos
      skeleton_template_image_url: '', // no reference image
      position_tracking_bone_name: rig.position_tracking_bone_name,
      model_file: rig_file,
      rig_file,
      fps: 30,
      animations: rig.clips.map(clip => ({
        name: clip.name,
        file: to_url(clip.glb),
        tags: [],
        loop: true,
        root_motion: false,
        frame_count: clip.frame_count,
        duration: clip.duration
      })),
      model_variations: []
    }
    this.object_urls.set(rig.id, urls)
    RigConfig.register_custom(entry)
  }

  private static unregister (id: string): void {
    this.object_urls.get(id)?.forEach(url => { URL.revokeObjectURL(url) })
    this.object_urls.delete(id)
    RigConfig.unregister_custom(id)
  }
}
