"use strict"

const { ALL_PROJECTS, DEFAULT_PREFS, resolvePrefs } = require("./explorer.js")

/**
 * Preferences store wrapper around `Store.Value("prefs", {})`.
 * Only the four UI preference fields are persisted; search text is never stored.
 */

function readPreferences(storeValue, availableProjects) {
  const current = storeValue && typeof storeValue.Get === "function" ? storeValue.Get() : {}
  return resolvePrefs(current, availableProjects)
}

function writePreferences(storeValue, prefs) {
  if (!storeValue || typeof storeValue.Set !== "function") return
  storeValue.Set({
    project: prefs.project,
    archive: prefs.archive,
    sort: prefs.sort,
    group: prefs.group === true,
  })
}

function resetPreferences(storeValue) {
  writePreferences(storeValue, {
    project: ALL_PROJECTS,
    archive: DEFAULT_PREFS.archive,
    sort: DEFAULT_PREFS.sort,
    group: DEFAULT_PREFS.group,
  })
}

module.exports = {
  readPreferences,
  resetPreferences,
  writePreferences,
}
