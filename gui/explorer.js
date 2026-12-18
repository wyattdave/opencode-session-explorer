"use strict"

/**
 * Pure helpers behind the Desktop Session Explorer.
 *
 * Kept free of host runtime imports so both OpenCode Desktop's GUI plugin
 * loader and the standalone Node test suite can require this file directly.
 */

const UNTITLED = "Untitled session"
const ALL_PROJECTS = "all"
const KEY_SEPARATOR = "\n"

const DEFAULT_PREFS = Object.freeze({
  project: ALL_PROJECTS,
  archive: "all",
  sort: "updated",
  group: false,
})

const ARCHIVE_FILTERS = ["all", "unarchived", "archived"]
const SORT_MODES = ["updated", "created", "title"]

/** Key a session by its owning server and its own id. */
function sessionKey(serverId, sessionId) {
  return `${serverId}${KEY_SEPARATOR}${sessionId}`
}

/**
 * Key a project by its owning server and project id.
 * Encoded so the key is selector-safe for select controls.
 */
function projectKey(serverId, projectId) {
  return `${encodeURIComponent(serverId)}+${encodeURIComponent(projectId)}`
}

/** The last path segment of a directory, used as a project/directory label. */
function baseName(directory) {
  const parts = String(directory || "")
    .split(/[\\/]+/)
    .filter(Boolean)
  return parts.length > 0 ? parts[parts.length - 1] : String(directory || "")
}

/** Normalize a timestamp to milliseconds. */
function toMillis(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0
  return value < 100000000000 ? Math.round(value * 1000) : Math.round(value)
}

/** Resolve a project record for a session, tolerating missing metadata. */
function projectFor(session, projects) {
  const list = Array.isArray(projects) ? projects : []
  const project = list.find((candidate) => candidate && candidate.id === session.projectID)
  const sessionDirectory = session.location && typeof session.location.directory === "string" ? session.location.directory : ""
  const canonical = (project && project.canonical) || sessionDirectory
  const trimmedName = project && typeof project.name === "string" ? project.name.trim() : ""
  const name = trimmedName || baseName(canonical)
  return { id: session.projectID || "", name, directory: canonical }
}

/**
 * Normalize one API session for the explorer. `running` and `directoryStatus`
 * are supplied by the caller (both are separate reads) and default to unknown.
 */
function normalizeSession(server, session, projects, options) {
  const project = projectFor(session, projects || [])
  const opts = options || {}
  const time = session.time || {}
  const location = session.location || {}
  const title = typeof session.title === "string" ? session.title.trim() : ""

  return {
    key: sessionKey(server.id, session.id),
    serverId: server.id,
    serverName: server.name,
    sessionId: session.id,
    projectId: project.id,
    projectName: project.name,
    projectDirectory: project.directory,
    directory: typeof location.directory === "string" ? location.directory : "",
    subpath: session.subpath || undefined,
    title: title || UNTITLED,
    createdAt: toMillis(time.created),
    updatedAt: toMillis(time.updated),
    archivedAt: time.archived === undefined || time.archived === null ? undefined : toMillis(time.archived),
    parentId: session.parentID || undefined,
    running: opts.running,
    directoryStatus: opts.directoryStatus || "unknown",
  }
}

/** Merge normalized pages, dropping repeated `(serverId, sessionId)` records. */
function mergeSessions(existing, incoming) {
  const byKey = new Map()
  for (const session of existing) byKey.set(session.key, session)
  for (const session of incoming) byKey.set(session.key, session)
  return Array.from(byKey.values())
}

/** Follow a page chain once: return the next cursor unless it repeats or is empty. */
function nextCursor(previous, next, seen) {
  if (!next || next === previous || seen.has(next)) return undefined
  return next
}

/** Whether a session matches the archive filter. */
function matchesArchive(session, filter) {
  if (filter === "archived") return session.archivedAt !== undefined
  if (filter === "unarchived") return session.archivedAt === undefined
  return true
}

/** Case-insensitive text matched by the search box. */
function searchText(session) {
  return [
    session.title,
    session.projectName,
    session.projectDirectory,
    session.directory,
    session.subpath || "",
    session.sessionId,
    session.serverName,
  ]
    .join("\n")
    .toLowerCase()
}

/** Whether a session matches a trimmed, lowercased query. */
function matchesQuery(session, query) {
  const trimmed = String(query || "").trim().toLowerCase()
  return trimmed.length === 0 || searchText(session).includes(trimmed)
}

/** Stable text comparison, independent of the user's locale. */
function compareText(a, b) {
  const left = String(a || "").toLowerCase()
  const right = String(b || "").toLowerCase()
  if (left < right) return -1
  if (left > right) return 1
  return 0
}

/** Sort rows, with `(serverId, sessionId)` as the final stable tie-breaker. */
function sortSessions(rows, mode) {
  return rows.slice().sort((a, b) => {
    if (mode === "title") {
      const byTitle = compareText(a.title, b.title)
      if (byTitle !== 0) return byTitle
    } else if (mode === "created") {
      if (a.createdAt !== b.createdAt) return b.createdAt - a.createdAt
    } else if (a.updatedAt !== b.updatedAt) {
      return b.updatedAt - a.updatedAt
    }
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0
  })
}

