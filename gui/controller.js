"use strict"

const {
  checkDirectories,
  describeError,
  loadServerSessions,
  serverDirectories,
  updateSessionArchived,
  withDirectoryStatus,
} = require("./session-service.js")

/** Events that can change the metadata index. Bursts are debounced. */
const REFRESH_EVENTS = new Set([
  "session.created",
  "session.deleted",
  "session.renamed",
  "session.metadata.updated",
  "session.archived",
  "session.unarchived",
  "session.moved",
  "project.updated",
])

const REFRESH_DEBOUNCE_MS = 300

/**
 * Build the explorer state once, in the plugin's window setup, so the index
 * survives closing the dialog. Nothing loads until the dialog opens, and every
 * render reads the same snapshot.
 */
function createExplorerController(ctx) {
  const Server = ctx.GetService("Server")
  const Servers = ctx.GetService("Servers")
  const Dialog = ctx.GetService("Dialog")
  const Tabs = ctx.GetService("Tabs")
  const Toast = ctx.GetService("Toast")
  const System = ctx.GetService("System")
  const I18n = ctx.GetService("I18n")

  const changed = ctx.CreateSignal()

  let rows = []
  let servers = []
  let loading = false
  let waiting = false
  let stale = false
  let updatedAt
  let isOpen = false

  let generation = 0
  let inFlight
  let timer
  let lastServerSignature = ""
  const connections = []

  const t = (key, args) => I18n.T(key, args)

  const notify = () => {
    changed.Fire()
  }

  const toast = (kind, title, description) => {
    if (kind === "success") Toast.Success(title, description)
    else if (kind === "error") Toast.Error(title, description)
    else Toast.Info(title, description)
  }

  const isIncompatible = (server) => {
    if (server.state === "incompatible") return true
    try {
      const health = Servers.Health(server.key)
      return Boolean(health && health.incompatible === true)
    } catch {
      return false
    }
  }

  const isConnected = (server) => server.state === "ready"

  const listedServers = () => {
    try {
      const list = Servers.List()
      return Array.isArray(list) ? list : []
    } catch {
      return []
    }
  }

  const serverSignature = (list) =>
    list
      .map((server) => `${server.key}:${server.state}`)
      .sort()
      .join("\u0000")

  const scheduleRefresh = () => {
    if (!isOpen) {
      stale = true
      notify()
      return
    }
    if (timer !== undefined) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = undefined
      void refresh()
    }, REFRESH_DEBOUNCE_MS)
  }

  const refresh = async () => {
    if (!isOpen) return
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }

    const current = ++generation
    if (inFlight) inFlight.abort()
    const abort = new AbortController()
    inFlight = abort
    const signal = abort.signal

    const listed = listedServers()
    lastServerSignature = serverSignature(listed)

    // A cold start can run before the host has listed its servers. Stay in the
    // connecting state; `Servers.Changed` triggers a reload once one appears.
    if (listed.length === 0) {
      waiting = true
      loading = false
      stale = false
      servers = []
      notify()
      return
    }

    const usable = listed.filter((server) => !isIncompatible(server))
    const blocked = listed.filter((server) => isIncompatible(server))

    waiting = false
    loading = true
    stale = false
    servers = [
      ...usable.map((server) => ({
        id: server.key,
        name: server.name || server.key,
        status: "loading",
        connected: isConnected(server),
      })),
      ...blocked.map((server) => ({
        id: server.key,
        name: server.name || server.key,
        status: "incompatible",
        message: t("state.incompatible"),
        connected: isConnected(server),
      })),
    ]
    notify()

    // Keep each server's last good rows while its reload runs, and keep them if
    // it fails: a failed request is never shown as an empty archive.
    const byServer = new Map()
    for (const row of rows) {
      const list = byServer.get(row.serverId)
      if (list) list.push(row)
      else byServer.set(row.serverId, [row])
    }

    const publish = () => {
      if (current !== generation) return
      const nextRows = []
      for (const list of byServer.values()) {
        for (const item of list) nextRows.push(item)
      }
      rows = nextRows
      notify()
    }

    const outcomes = await Promise.all(
      usable.map(async (server) => {
        try {
          const load = await loadServerSessions(Server, server, signal, (page) => {
            byServer.set(server.key, page.slice())
            publish()
          })
          if (current !== generation || signal.aborted) return { server, ok: true }
          byServer.set(server.key, load.sessions)
          publish()

          const directories = serverDirectories(load.sessions, server.key)
          if (directories.length > 0) {
            const result = await checkDirectories(Server, server.key, directories, signal)
            if (current !== generation || signal.aborted) return { server, ok: true }
            byServer.set(server.key, withDirectoryStatus(load.sessions, server.key, result))
            publish()
          }
          return { server, ok: true }
        } catch (error) {
          if (current !== generation || signal.aborted) return { server, ok: true }
          return { server, ok: false, error }
        }
      }),
    )

    if (current !== generation) return

    const failed = new Map()
    for (const outcome of outcomes) {
      if (!outcome.ok) failed.set(outcome.server.key, describeError(outcome.error))
    }

    servers = [
      ...usable.map((server) => ({
        id: server.key,
        name: server.name || server.key,
        status: failed.has(server.key) ? "error" : "ready",
        message: failed.get(server.key),
        connected: isConnected(server),
      })),
      ...blocked.map((server) => ({
        id: server.key,
        name: server.name || server.key,
        status: "incompatible",
        message: t("state.incompatible"),
        connected: isConnected(server),
      })),
    ]
    loading = false
    updatedAt = Date.now()
    if (failed.size > 0) stale = true
    if (usable.length === 0 && blocked.length === 0) stale = false
    notify()
  }

  const open = () => {
    if (isOpen) return
    isOpen = true
    notify()
    void refresh()
  }

  const close = () => {
    if (!isOpen && timer === undefined && !inFlight) return
    isOpen = false
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
    if (inFlight) {
      inFlight.abort()
      inFlight = undefined
    }
    notify()
  }

  const setArchived = async (session, archived) => {
    const listed = listedServers()
    const target = listed.find((server) => server.key === session.serverId)
    if (!target) {
      toast("error", t(archived ? "toast.archiveFailed" : "toast.restoreFailed"), session.serverName)
      return false
    }
    if (archived && session.running === true) {
      toast("error", t("toast.running"), session.title)
      return false
    }

    try {
      const confirmed = await updateSessionArchived(Server, session.serverId, session.sessionId, archived)
      if (!confirmed) {
        toast("error", t(archived ? "toast.archiveFailed" : "toast.restoreFailed"), session.title)
        void refresh()
        return false
      }
    } catch (error) {
      toast("error", t(archived ? "toast.archiveFailed" : "toast.restoreFailed"), describeError(error))
      return false
    }

    rows = rows.map((row) =>
      row.key === session.key
        ? Object.assign({}, row, {
            archivedAt: archived ? Date.now() : undefined,
            running: archived ? undefined : row.running,
          })
        : row,
    )
    notify()
    toast("success", t(archived ? "toast.archived" : "toast.restored"), session.title)
    scheduleRefresh()
    return true
  }

  const copyId = (session) => {
    try {
      System.CopyText(session.sessionId)
      toast("success", t("toast.copied"), session.sessionId)
    } catch (error) {
      toast("error", t("toast.copied"), describeError(error))
    }
  }

  const openSession = async (session) => {
    if (session.directoryStatus === "missing") {
      const proceed = await Dialog.ConfirmAsync({
        title: t("confirm.missing.title"),
        body: t("confirm.missing.description", {
          directory: session.directory,
          server: session.serverName,
        }),
        confirmLabel: t("confirm.missing.confirm"),
        cancelLabel: t("action.cancel"),
      })
      if (!proceed) return false
    }

    const existing = Tabs.List().find(
      (tab) => tab.server === session.serverId && tab.sessionId === session.sessionId,
    )
    if (existing) {
      Tabs.Focus(existing.id)
    } else {
      Tabs.Open({
        server: session.serverId,
        sessionId: session.sessionId,
        directory: session.directory || undefined,
        focus: true,
      })
    }
    return true
  }

  const restoreAndOpen = async (session) => {
    const restored = await setArchived(session, false)
    if (!restored) return false
    return openSession(Object.assign({}, session, { archivedAt: undefined }))
  }

  // Subscribe to session and project events across all connected servers.
  for (const prefix of ["session.", "project."]) {
    try {
      connections.push(
        Server.OnEvent(prefix, { server: "*" }).Connect((event) => {
          if (event && REFRESH_EVENTS.has(event.type)) scheduleRefresh()
        }),
      )
    } catch {
      // A host without wildcard server events still refreshes when reopened.
    }
  }

  try {
    connections.push(
      Servers.Changed.Connect(() => {
        const nextSignature = serverSignature(listedServers())
        if (nextSignature === lastServerSignature) return
        lastServerSignature = nextSignature
        if (isOpen) void refresh()
      }),
    )
  } catch {
    // Ignore if unavailable.
  }

  const dispose = () => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
    if (inFlight) {
      inFlight.abort()
      inFlight = undefined
    }
    generation++
    isOpen = false
    for (const conn of connections) {
      try {
        if (conn && conn.Connected) conn.Disconnect()
      } catch {
        // Ignore disconnect errors during teardown.
      }
    }
    connections.length = 0
  }

  return {
    version: () => changed.Version(),
    snapshot: () => ({
      rows,
      servers,
      loading,
      waiting,
      stale,
      updatedAt,
      isOpen,
    }),
    isOpen: () => isOpen,
    open,
    close,
    refresh: () => void refresh(),
    setArchived,
    copyId,
    openSession,
    restoreAndOpen,
    toast,
    dispose,
  }
}

module.exports = {
  REFRESH_DEBOUNCE_MS,
  REFRESH_EVENTS,
  createExplorerController,
}
