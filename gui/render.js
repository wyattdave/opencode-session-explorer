"use strict"

const ui = require("@opencode/ui")
const {
  ALL_PROJECTS,
  archiveCounts,
  filterSessions,
  groupSessions,
  projectsOf,
  relativeTime,
  resolvePrefs,
} = require("./explorer.js")
const { resetPreferences, writePreferences } = require("./preferences.js")

/** Rows rendered at once; grows with "Show more" so thousands never mount together. */
const PAGE_SIZE = 200
const SEARCH_DEBOUNCE_MS = 180

// Frozen style objects decoded once by the host UI engine.
const ROOT_STYLE = Object.freeze({
  direction: "col",
  h: "full",
  w: "full",
  gap: 10,
  px: 16,
  pb: 14,
})

const CONTROLS_STYLE = Object.freeze({
  wrap: true,
  gap: 8,
  align: "center",
})

const CONTROL_STYLE = Object.freeze({
  gap: 6,
  align: "center",
})

const LABEL_STYLE = Object.freeze({
  size: 12,
  color: "text-weak",
  noWrap: true,
})

const BANNER_ERROR_STYLE = Object.freeze({
  direction: "row",
  gap: 8,
  align: "center",
  px: 10,
  py: 7,
  radius: 6,
  fill: "status-danger-bg",
  border: "status-danger",
})

const BANNER_WARN_STYLE = Object.freeze({
  direction: "row",
  gap: 8,
  align: "center",
  px: 10,
  py: 7,
  radius: 6,
  fill: "status-warning-bg",
  border: "status-warning",
})

const BANNER_INFO_STYLE = Object.freeze({
  direction: "row",
  gap: 8,
  align: "center",
  px: 10,
  py: 7,
  radius: 6,
  fill: "status-info-bg",
  border: "status-info",
})

const RESULTS_FRAME_STYLE = Object.freeze({
  direction: "col",
  grow: 1,
  minH: 180,
  w: "full",
  radius: 8,
  border: "border-weak",
  fill: "surface-1",
  clip: true,
  pad: 4,
})

const STATE_BOX_STYLE = Object.freeze({
  grow: 1,
  w: "full",
  center: true,
  gap: 8,
  px: 16,
  py: 32,
})

const STATE_TITLE_STYLE = Object.freeze({
  size: 14,
  weight: "semibold",
  color: "text-strong",
  textAlign: "center",
})

const STATE_DESC_STYLE = Object.freeze({
  size: 13,
  color: "text-weak",
  textAlign: "center",
  wrap: true,
})

const GROUP_HEADER_STYLE = Object.freeze({
  w: "full",
  gap: 6,
  align: "center",
  px: 8,
  py: 6,
  radius: 6,
  hover: "surface-hover",
  cursor: "pointer",
})

const GROUP_TITLE_STYLE = Object.freeze({
  size: 11,
  weight: "semibold",
  color: "text-weak",
  tracking: 0.6,
  truncate: true,
})

const GROUP_COUNT_STYLE = Object.freeze({
  size: 11,
  color: "text-faint",
  tabular: true,
})

const ROW_STYLE = Object.freeze({
  w: "full",
  gap: 8,
  align: "center",
  px: 10,
  py: 7,
  radius: 6,
  hover: "surface-hover",
  press: "surface-press",
  hoverGroup: true,
  cursor: "pointer",
})

const ROW_MAIN_STYLE = Object.freeze({
  grow: 1,
  shrink: true,
  gap: 3,
})

const ROW_TITLE_STYLE = Object.freeze({
  size: 13,
  weight: "semibold",
  color: "text-strong",
  truncate: true,
})

const ROW_META_STYLE = Object.freeze({
  wrap: true,
  gap: 8,
  align: "center",
})

const ROW_META_TEXT = Object.freeze({
  size: 11,
  color: "text-weak",
  noWrap: true,
})

const ROW_PROJECT_TEXT = Object.freeze({
  size: 11,
  color: "text-weak",
  truncate: true,
  maxW: 180,
})

const BADGE_WARN_STYLE = Object.freeze({
  px: 5,
  py: 1,
  radius: 4,
  fill: "status-warning-bg",
  border: "status-warning",
})

const BADGE_SUCCESS_STYLE = Object.freeze({
  px: 5,
  py: 1,
  radius: 4,
  fill: "status-success-bg",
  border: "status-success",
})

