"use strict"

const {
  directoriesOf,
  mergeSessions,
  nextCursor,
  normalizeSession,
} = require("./explorer.js")

/**
 * Adapter between the explorer's normalized metadata and the OpenCode 2.6
 * `Server` service (`RequestAsync` / `RpcAsync`).
 *
 * Every read targets the owning server via `{ server: server.key }` so nothing
 * is routed through a different server or through local filesystem paths.
 */

const PAGE_SIZE = 100
const DIRECTORY_CHUNK = 500
const RPC_ID = "session-explorer"

function describeError(error) {
  if (error instanceof Error && error.message) return error.message
  if (error instanceof Error) return error.name || "Error"
  return String(error)
}

function serverOf(server) {
  const id = server.key || server.id
  return { id, name: server.name || id }
}

function buildQuery(params) {
  const parts = []
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
  }
  return parts.length > 0 ? `?${parts.join("&")}` : ""
}

function responseError(res, fallback) {
  if (res && typeof res.error === "string" && res.error) return res.error
  if (res && typeof res.text === "string" && res.text.trim()) return res.text.trim()
  if (res && typeof res.status === "number" && res.status > 0) return `HTTP ${res.status}`
  return fallback || "Request failed"
}

function unwrapArray(json) {
  if (Array.isArray(json)) return json
  if (json && Array.isArray(json.data)) return json.data
  return []
}

function unwrapRecord(json) {
  if (!json || typeof json !== "object") return undefined
  if (json.data && typeof json.data === "object" && !Array.isArray(json.data)) return json.data
  if (!Array.isArray(json)) return json
  return undefined
}

/**
 * Projects for a server, including archived ones. A failure here is not fatal:
 * session records carry their own directory, so rows still render.
 */
async function fetchProjects(serverService, serverKey, signal) {
  if (signal && signal.aborted) return []
  const results = await Promise.allSettled([
    serverService.RequestAsync("GET", "/api/project?archived=false", undefined, { server: serverKey }),
    serverService.RequestAsync("GET", "/api/project?archived=true", undefined, { server: serverKey }),
  ])
  const byId = new Map()
  for (const result of results) {
    if (result.status !== "fulfilled") continue
    const res = result.value
    if (!res || !res.ok) continue
    for (const project of unwrapArray(res.json)) {
      if (project && project.id) byId.set(project.id, project)
    }
  }
  return Array.from(byId.values())
}

/** Session ids the server reports as running. Unknown (`undefined`) on failure. */
async function fetchRunning(serverService, serverKey, signal) {
  if (signal && signal.aborted) return undefined
  try {
    const res = await serverService.RequestAsync("GET", "/api/session/active", undefined, { server: serverKey })
    if (!res || !res.ok) return undefined
    const active = unwrapRecord(res.json)
    if (!active) return undefined
    return new Set(
      Object.entries(active)
        .filter(([, status]) => status && status.type === "running")
        .map(([sessionID]) => sessionID),
    )
  } catch {
    return undefined
  }
}

/**
 * Page one archive state of a server's root sessions. Follows `cursor.next`
 * until exhausted, guarding a cursor that repeats or fails to advance.
 */
async function loadArchiveState(serverService, server, projects, archived, running, signal, sink) {
  let collected = []
  let cursor
  const seen = new Set()

  for (;;) {
    if (signal && signal.aborted) return collected
    const query = buildQuery({
      order: "desc",
      limit: PAGE_SIZE,
      parentID: "null",
      archived,
      cursor,
    })
    const res = await serverService.RequestAsync("GET", `/api/session${query}`, undefined, { server: server.id })
    if (signal && signal.aborted) return collected
    if (!res || !res.ok) {
      throw new Error(responseError(res, "Failed to list sessions"))
    }
    const page = res.json && typeof res.json === "object" ? res.json : {}
    const items = Array.isArray(page.data) ? page.data : []
    const normalized = items
      .filter((session) => session && !session.parentID)
      .map((session) =>
        normalizeSession(server, session, projects, {
          running: running && running.has(session.id) ? true : undefined,
        }),
      )
    collected = mergeSessions(collected, normalized)
    if (typeof sink === "function") sink(collected)

    const rawNext = page.cursor && typeof page.cursor.next === "string" ? page.cursor.next : undefined
    const next = nextCursor(cursor, rawNext, seen)
    if (next === undefined) return collected
    seen.add(next)
    cursor = next
  }
}