/** Apply search, project and archive filters, then sort. */
function filterSessions(rows, filters, mode) {
  const project = filters.project
  const matched = rows.filter((row) => {
    if (project !== ALL_PROJECTS && projectKey(row.serverId, row.projectId) !== project) return false
    if (!matchesArchive(row, filters.archive)) return false
    return matchesQuery(row, filters.query)
  })
  return sortSessions(matched, mode)
}

/**
 * Projects seen in the complete metadata set, with duplicate names
 * disambiguated by their directory and, if needed, by server.
 */
function projectsOf(rows) {
  const byKey = new Map()
  for (const row of rows) {
    const key = projectKey(row.serverId, row.projectId)
    const current = byKey.get(key)
    if (current) current.count++
    else byKey.set(key, { row, count: 1 })
  }

  const raw = Array.from(byKey.entries()).map(([key, entry]) => ({
    key,
    serverId: entry.row.serverId,
    serverName: entry.row.serverName,
    projectId: entry.row.projectId,
    name: entry.row.projectName,
    directory: entry.row.projectDirectory,
    count: entry.count,
  }))

  const nameCount = new Map()
  for (const project of raw) {
    const lowered = project.name.toLowerCase()
    nameCount.set(lowered, (nameCount.get(lowered) || 0) + 1)
  }
  const serverCount = new Map()
  for (const project of raw) {
    serverCount.set(project.serverId, (serverCount.get(project.serverId) || 0) + 1)
  }
  const multiServer = serverCount.size > 1

  const directoryLabels = new Map()
  for (const project of raw) {
    if ((nameCount.get(project.name.toLowerCase()) || 0) < 2) continue
    directoryLabels.set(project.key, `${project.name} — ${baseName(project.directory)}`)
  }

  const labelCount = new Map()
  for (const project of raw) {
    const label = directoryLabels.get(project.key) || project.name
    const lowered = label.toLowerCase()
    labelCount.set(lowered, (labelCount.get(lowered) || 0) + 1)
  }

  return raw
    .map((project) => {
      const base = directoryLabels.get(project.key) || project.name
      const duplicate = (labelCount.get(base.toLowerCase()) || 0) > 1
      const name = duplicate || multiServer ? `${base} · ${project.serverName}` : base
      return Object.assign({}, project, { name })
    })
    .sort((a, b) => compareText(a.name, b.name) || compareText(a.key, b.key))
}

/** Group filtered rows by project, preserving the list's sort order inside each group. */
function groupSessions(rows, projects) {
  const nameByKey = new Map((projects || []).map((project) => [project.key, project.name]))
  const groups = new Map()
  for (const row of rows) {
    const key = projectKey(row.serverId, row.projectId)
    const list = groups.get(key)
    if (list) list.push(row)
    else groups.set(key, [row])
  }
  return Array.from(groups.entries())
    .map(([key, sessions]) => {
      const first = sessions[0]
      return {
        key,
        name: nameByKey.get(key) || first.projectName,
        serverId: first.serverId,
        directory: first.projectDirectory,
        sessions,
      }
    })
    .sort((a, b) => compareText(a.name, b.name) || compareText(a.key, b.key))
}

/** Counts shown in the footer and the archive filter. */
function archiveCounts(rows) {
  let archived = 0
  for (const row of rows) {
    if (row.archivedAt !== undefined) archived++
  }
  return { all: rows.length, unarchived: rows.length - archived, archived }
}

/** Human-readable relative time, deterministic for a supplied `now`. */
function relativeTime(timestamp, now) {
  const reference = now === undefined ? Date.now() : now
  if (timestamp <= 0) return "unknown"
  const seconds = Math.max(0, Math.round((reference - timestamp) / 1000))
  if (seconds < 45) return "just now"
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.round(hours / 24)
  if (days < 7) return `${days}d ago`
  return new Date(timestamp).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })
}

/**
 * Read stored preferences defensively. Unknown values fall back to the
 * defaults, and a project that no longer exists falls back to All.
 */
function resolvePrefs(value, availableProjects) {
  const raw = value && typeof value === "object" ? value : {}
  const archive = ARCHIVE_FILTERS.includes(raw.archive) ? raw.archive : DEFAULT_PREFS.archive
  const sort = SORT_MODES.includes(raw.sort) ? raw.sort : DEFAULT_PREFS.sort
  const project =
    typeof raw.project === "string" &&
    (raw.project === ALL_PROJECTS || availableProjects === undefined || availableProjects.includes(raw.project))
      ? raw.project
      : ALL_PROJECTS
  return { project, archive, sort, group: raw.group === true }
}

/** The subset of directories whose status should be checked. */
function directoriesOf(rows) {
  return Array.from(new Set(rows.map((row) => row.directory).filter((directory) => directory.length > 0))).sort()
}

module.exports = {
  ALL_PROJECTS,
  DEFAULT_PREFS,
  UNTITLED,
  archiveCounts,
  baseName,
  directoriesOf,
  filterSessions,
  groupSessions,
  matchesArchive,
  matchesQuery,
  mergeSessions,
  nextCursor,
  normalizeSession,
  projectKey,
  projectsOf,
  relativeTime,
  resolvePrefs,
  searchText,
  sessionKey,
  sortSessions,
  toMillis,
}
