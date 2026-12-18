"use strict"

const plugin = require("@opencode/plugin")
const { createExplorerController } = require("./controller.js")
const { createExplorerView } = require("./render.js")

const DIALOG_ID = "explorer"

/**
 * Window half entrypoint for OpenCode Desktop (v2.6+ GUI plugin contract).
 *
 * The controller is built once per window so the metadata index survives
 * closing the dialog. Both launch points (titlebar pill and command) open the
 * same dialog and refuse to double-open while one is already showing.
 */
module.exports = plugin.defineWindow((ctx) => {
  const Dialog = ctx.GetService("Dialog")
  const I18n = ctx.GetService("I18n")

  const controller = createExplorerController(ctx)
  let showing = false
  let recoveryTimer

  const closeDialog = () => {
    showing = false
    if (recoveryTimer !== undefined) {
      clearTimeout(recoveryTimer)
      recoveryTimer = undefined
    }
    controller.close()
    if (Dialog.IsOpen(DIALOG_ID)) Dialog.Close()
  }

  const explorerView = createExplorerView(ctx, controller, closeDialog)

  const openDialog = () => {
    if (showing && Dialog.IsOpen(DIALOG_ID)) return
    showing = true
    controller.open()
    Dialog.Open(DIALOG_ID)
    setTimeout(() => {
      explorerView.focusSearch()
    }, 30)
    if (recoveryTimer !== undefined) clearTimeout(recoveryTimer)
    recoveryTimer = setTimeout(() => {
      recoveryTimer = undefined
      if (!Dialog.IsOpen(DIALOG_ID)) {
        showing = false
        controller.close()
      }
    }, 750)
  }

  ctx.AddDialog({
    id: DIALOG_ID,
    title: I18n.T("titlebar.title"),
    size: "x-large",
    render: (view) => explorerView.render(view),
    onDismiss: () => {
      showing = false
      if (recoveryTimer !== undefined) {
        clearTimeout(recoveryTimer)
        recoveryTimer = undefined
      }
      controller.close()
    },
  })

  ctx.AddCommand({
    id: "open",
    title: I18n.T("command.open"),
    description: I18n.T("command.description"),
    keywords: "session history archive browse reopen",
    group: I18n.T("titlebar.title"),
    section: "navigation",
    bind: "mod+shift+h",
    featured: true,
    run: openDialog,
  })

  ctx.AddTitlebarItem({
    id: "open",
    show: () => ({
      label: I18n.T("titlebar.label"),
      title: I18n.T("titlebar.title"),
      icon: "outline-list-changelog",
    }),
    run: openDialog,
  })

  ctx.Disposing.Connect(() => {
    closeDialog()
    explorerView.dispose()
    controller.dispose()
  })
})