const BADGE_DANGER_STYLE = Object.freeze({
  px: 5,
  py: 1,
  radius: 4,
  fill: "status-danger-bg",
  border: "status-danger",
})

const BADGE_TEXT_STYLE = Object.freeze({
  size: 10,
  weight: "semibold",
  noWrap: true,
})

const FOOTER_STYLE = Object.freeze({
  w: "full",
  gap: 12,
  align: "center",
  pt: 4,
})

const STATUS_ROW_STYLE = Object.freeze({
  grow: 1,
  wrap: true,
  gap: 8,
  align: "center",
})

function createExplorerView(ctx, controller, closeDialog) {
  const Store = ctx.GetService("Store")
  const Menu = ctx.GetService("Menu")
  const I18n = ctx.GetService("I18n")

  const prefsStore = Store.Value("prefs", {})
  const searchEditor = ctx.CreateEditor("")
  const uiSignal = ctx.CreateSignal()

  let debouncedQuery = ""
  let queryTimer
  let limit = PAGE_SIZE
  let activeKey
  let collapsed = new Set()
  let lastFilterSignature = ""
  let scrollToIndex

  const t = (key, args) => I18n.T(key, args)

  const redraw = () => {
    uiSignal.Fire()
  }

  const editorChangedConn = searchEditor.Changed.Connect((text) => {
    if (queryTimer !== undefined) clearTimeout(queryTimer)
    queryTimer = setTimeout(() => {
      queryTimer = undefined
      debouncedQuery = typeof text === "string" ? text : searchEditor.Text()
      redraw()
    }, SEARCH_DEBOUNCE_MS)
    redraw()
  })

  const editorKeyConn = searchEditor.KeyPressed.Connect((keyName) => {
    if (keyName === "Escape") {
      closeDialog()
      return
    }
    if (keyName === "ArrowDown") {
      searchEditor.Blur()
      const current = computeModel()
      if (current.filtered.length > 0) {
        activeKey = current.filtered[0].key
        scrollToIndex = findDisplayIndex(current.displayItems, activeKey)
        redraw()
      }
    }
  })

  const prefsChangedConn = prefsStore.Changed.Connect(() => {
    redraw()
  })

  const computeModel = () => {
    const state = controller.snapshot()
    const rows = state.rows
    const projects = projectsOf(rows)
    const availableProjects = projects.map((project) => project.key)
    const prefs = resolvePrefs(prefsStore.Get(), rows.length > 0 ? availableProjects : undefined)

    const signature = [debouncedQuery, prefs.project, prefs.archive, prefs.sort].join("\u0000")
    if (signature !== lastFilterSignature) {
      lastFilterSignature = signature
      limit = PAGE_SIZE
      activeKey = undefined
      scrollToIndex = undefined
    }

    const filtered = filterSessions(
      rows,
      { query: debouncedQuery, project: prefs.project, archive: prefs.archive },
      prefs.sort,
    )

    if (filtered.length === 0) {
      activeKey = undefined
    } else if (activeKey === undefined || !filtered.some((row) => row.key === activeKey)) {
      activeKey = filtered[0].key
    }

    const shown = filtered.slice(0, limit)
    const counts = archiveCounts(rows)
    const multiServer = new Set(rows.map((row) => row.serverId)).size > 1

    const displayItems = []
    if (prefs.group) {
      const allGroups = groupSessions(filtered, projects)
      const countByKey = new Map(allGroups.map((group) => [group.key, group.sessions.length]))
      const shownGroups = groupSessions(shown, projects)
      for (const group of shownGroups) {
        const isCollapsed = collapsed.has(group.key)
        displayItems.push({
          kind: "group",
          key: `group:${group.key}`,
          group,
          count: countByKey.get(group.key) || group.sessions.length,
          collapsed: isCollapsed,
        })
        if (!isCollapsed) {
          for (const session of group.sessions) {
            displayItems.push({
              kind: "session",
              key: `session:${session.key}`,
              session,
            })
          }
        }
      }
    } else {
      for (const session of shown) {
        displayItems.push({
          kind: "session",
          key: `session:${session.key}`,
          session,
        })
      }
    }

    return {
      state,
      rows,
      projects,
      prefs,
      filtered,
      shown,
      counts,
      multiServer,
      displayItems,
    }
  }

  const findDisplayIndex = (displayItems, targetSessionKey) => {
    const idx = displayItems.findIndex((item) => item.kind === "session" && item.session.key === targetSessionKey)
    return idx >= 0 ? idx : undefined
  }

  const openSessionAndClose = async (session) => {
    const opened = await controller.openSession(session)
    if (opened) closeDialog()
  }

  const openActive = () => {
    const model = computeModel()
    const current = model.filtered.find((row) => row.key === activeKey)
    if (current) void openSessionAndClose(current)
  }

  const moveSelection = (delta) => {
    const model = computeModel()
    const list = model.filtered
    if (list.length === 0) return
    const index = Math.max(0, list.findIndex((row) => row.key === activeKey))
    if (delta < 0 && index <= 0) {
      searchEditor.Focus()
      return
    }
    const next = Math.min(list.length - 1, Math.max(0, index + delta))
    const row = list[next]
    if (!row) return
    activeKey = row.key
    if (next >= limit) limit = next + PAGE_SIZE
    const updated = computeModel()
    scrollToIndex = findDisplayIndex(updated.displayItems, activeKey)
    redraw()
  }

  const onFrameKey = (event) => {
    const keyName = event && event.keyName
    if (keyName === "Escape") {
      closeDialog()
      return
    }
    if (searchEditor.Focused()) return
    if (keyName === "ArrowDown") {
      moveSelection(1)
      return
    }
    if (keyName === "ArrowUp") {
      moveSelection(-1)
      return
    }
    if (keyName === "Home") {
      const model = computeModel()
      if (model.filtered.length > 0) {
        activeKey = model.filtered[0].key
        scrollToIndex = findDisplayIndex(model.displayItems, activeKey)
        redraw()
      }
      return
    }
    if (keyName === "End") {
      const model = computeModel()
      if (model.filtered.length > 0) {
        const last = model.filtered[model.filtered.length - 1]
        activeKey = last.key
        limit = model.filtered.length
        const updated = computeModel()
        scrollToIndex = findDisplayIndex(updated.displayItems, activeKey)
        redraw()
      }
      return
    }
    if (keyName === "Enter") {
      openActive()
    }
  }

  const updatePrefs = (patch) => {
    const model = computeModel()
    writePreferences(prefsStore, Object.assign({}, model.prefs, patch))
    redraw()
  }

  const resetFilters = () => {
    resetPreferences(prefsStore)
    if (queryTimer !== undefined) {
      clearTimeout(queryTimer)
      queryTimer = undefined
    }
    debouncedQuery = ""
    searchEditor.SetText("")
    limit = PAGE_SIZE
    redraw()
  }

  const toggleGroup = (groupKey) => {
    const next = new Set(collapsed)
    if (next.has(groupKey)) next.delete(groupKey)
    else next.add(groupKey)
    collapsed = next
    redraw()
  }

  const openRowMenu = async (anchorKey, session) => {
    const archived = session.archivedAt !== undefined
    const items = [
      { id: "open", title: t("action.open"), icon: "enter" },
    ]
    if (archived) {
      items.push({ id: "restoreAndOpen", title: t("action.restoreAndOpen"), icon: "archive" })
    }
    items.push({ kind: "separator" })
    if (archived) {
      items.push({ id: "restore", title: t("action.restore"), icon: "arrow-undo-down" })
    } else {
      items.push({
        id: "archive",
        title: t("action.archive"),
        icon: "archive",
        enabled: session.running !== true,
      })
    }
    items.push({ id: "copyId", title: t("action.copyId"), icon: "copy" })

    const picked = await Menu.OpenAsync({
      anchorKey,
      items,
      label: `${t("action.more")}: ${session.title}`,
      side: "bottom",
      align: "end",
    })
    if (!picked) return
    if (picked === "open") {
      await openSessionAndClose(session)
    } else if (picked === "restoreAndOpen") {
      const opened = await controller.restoreAndOpen(session)
      if (opened) closeDialog()
    } else if (picked === "restore") {
      await controller.setArchived(session, false)
    } else if (picked === "archive") {
      await controller.setArchived(session, true)
    } else if (picked === "copyId") {
      controller.copyId(session)
    }
  }

  const renderBadge = (text, style, inkColor, help) =>
    ui.row(style, help ? { help } : undefined, [
      ui.text(text, BADGE_TEXT_STYLE, { color: inkColor }),
    ])

  const renderSessionRow = (session, multiServer) => {
    const archived = session.archivedAt !== undefined
    const isActive = activeKey === session.key
    const anchorKey = `se-more-${session.key.replace(/[^a-zA-Z0-9_-]/g, "_")}`

    const metaChildren = [
      ui.text(session.projectName, ROW_PROJECT_TEXT, { help: session.projectDirectory }),
    ]
    if (multiServer) {
      metaChildren.push(ui.text(session.serverName, ROW_META_TEXT))
    }
    if (archived) {
      metaChildren.push(renderBadge(t("row.archived"), BADGE_WARN_STYLE, "status-warning"))
    }
    if (session.running === true) {
      metaChildren.push(renderBadge(t("row.running"), BADGE_SUCCESS_STYLE, "status-success"))
    }
    if (session.directoryStatus === "missing") {
      metaChildren.push(renderBadge(t("row.missing"), BADGE_DANGER_STYLE, "status-danger", session.directory))
    }
    metaChildren.push(
      ui.text(t("row.updated", { time: relativeTime(session.updatedAt) }), ROW_META_TEXT, {
        help: session.updatedAt > 0 ? new Date(session.updatedAt).toLocaleString() : undefined,
      }),
    )

    return ui.row(
      ROW_STYLE,
      {
        key: `se-row-${session.key}`,
        selected: isActive,
        border: isActive ? "border-base" : undefined,
        onHover: (event) => {
          if (event && event.entered && activeKey !== session.key) {
            activeKey = session.key
            redraw()
          }
        },
        onPress: () => {
          void openSessionAndClose(session)
        },
      },
      [
        ui.col(ROW_MAIN_STYLE, { help: session.directory }, [
          ui.text(session.title, ROW_TITLE_STYLE),
          ui.row(ROW_META_STYLE, metaChildren),
        ]),
        ui.row({ gap: 4, align: "center" }, [
          ui.button({
            text: t("action.open"),
            variant: "ghost",
            size: "small",
            onPress: () => {
              void openSessionAndClose(session)
            },
          }),
          ui.iconButton({
            key: anchorKey,
            icon: "outline-dots",
            variant: "ghost",
            size: "small",
            label: `${t("action.more")}: ${session.title}`,
            help: t("action.more"),
            menuTrigger: true,
            onPress: () => {
              void openRowMenu(anchorKey, session)
            },
          }),
        ]),
      ],
    )
  }

  const renderGroupRow = (item) =>
    ui.row(
      GROUP_HEADER_STYLE,
      {
        key: item.key,
        onPress: () => toggleGroup(item.group.key),
      },
      [
        ui.icon(item.collapsed ? "chevron-right" : "chevron-down", { size: 12, color: "icon-weak" }),
        ui.text(item.group.name.toUpperCase(), GROUP_TITLE_STYLE),
        ui.text(`(${t("group.count", { count: item.count })})`, GROUP_COUNT_STYLE),
      ],
    )

  const focusSearch = () => {
    try {
      searchEditor.Focus()
    } catch {
      // Ignore if editor is not attached yet.
    }
  }

  const render = (view) => {
    const locale = I18n.Locale()
    const localeKey = locale && locale.id ? locale.id : ""
    const memoVersion = [
      controller.version(),
      uiSignal.Version(),
      searchEditor.Version(),
      prefsStore.Version(),
      view.dark ? "d" : "l",
      localeKey,
    ].join(":")

    return view.Memo("se-dialog-root", memoVersion, () => {
      const model = computeModel()
      const { state, rows, projects, prefs, filtered, shown, counts, multiServer, displayItems } = model
      const hasRows = rows.length > 0
      const hasServers = state.servers.length > 0
      const failed = state.servers.filter((server) => server.status === "error")
      const incompatible = state.servers.filter((server) => server.status === "incompatible")
      const disconnected = state.servers.filter((server) => !server.connected && server.status !== "incompatible")
      const emptyBecauseError = !state.loading && !state.waiting && !hasRows && (failed.length > 0 || !hasServers)

      const projectOptions = [
        { value: ALL_PROJECTS, label: t("filter.allProjects") },
        ...projects.map((project) => ({
          value: project.key,
          label: hasRows ? `${project.name} (${project.count})` : project.name,
        })),
      ]

      const archiveOptions = [
        { value: "all", label: hasRows ? `${t("filter.all")} (${counts.all})` : t("filter.all") },
        { value: "unarchived", label: hasRows ? `${t("filter.unarchived")} (${counts.unarchived})` : t("filter.unarchived") },
        { value: "archived", label: hasRows ? `${t("filter.archived")} (${counts.archived})` : t("filter.archived") },
      ]

      const sortOptions = [
        { value: "updated", label: t("filter.sort.updated") },
        { value: "created", label: t("filter.sort.created") },
        { value: "title", label: t("filter.sort.title") },
      ]

      const children = [
        ui.dialogHeader({
          title: t("dialog.title"),
          description: t("dialog.description"),
          wrapTitle: false,
        }),
        ui.field({
          key: "se-search",
          editor: searchEditor,
          w: "full",
          size: "large",
          icon: "magnifying-glass",
          label: t("search.label"),
          placeholder: t("search.placeholder"),
          clearable: searchEditor.Text().length > 0,
          keys: ["ArrowDown", "Escape"],
          onSubmit: openActive,
        }),
        ui.row(CONTROLS_STYLE, [
          ui.row(CONTROL_STYLE, [
            ui.text(t("filter.project"), LABEL_STYLE),
            ui.select({
              label: t("filter.project"),
              options: projectOptions,
              value: prefs.project,
              onChange: (event) => {
                if (event && typeof event.value === "string") updatePrefs({ project: event.value })
              },
            }),
          ]),
          ui.row(CONTROL_STYLE, [
            ui.text(t("filter.archive"), LABEL_STYLE),
            ui.select({
              label: t("filter.archive"),
              options: archiveOptions,
              value: prefs.archive,
              onChange: (event) => {
                if (event && typeof event.value === "string") updatePrefs({ archive: event.value })
              },
            }),
          ]),
          ui.row(CONTROL_STYLE, [
            ui.text(t("filter.sort"), LABEL_STYLE),
            ui.select({
              label: t("filter.sort"),
              options: sortOptions,
              value: prefs.sort,
              onChange: (event) => {
                if (event && typeof event.value === "string") updatePrefs({ sort: event.value })
              },
            }),
          ]),
          ui.row(CONTROL_STYLE, [
            ui.switch({
              checked: prefs.group,
              label: t("filter.group"),
              onChange: (event) => updatePrefs({ group: Boolean(event && event.checked) }),
            }),
            ui.text(t("filter.group"), LABEL_STYLE),
          ]),
          ui.spacer(),
          ui.button({
            text: t("filter.reset"),
            variant: "ghost",
            size: "small",
            onPress: resetFilters,
          }),
          ui.iconButton({
            icon: "refresh",
            label: t("action.refresh"),
            help: t("action.refresh"),
            disabled: state.loading,
            onPress: () => controller.refresh(),
          }),
        ]),
      ]

      if (incompatible.length > 0) {
        children.push(
          ui.frame(BANNER_ERROR_STYLE, [
            ui.icon("circle-exclamation", { size: 14, color: "status-danger" }),
            ui.text(`${t("state.incompatible")} ${incompatible.map((server) => server.name).join(", ")}`, {
              size: 12,
              color: "status-danger",
              grow: 1,
              wrap: true,
            }),
          ]),
        )
      }

      if (failed.length > 0 && hasRows) {
        children.push(
          ui.frame(BANNER_ERROR_STYLE, [
            ui.icon("circle-exclamation", { size: 14, color: "status-danger" }),
            ui.text(`${t("state.partial")}: ${failed.map((server) => server.name).join(", ")}`, {
              size: 12,
              color: "status-danger",
              grow: 1,
              wrap: true,
            }),
            ui.button({
              text: t("state.retry"),
              size: "small",
              variant: "ghost",
              onPress: () => controller.refresh(),
            }),
          ]),
        )
      }

      if (disconnected.length > 0) {
        children.push(
          ui.frame(BANNER_WARN_STYLE, [
            ui.icon("circle-exclamation", { size: 14, color: "status-warning" }),
            ui.text(t("state.disconnected"), {
              size: 12,
              color: "status-warning",
              grow: 1,
              wrap: true,
            }),
          ]),
        )
      }

      if (state.stale && hasRows && !state.loading) {
        children.push(
          ui.frame(BANNER_INFO_STYLE, [
            ui.icon("info", { size: 14, color: "status-info" }),
            ui.text(t("state.stale"), {
              size: 12,
              color: "status-info",
              grow: 1,
              wrap: true,
            }),
            ui.button({
              text: t("state.retry"),
              size: "small",
              variant: "ghost",
              onPress: () => controller.refresh(),
            }),
          ]),
        )
      }

      // Results area
      let resultsContent
      if (state.waiting) {
        resultsContent = ui.col(STATE_BOX_STYLE, [
          ui.loader({ size: 20 }),
          ui.text(t("state.connecting"), STATE_DESC_STYLE),
        ])
      } else if (!hasRows && state.loading) {
        resultsContent = ui.col(STATE_BOX_STYLE, [
          ui.loader({ size: 20 }),
          ui.text(t("state.loading"), STATE_DESC_STYLE),
        ])
      } else if (emptyBecauseError) {
        resultsContent = ui.col(STATE_BOX_STYLE, [
          ui.icon("circle-exclamation", { size: 20, color: "status-danger" }),
          ui.text(t("state.error"), STATE_TITLE_STYLE),
          ui.text(
            failed.map((server) => `${server.name}: ${server.message || ""}`).join(" · "),
            STATE_DESC_STYLE,
          ),
          ui.button({
            text: t("state.retry"),
            size: "small",
            onPress: () => controller.refresh(),
          }),
        ])
      } else if (!hasRows) {
        resultsContent = ui.col(STATE_BOX_STYLE, [
          ui.text(t("state.empty"), STATE_TITLE_STYLE),
          ui.text(t("state.empty.description"), STATE_DESC_STYLE),
        ])
      } else if (filtered.length === 0) {
        resultsContent = ui.col(STATE_BOX_STYLE, [
          ui.text(t("state.noMatches"), STATE_TITLE_STYLE),
          ui.text(t("state.noMatches.description"), STATE_DESC_STYLE),
          ui.button({
            text: t("filter.reset"),
            size: "small",
            onPress: resetFilters,
          }),
        ])
      } else {
        const listVersion = [
          memoVersion,
          activeKey || "",
          limit,
          displayItems.length,
        ].join(":")

        resultsContent = ui.virtualList({
          key: "se-results-list",
          w: "full",
          h: "full",
          grow: 1,
          count: displayItems.length,
          estimatedRowHeight: 54,
          gap: 2,
          version: listVersion,
          scrollToIndex,
          rowKey: (index) => displayItems[index].key,
          renderRow: (index) => {
            const item = displayItems[index]
            if (item.kind === "group") return renderGroupRow(item)
            return renderSessionRow(item.session, multiServer)
          },
        })
      }

      children.push(ui.frame(RESULTS_FRAME_STYLE, [resultsContent]))

      // Footer
      const statusColor = failed.length > 0 ? "status-danger" : "text-weak"
      const statusChildren = []
      if (state.loading) {
        statusChildren.push(ui.loader({ size: 12 }))
        statusChildren.push(ui.text(hasRows ? t("state.refreshing") : t("state.loading"), { size: 12, color: statusColor }))
      }
      statusChildren.push(
        ui.text(t("state.showing", { shown: shown.length, total: filtered.length }), {
          size: 12,
          color: statusColor,
          tabular: true,
        }),
      )
      if (state.loading && hasRows) {
        statusChildren.push(ui.text(t("state.partialCounts"), { size: 12, color: "text-faint" }))
      }

      const footerChildren = [ui.row(STATUS_ROW_STYLE, statusChildren)]
      if (shown.length < filtered.length) {
        footerChildren.push(
          ui.button({
            text: t("state.loadMore"),
            size: "small",
            onPress: () => {
              limit += PAGE_SIZE
              redraw()
            },
          }),
        )
      }
      children.push(ui.row(FOOTER_STYLE, footerChildren))

      return ui.frame(
        ROOT_STYLE,
        {
          key: "se-dialog-frame",
          focusable: true,
          keys: ["ArrowDown", "ArrowUp", "Home", "End", "Enter", "Escape"],
          onKey: onFrameKey,
        },
        children,
      )
    })
  }

  const dispose = () => {
    if (queryTimer !== undefined) {
      clearTimeout(queryTimer)
      queryTimer = undefined
    }
    for (const conn of [editorChangedConn, editorKeyConn, prefsChangedConn]) {
      try {
        if (conn && conn.Connected) conn.Disconnect()
      } catch {
        // Ignore teardown errors.
      }
    }
  }

  return {
    focusSearch,
    render,
    dispose,
  }
}

module.exports = {
  PAGE_SIZE,
  createExplorerView,
}
