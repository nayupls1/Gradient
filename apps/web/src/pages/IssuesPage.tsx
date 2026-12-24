import { compareIssues, type Issue } from "@gradient/domain"
import * as stylex from "@stylexjs/stylex"
import { useNavigate, useParams } from "@solidjs/router"
import { createEffect, createMemo, createSignal, flush, Show, untrack, useContext } from "solid-js"
import { ComposerContext, ProjectDialogsContext, Sync } from "../app/context.ts"
import { github } from "../app/github.ts"
import { FilterBar, type FilterApis, filterFor, setFilterFor } from "../app/FilterBar.tsx"
import { GithubRepoPicker } from "../app/GithubRepoPicker.tsx"
import { type PickerApis, useIssueCommands } from "../app/issueCommands.ts"
import { ProjectGlyph } from "../app/ProjectGlyph.tsx"
import { useIssueActions } from "../app/properties.tsx"
import { Shortcut, useCommands, useScope } from "../keys/solid.tsx"
import { adjacentState, columnEdge, type IssueGroup, movePatch, stepColumn, stepRow } from "../lib/board.ts"
import { defaultTeam, findTeam, formatRelative, issueHref, projectRepo, teamHref, teamSettingsHref, teamStates } from "../lib/select.ts"
import { TeamBadge } from "../app/TeamBadge.tsx"
import { KeyScope } from "../keys/solid.tsx"
import { emptyFilter, entryMatcher, indexIssues, isFiltering } from "../lib/filter.ts"
import { loadRecord, saveRecord } from "../lib/storage.ts"
import { colors } from "../lib/tokens.stylex.ts"
import { Badge } from "../ui/badge.tsx"
import { Button, type ButtonProps } from "../ui/button.tsx"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "../ui/dropdown-menu.tsx"
import {
  BoardIcon,
  GithubIcon,
  ListIcon,
  MoreIcon,
  PencilIcon,
  PlusIcon,
  RefreshIcon,
  SettingsIcon,
  TrashIcon,
  UnlinkIcon
} from "../ui/icons.tsx"
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group.tsx"
import { PageHeader } from "./Header.tsx"
import { IssueBoard } from "./IssueBoard.tsx"
import { isCollapsed, IssueList, type IssueViewApi, toggleCollapsed } from "./IssueList.tsx"

const s = stylex.create({
  /** Stands in for the list when there is nothing to show. */
  blank: { flexGrow: 1, minHeight: 0 },
  empty: {
    display: "grid",
    placeItems: "center",
    alignContent: "center",
    gap: 12,
    height: "60%",
    color: colors.mutedForeground
  },
  repoChip: { color: colors.mutedForeground },
  repoDot: { width: 6, height: 6, borderRadius: "50%" },
  repoOk: { backgroundColor: "#46a758" },
  repoBad: { backgroundColor: colors.destructive },
  menu: { minWidth: 220 },
  headerCount: { color: colors.mutedForeground, fontWeight: 400 },
  layout: { height: "1.5rem", minWidth: "1.75rem", paddingInline: 0 }
})

/** How a list is shown, remembered per list (a team's, a project's) across reloads. */
type Layout = "list" | "board"
const LAYOUT_KEY = "gradient.layout"
const [layouts, setLayouts] = createSignal(loadRecord<Layout>(LAYOUT_KEY))

