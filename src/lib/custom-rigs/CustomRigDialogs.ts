import { ModalDialog } from '../ModalDialog'
import { type CustomRig } from './CustomRig'

export interface CustomRigChoices {
  name: string
  position_tracking_bone_name: string
}

// Rig, bone and file names come from the user's file, so they are only ever set as text and never as HTML
export class CustomRigDialogs {
  /** Asks for the name and position tracking bone. Resolves with null if the dialog is closed. */
  public static async confirm_import (rig: CustomRig): Promise<CustomRigChoices | null> {
    return await new Promise((resolve) => {
      let choices: CustomRigChoices | null = null
      const dialog = new ModalDialog('Add your rig', `
        <form class="custom-rig-form">
          <div class="custom-rig-summary"></div>
          <label>Name <input type="text" name="rig-name" maxlength="60" required /></label>
          <label>Bone that moves the body <select name="tracking-bone"></select></label>
          <small>Usually the hips or pelvis. Only this bone keeps its position animation.
            The other bones just rotate, so they fit your model's proportions.</small>
          <button type="submit">Add rig</button>
        </form>`, { onClose: () => { resolve(choices) } })
      dialog.show()

      const form = dialog.get_body_element()?.querySelector('form') as HTMLFormElement
      const name_input = form.querySelector('input') as HTMLInputElement
      const bone_select = form.querySelector('select') as HTMLSelectElement
      const summary = form.querySelector('.custom-rig-summary') as HTMLElement
      const clip_count = rig.clips.length
      summary.textContent = `${rig.bone_names.length} bones, ` +
        `${clip_count === 0 ? 'no animations' : `${clip_count} animation${clip_count === 1 ? '' : 's'}`}, ` +
        `${rig.height.toFixed(2)} m across. Your file stays in this browser.`
      name_input.value = rig.name
      bone_select.replaceChildren(...rig.bone_names.map(name => new Option(name, name)))
      bone_select.value = rig.position_tracking_bone_name
      // the page has single-key shortcuts, which should not react to typing here
      form.addEventListener('keydown', (event) => { event.stopPropagation() })
      form.addEventListener('submit', (event) => {
        event.preventDefault()
        const name = name_input.value.trim()
        choices = { name: name === '' ? rig.name : name, position_tracking_bone_name: bone_select.value }
        dialog.remove()
      })
    })
  }

  public static async confirm_remove (rig_name: string): Promise<boolean> {
    return await new Promise((resolve) => {
      let confirmed = false
      const dialog = new ModalDialog('Remove rig?', `
        <p></p>
        <button type="button">Remove rig</button>`, { onClose: () => { resolve(confirmed) } })
      dialog.show()
      const body = dialog.get_body_element()
      const message = body?.querySelector('p')
      if (message !== null && message !== undefined) {
        message.textContent = `"${rig_name}" and its animations will be deleted from this browser. Your original file is not affected.`
      }
      body?.querySelector('button')?.addEventListener('click', () => {
        confirmed = true
        dialog.remove()
      })
    })
  }

  public static show_message (title: string, message: string): void {
    const dialog = new ModalDialog(title, '<div></div>')
    dialog.show()
    const content = dialog.get_body_element()?.firstElementChild
    if (content !== null && content !== undefined) content.textContent = message
  }
}