/**
 * Load both archive states separately so archived results never depend on what
 * a default (unarchived-only) list returns.
 */
async function loadServerSessions(serverService, server, signal, sink) {
  const explorer = serverOf(server)
  if (signal && signal.aborted) return { sessions: [], projects: [] }

  const [projects, running] = await Promise.all([
    fetchProjects(serverService, explorer.id, signal),
    fetchRunning(serverService, explorer.id, signal),
  ])

  let combined = []
  const emitState = (stateRows) => {
    const keys = new Set(stateRows.map((row) => row.key))
    combined = mergeSessions(
      combined.filter((row) => !keys.has(row.key)),
      stateRows,
    )
    if (typeof sink === "function") sink(combined)
  }

  for (const archived of [false, true]) {
    if (signal && signal.aborted) break
    await loadArchiveState(serverService, explorer, projects, archived, running, signal, emitState)
  }

  return { sessions: combined, projects }
}

/**
 * Ask this server's own copy of the plugin which directories are gone.
 * Non-fatal: a server that does not load the server plugin leaves every
 * directory `unknown`, never `missing`.
 */
async function checkDirectories(serverService, serverKey, directories, signal) {
  const missing = new Set()
  const checked = new Set()
  for (let index = 0; index < directories.length; index += DIRECTORY_CHUNK) {
    if (signal && signal.aborted) break
    const chunk = directories.slice(index, index + DIRECTORY_CHUNK)
    if (chunk.length === 0) continue
    try {
      const res = await serverService.RpcAsync(RPC_ID, "check", { directories: chunk }, { server: serverKey })
      if (signal && signal.aborted) break
      if (!res || !res.ok) continue
      const reported = res.json && Array.isArray(res.json.missing) ? res.json.missing : []
      for (const directory of chunk) checked.add(directory)
      for (const directory of reported) missing.add(directory)
    } catch {
      // Unknown for this chunk; do not mark anything missing.
    }
  }
  return { missing, checked }
}

/** Archive or restore a session and verify via read-back. */
async function updateSessionArchived(serverService, serverKey, sessionId, archived) {
  const encodedId = encodeURIComponent(sessionId)
  const patchRes = await serverService.RequestAsync(
    "PATCH",
    `/api/session/${encodedId}`,
    { archived },
    { server: serverKey },
  )
  if (!patchRes || !patchRes.ok) {
    throw new Error(responseError(patchRes, "Failed to update session"))
  }

  // A server that accepts the call but ignores it must not be reported as
  // success. Read the session back and compare; a failed read is not proof of
  // failure, so only a contradicting answer counts.
  try {
    const getRes = await serverService.RequestAsync("GET", `/api/session/${encodedId}`, undefined, {
      server: serverKey,
    })
    if (!getRes || !getRes.ok) return true
    const info = unwrapRecord(getRes.json)
    if (!info || !info.time || typeof info.time !== "object") return true
    return (info.time.archived !== undefined && info.time.archived !== null) === archived
  } catch {
    return true
  }
}

/** Directories one server's rows need checked. */
function serverDirectories(rows, serverId) {
  return directoriesOf(rows.filter((row) => row.serverId === serverId))
}

/** Replace a server's rows in the shared index, keeping other servers untouched. */
function replaceServerRows(rows, serverId, next) {
  return mergeSessions(
    rows.filter((row) => row.serverId !== serverId),
    next,
  )
}

/** Rows belonging to one server. */
function rowsOfServer(rows, serverId) {
  return rows.filter((row) => row.serverId === serverId)
}

/** Apply directory results to one server's rows. */
function withDirectoryStatus(rows, serverId, result) {
  return rows.map((row) => {
    if (row.serverId !== serverId) return row
    if (result.missing.has(row.directory)) return Object.assign({}, row, { directoryStatus: "missing" })
    if (result.checked.has(row.directory)) return Object.assign({}, row, { directoryStatus: "present" })
    return row
  })
}

module.exports = {
  DIRECTORY_CHUNK,
  PAGE_SIZE,
  RPC_ID,
  checkDirectories,
  describeError,
  fetchProjects,
  fetchRunning,
  loadArchiveState,
  loadServerSessions,
  replaceServerRows,
  rowsOfServer,
  serverDirectories,
  serverOf,
  updateSessionArchived,
  withDirectoryStatus,
}