/** The repository a project syncs with: link one from a dropdown, or see its state and unlink. */
const ProjectRepo = (props: { projectId: string }) => {
  const sync = useContext(Sync)
  const repo = () => projectRepo(sync.state, props.projectId)
  const [busy, setBusy] = createSignal(false)
  const report = (e: unknown) => alert((e as { message?: string }).message ?? String(e))

  const link = async (owner: string, name: string) => {
    const project = sync.state.projects[props.projectId]
    if (!project) return
    const loose = Object.values(sync.state.issues).filter(
      (i) => i.projectId === project.id && i.github === null && i.archivedAt === null
    ).length
    const pushExisting = loose > 0 &&
      confirm(`Also create this project's ${loose} existing issue${loose === 1 ? "" : "s"} on ${owner}/${name}?`)
    setBusy(true)
    try {
      await github.linkRepo(sync, { teamId: project.teamId, projectId: project.id, owner, name, pushExisting })
    } catch (e) {
      report(e)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Show
      when={repo()}
      fallback={
        <GithubRepoPicker
          align="end"
          onPick={(r) => void link(r.owner, r.name)}
          trigger={(p) => (
            <Button {...(p as ButtonProps)} size="xs" variant="ghost" disabled={busy()}>
              <GithubIcon size={13} />
              {busy() ? "Importing…" : "Link GitHub repo"}
            </Button>
          )}
        />
      }
    >
      {(r) => (
        <Badge
          variant="outline"
          xstyle={s.repoChip}
          render={
            <a
              href={`https://github.com/${r().owner}/${r().name}`}
              target="_blank"
              rel="noreferrer"
              title={r().lastError ?? (r().lastSyncedAt ? `Synced ${formatRelative(r().lastSyncedAt!)}` : "Not synced yet")}
            />
          }
        >
          <span {...stylex.attrs(s.repoDot, r().lastError ? s.repoBad : s.repoOk)} />
          <GithubIcon size={12} />
          {r().owner}/{r().name}
        </Badge>
      )}
    </Show>
  )
}

/** Rename, sync, unlink or delete the project. */
const ProjectMenu = (props: { projectId: string }) => {
  const sync = useContext(Sync)
  const dialogs = useContext(ProjectDialogsContext)
  const navigate = useNavigate()
  const repo = () => projectRepo(sync.state, props.projectId)
  const call = (work: () => Promise<unknown>) =>
    work().catch((e) => alert((e as { message?: string }).message ?? String(e)))
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={(p) => (
          <Button {...(p as ButtonProps)} variant="ghost" size="icon-sm" title="Project actions">
            <MoreIcon size={15} />
          </Button>
        )}
      />
      <DropdownMenuContent align="end" xstyle={s.menu}>
        <KeyScope name="menu" blocking>
          <DropdownMenuItem onClick={() => dialogs.edit(props.projectId)}>
            <PencilIcon size={14} /> Edit project…
          </DropdownMenuItem>
          <Show when={repo()}>
            {(r) => (
              <>
                <DropdownMenuItem onClick={() => void call(() => sync.call((c) => c.GithubSyncNow({ repoId: r().id })))}>
                  <RefreshIcon size={14} /> Sync with GitHub now
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => {
                    if (confirm(`Unlink ${r().owner}/${r().name}? Issues stay in the project.`)) {
                      void call(() => sync.call((c) => c.GithubUnlinkRepo({ repoId: r().id })))
                    }
                  }}
                >
                  <UnlinkIcon size={14} /> Unlink {r().owner}/{r().name}
                </DropdownMenuItem>
              </>
            )}
          </Show>
          <DropdownMenuSeparator />
          <Show
            when={!repo()}
            fallback={
              <DropdownMenuGroup>
                <DropdownMenuLabel>Unlink the repository to delete the project.</DropdownMenuLabel>
              </DropdownMenuGroup>
            }
          >
            <DropdownMenuItem
              variant="destructive"
              onClick={() => {
                const project = sync.state.projects[props.projectId]
                if (project && confirm(`Delete the project "${project.name}"? Its issues stay, without a project.`)) {
                  const team = sync.state.teams[project.teamId]
                  sync.mutate({ _tag: "ProjectDelete", id: project.id })
                  navigate(team ? teamHref(team) : "/")
                }
              }}
            >
              <TrashIcon size={14} /> Delete project
            </DropdownMenuItem>
          </Show>
        </KeyScope>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export const IssuesPage = () => {
  const sync = useContext(Sync)
  const composer = useContext(ComposerContext)
  const projectDialogs = useContext(ProjectDialogsContext)
  const actions = useIssueActions()
  const navigate = useNavigate()
  const params = useParams()
  /** The project this page shows, or undefined for all of a team's issues. */
  const projectId = () => params.id
  const project = () => (projectId() ? sync.state.projects[projectId()!] : undefined)
  /** The team shown: the project's, the one in the URL (/team/KEY), else the viewer's first. */
  const team = () =>
    project() ? sync.state.teams[project()!.teamId] : params.key ? findTeam(sync.state, params.key) : defaultTeam(sync.state)
  /** A URL that names a project or team that does not exist. */
  const missing = () => (projectId() ? (project() ? null : "This project does not exist, or was deleted.") : params.key && !team() ? "This team does not exist, or was deleted." : null)
  const [focusTarget, setFocusedId] = createSignal<string | null>(null)
  const apis = new Map<string, PickerApis>()
  const filterApis: FilterApis = {}

  /** Each list keeps its own search and filters: a project's, or a team's. */
  const view = () => projectId() ?? team()?.id ?? ""
  const filter = () => filterFor(view())
  const setFilter = (next: Parameters<typeof setFilterFor>[1]) => setFilterFor(view(), next)
  const filtering = () => isFiltering(filter())

  /** The list's issues before filtering. */
  const unfiltered = createMemo(() => {
    const t = team()
    if (!t) return []
    const only = projectId()
    return Object.values(sync.state.issues).filter(
      (i) => i.teamId === t.id && i.archivedAt === null && (!only || i.projectId === only)
    )
  })
  /**
   * The issues as plain entries, grouped by status and sorted. Rebuilt when the
   * issues change, not while typing: a keystroke only filters these entries.
   */
  const entries = createMemo(() => indexIssues(sync.state, unfiltered()))
  const sorted = createMemo(() => {
    const t = team()
    if (!t) return []
    const all = entries()
    return teamStates(sync.state, t.id).map((state) => ({
      state,
      entries: all.filter((e) => e.stateId === state.id).sort(compareIssues)
    }))
  })
  /** Every status with the issues that pass the filter: the board shows empty columns too, the list does not. */
  const columns = createMemo((): ReadonlyArray<IssueGroup> => {
    const f = filter()
    const keep = isFiltering(f) ? entryMatcher(f) : () => true
    return sorted().map((g) => ({ state: g.state, issues: g.entries.filter(keep).map((e) => e.issue) }))
  })
  const groups = createMemo(() => columns().filter((g) => g.issues.length > 0))
  const total = () => unfiltered().length
  const shown = () => groups().reduce((n, g) => n + g.issues.length, 0)

  const board = () => layouts()[view()] === "board"
  const setLayout = (layout: Layout) => {
    const next = { ...layouts(), [view()]: layout }
    setLayouts(next)
    saveRecord(LAYOUT_KEY, next)
  }
  let shownView: IssueViewApi | undefined
  const viewRef = (api: IssueViewApi) => {
    shownView = api
  }

  /** Issues the keyboard can reach, in order. The board has no collapsed groups. */
  const order = createMemo(() => groups().flatMap((g) => (!board() && isCollapsed(g.state) ? [] : g.issues.map((i) => i.id))))
  /** The focused row, dropped automatically when that issue leaves the list. */
  const focusedId = createMemo(() => {
    const id = focusTarget()
    return id && order().includes(id) ? id : null
  })
  const focused = () => {
    const id = focusedId()
    return id ? sync.state.issues[id] : undefined
  }
  /**
   * Keep the focused row in view when the keyboard moves focus, when the issue
   * moves (another status, or another place in it), and when the layout
   * changes. Focus that follows the pointer is already on screen, so it does
   * not scroll.
   */
  let pointerFocus = false
  const focusKey = createMemo(() => {
    const issue = focused()
    return issue ? `${issue.id} ${issue.stateId} ${issue.sortOrder} ${board()}` : null
  })
  createEffect(
    () => focusKey(),
    () =>
      untrack(() => {
        const issue = focused()
        if (issue && !pointerFocus) shownView?.reveal(issue)
        pointerFocus = false
      })
  )
  const focusFromPointer = (id: string) => {
    pointerFocus = true
    setFocusedId(id)
  }

  const move = (delta: number) => {
    if (board()) return setFocusedId(stepRow(columns(), focusedId(), delta))
    const ids = order()
    if (ids.length === 0) return
    const index = ids.indexOf(focusedId() ?? "")
    const next = index === -1 ? (delta > 0 ? 0 : ids.length - 1) : Math.min(Math.max(index + delta, 0), ids.length - 1)
    setFocusedId(ids[next]!)
  }

  /** Puts an issue at `index` among the other cards of a column, changing its status if that is another column. */
  const place = (issue: Issue, stateId: string, index: number) => {
    const column = columns().find((c) => c.state.id === stateId)
    if (!column) return
    const taken: Array<string> = []
    for (const i of sync.rows("issues").values()) if (i.teamId === issue.teamId && i.id !== issue.id) taken.push(i.sortOrder)
    const patch = movePatch(column, issue, index, taken)
    if (patch) actions.update(issue, patch)
  }
  /** Moves the focused card up or down its column, among the cards of its priority. */
  const reorder = (delta: 1 | -1) => {
    const issue = focused()!
    const index = columns().find((c) => c.state.id === issue.stateId)!.issues.findIndex((i) => i.id === issue.id)
    place(issue, issue.stateId, index + delta)
  }
  /** Moves the focused card to the status before or after its own. */
  const shiftState = (delta: 1 | -1) => {
    const issue = focused()!
    const state = adjacentState(columns(), issue, delta)
    if (state) actions.update(issue, { stateId: state.id })
  }
  const onBoard = () => board() && focused() !== undefined

  const registerApis = (id: string, a: PickerApis) => {
    apis.set(id, a)
    return () => {
      if (apis.get(id) === a) apis.delete(id)
    }
  }

  useScope("issues.list")
  const scope = "issues.list"
  const group = "List"
  useCommands([
    { id: "list.next", title: "Next issue", group, keys: ["j", "arrowdown"], scope, repeat: true, run: () => move(1) },
    { id: "list.previous", title: "Previous issue", group, keys: ["k", "arrowup"], scope, repeat: true, run: () => move(-1) },
    { id: "list.first", title: "First issue", group, keys: ["home"], scope, run: () => setFocusedId(board() ? columnEdge(columns(), focusedId(), "first") : order()[0] ?? null) },
    { id: "list.last", title: "Last issue", group, keys: ["end"], scope, run: () => setFocusedId(board() ? columnEdge(columns(), focusedId(), "last") : order().at(-1) ?? null) },
    {
      id: "list.open",
      title: "Open issue",
      group,
      keys: ["enter", "o"],
      scope,
      when: () => focused() !== undefined,
      run: () => navigate(issueHref(sync.state, focused()!))
    },
    {
      id: "list.toggleGroup",
      title: "Collapse or expand the focused group",
      group,
      keys: ["shift+enter"],
      scope,
      when: () => !board() && focused() !== undefined,
      run: () => {
        const state = sync.state.workflowStates[focused()!.stateId]
        if (state) toggleCollapsed(state)
      }
    },
    { id: "view.toggleBoard", title: "Switch between list and board", group: "View", keys: ["v"], scope, run: () => setLayout(board() ? "list" : "board") },
    { id: "board.left", title: "Previous column", group: "Board", keys: ["arrowleft"], scope, repeat: true, when: board, run: () => setFocusedId(stepColumn(columns(), focusedId(), -1)) },
    { id: "board.right", title: "Next column", group: "Board", keys: ["arrowright"], scope, repeat: true, when: board, run: () => setFocusedId(stepColumn(columns(), focusedId(), 1)) },
    { id: "board.moveLeft", title: "Move issue to the previous status", group: "Board", keys: ["shift+arrowleft"], scope, when: onBoard, run: () => shiftState(-1) },
    { id: "board.moveRight", title: "Move issue to the next status", group: "Board", keys: ["shift+arrowright"], scope, when: onBoard, run: () => shiftState(1) },
    { id: "board.moveUp", title: "Move issue up", group: "Board", keys: ["shift+arrowup"], scope, repeat: true, when: onBoard, run: () => reorder(-1) },
    { id: "board.moveDown", title: "Move issue down", group: "Board", keys: ["shift+arrowdown"], scope, repeat: true, when: onBoard, run: () => reorder(1) },
    { id: "list.clearFocus", title: "Clear focus", group, keys: ["escape"], scope, hidden: true, when: () => focusedId() !== null, run: () => setFocusedId(null) },
    {
      id: "filter.search",
      title: "Search issues",
      group: "Filter",
      keys: ["/"],
      scope,
      run: () => {
        filterApis.search?.focus()
        filterApis.search?.select()
      }
    },
    {
      id: "filter.leaveSearch",
      title: "Clear the search, or leave it",
      group: "Filter",
      keys: ["escape"],
      scope,
      allowInInput: true,
      hidden: true,
      when: () => document.activeElement === filterApis.search,
      run: () => (filter().query !== "" ? setFilter({ ...filter(), query: "" }) : filterApis.search?.blur())
    },
    {
      id: "filter.toResults",
      title: "Go to the first result",
      group: "Filter",
      keys: ["arrowdown", "enter"],
      scope,
      allowInInput: true,
      hidden: true,
      when: () => document.activeElement === filterApis.search,
      run: () => {
        filterApis.search?.blur()
        setFocusedId(order()[0] ?? null)
      }
    },
    {
      id: "filter.mine",
      title: "Show my issues",
      group: "Filter",
      keys: ["f m"],
      scope,
      run: () => {
        const f = filter()
        const mine = f.assignees.length === 1 && f.assignees[0] === "me"
        setFilter({ ...f, assignees: mine ? [] : ["me"] })
      }
    },
    { id: "filter.assignee", title: "Filter by assignee…", group: "Filter", keys: ["f a"], scope, run: () => filterApis.assignee?.open() },
    { id: "filter.label", title: "Filter by label…", group: "Filter", keys: ["f l"], scope, run: () => filterApis.label?.open() },
    { id: "filter.priority", title: "Filter by priority…", group: "Filter", keys: ["f p"], scope, run: () => filterApis.priority?.open() },
    {
      id: "filter.blocked",
      title: "Show only blocked issues",
      group: "Filter",
      keys: ["f b"],
      scope,
      run: () => setFilter({ ...filter(), blocked: !filter().blocked })
    },
    {
      id: "filter.clear",
      title: "Clear search and filters",
      group: "Filter",
      keys: ["f x"],
      scope,
      when: () => filtering(),
      run: () => setFilter(emptyFilter)
    },
    { id: "project.edit", title: "Edit project…", group: "Project", scope, when: () => project() !== undefined, run: () => projectDialogs.edit(project()!.id) },
    {
      id: "project.icon",
      title: "Change project icon…",
      group: "Project",
      scope,
      when: () => project() !== undefined && projectRepo(sync.state, project()!.id) !== undefined,
      run: () => projectDialogs.edit(project()!.id, "icon")
    }
  ])
  useIssueCommands({
    scope,
    issue: focused,
    apis: () => {
      const issue = focused()
      if (!issue) return undefined
      // Scrolled away with the wheel, the focused row is unmounted and its pickers with it:
      // bring it back and render it now, so the picker opens on the row.
      if (!apis.has(issue.id)) {
        shownView?.reveal(issue)
        flush()
      }
      return apis.get(issue.id)
    }
  })

  return (
    <>
      <PageHeader
        title={
          <Show
            when={project()}
            fallback={
              <>
                <TeamBadge team={team()} />
                {team()?.name ?? "Issues"}
                <Badge variant="secondary" xstyle={s.headerCount}>{total()}</Badge>
              </>
            }
          >
            {(p) => (
              <>
                <ProjectGlyph project={p()} size={15} />
                {p().name}
                <Badge variant="secondary" xstyle={s.headerCount}>{total()}</Badge>
              </>
            )}
          </Show>
        }
        actions={
          <>
            <Show when={project()}>
              {(p) => (
                <>
                  <ProjectRepo projectId={p().id} />
                  <ProjectMenu projectId={p().id} />
                </>
              )}
            </Show>
            <Show when={!project() && team()}>
              {(t) => (
                <Button variant="ghost" size="icon-xs" title={`${t().name} settings`} onClick={() => navigate(teamSettingsHref(t()))}>
                  <SettingsIcon size={14} />
                </Button>
              )}
            </Show>
            <Show when={!missing() && team()}>
              <ToggleGroup
                size="sm"
                aria-label="Layout"
                value={[board() ? "board" : "list"]}
                onValueChange={(value: ReadonlyArray<string>) => value[0] && setLayout(value[0] as Layout)}
              >
                <ToggleGroupItem value="list" title="List (v)" aria-label="List" xstyle={s.layout}>
                  <ListIcon size={14} />
                </ToggleGroupItem>
                <ToggleGroupItem value="board" title="Board (v)" aria-label="Board" xstyle={s.layout}>
                  <BoardIcon size={14} />
                </ToggleGroupItem>
              </ToggleGroup>
            </Show>
            <Button variant="outline" size="xs" onClick={() => composer.open()}>
              <PlusIcon size={13} />
              New issue
              <Shortcut binding="c" />
            </Button>
          </>
        }
      />
      <Show when={!missing() && team()}>
        {(t) => (
          <FilterBar
            entries={entries()}
            teamId={t().id}
            filter={filter()}
            onChange={setFilter}
            shown={shown()}
            total={total()}
            apis={filterApis}
          />
        )}
      </Show>
      <Show when={!missing()} fallback={<div {...stylex.attrs(s.blank)}><div {...stylex.attrs(s.empty)}>{missing()}</div></div>}>
        <Show
          when={groups().length > 0}
          fallback={
            <div {...stylex.attrs(s.blank)}>
              <Show
                when={!filtering() || total() === 0}
                fallback={
                  <div {...stylex.attrs(s.empty)}>
                    No issues match.
                    <Button variant="outline" onClick={() => setFilter(emptyFilter)}>Clear search and filters</Button>
                  </div>
                }
              >
                <div {...stylex.attrs(s.empty)}>
                  {project() ? `No issues in ${project()!.name} yet.` : "No issues yet."}
                  <Button onClick={() => composer.open()}>Create an issue</Button>
                </div>
              </Show>
            </div>
          }
        >
          <Show
            when={board()}
            fallback={
              <IssueList
                groups={groups()}
                focusedId={focusedId()}
                showProject={!projectId()}
                onFocus={focusFromPointer}
                apis={registerApis}
                apiRef={viewRef}
              />
            }
          >
            <IssueBoard
              groups={columns()}
              focusedId={focusedId()}
              showProject={!projectId()}
              onFocus={focusFromPointer}
              apis={registerApis}
              apiRef={viewRef}
              onPlace={place}
            />
          </Show>
        </Show>
      </Show>
    </>
  )
}
