import type { Issue, StateType, WorkflowState } from "@gradient/domain"
import * as stylex from "@stylexjs/stylex"
import { useNavigate } from "@solidjs/router"
import { createEffect, createMemo, createSignal, For, Show, untrack, useContext } from "solid-js"
import { ComposerContext, Sync } from "../app/context.ts"
import type { PickerApis } from "../app/issueCommands.ts"
import { ProjectGlyph } from "../app/ProjectGlyph.tsx"
import { AssigneePicker, PriorityPicker, StatePicker, useIssueActions } from "../app/properties.tsx"
import type { IssueGroup } from "../lib/board.ts"
import { formatDate, issueHref, issueKey } from "../lib/select.ts"
import { loadRecord, saveRecord } from "../lib/storage.ts"
import { colors } from "../lib/tokens.stylex.ts"
import { fromControl } from "../lib/utils.ts"
import { createViewport } from "../lib/viewport.ts"
import { assignSlots, rowOffsets, sameRange, scrollToReveal, type Slotted, visibleRows } from "../lib/window.ts"
import { color } from "../theme/tokens.stylex.ts"
import { badgeStyles } from "../ui/badge.tsx"
import { Button } from "../ui/button.tsx"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../ui/collapsible.tsx"
import {
  BlockedIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  GithubIcon,
  PlusIcon,
  PullRequestIcon,
  pullRequestLabel,
  StateIcon
} from "../ui/icons.tsx"

/** What the list and the board both take: the page owns the issues, the focus and the commands. */
export interface IssueViewProps {
  groups: ReadonlyArray<IssueGroup>
  focusedId: string | null
  showProject: boolean
  onFocus: (issueId: string) => void
  /** Registers a row's picker handles for an issue; the returned function drops them. */
  apis: (issueId: string, apis: PickerApis) => () => void
  apiRef: (api: IssueViewApi) => void
}

export interface IssueViewApi {
  /** Scrolls an issue into view by its position, since one off screen is not in the DOM. */
  reveal(issue: Issue): void
}

/**
 * The list is virtualized: groups are a header plus the height of their rows,
 * and only the rows near the viewport are drawn, in one layer over all groups,
 * at their offsets. Row elements are recycled as the list scrolls (see
 * `assignSlots`). That needs fixed heights, so these two are the source of
 * truth for the header and row styles below.
 */
const HEADER_HEIGHT = 36
const ROW_HEIGHT = 40

const s = stylex.create({
  // overflowAnchor: rows come and go as the list scrolls; anchoring to one would make the browser fight the scroll.
  list: { flexGrow: 1, overflowY: "auto", overflowAnchor: "none", paddingBottom: 40, outline: "none" },
  group: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    height: HEADER_HEIGHT,
    paddingLeft: 14,
    paddingRight: 12,
    position: "sticky",
    top: 0,
    zIndex: 1,
    backgroundColor: color.subtle,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.border,
    fontWeight: 500,
    userSelect: "none"
  },
  groupToggle: { display: "flex", alignItems: "center", gap: 8, fontWeight: "inherit", cursor: "pointer" },
  chevron: { color: colors.mutedForeground, display: "inline-flex" },
  count: { color: colors.mutedForeground, fontWeight: 400 },
  spacer: { flexGrow: 1 },
  // Rows are laid over the groups at their offsets (see IssueList). `contain: strict` keeps a
  // row's layout and paint to itself, which made scrolling markedly cheaper to render.
  rowLayer: { position: "absolute", top: 0, left: 0, right: 0, zIndex: 0 },
  rowsArea: { position: "relative" },
  row: {
    position: "absolute",
    left: 0,
    right: 0,
    contain: "strict",
    display: "flex",
    alignItems: "center",
    gap: 10,
    height: ROW_HEIGHT,
    paddingLeft: 12,
    paddingRight: 16,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.border,
    backgroundColor: "transparent",
    cursor: "pointer",
    outline: "none"
  },
  rowFocused: {
    backgroundColor: color.hover,
    boxShadow: `inset 2px 0 0 ${color.accent}`
  },
  key: {
    width: 58,
    flexShrink: 0,
    color: colors.mutedForeground,
    fontSize: "0.75rem",
    fontVariantNumeric: "tabular-nums"
  },
  title: {
    flexGrow: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontWeight: 500
  },
  labels: { display: "flex", gap: 4, flexShrink: 0 },
  label: { color: colors.mutedForeground },
  dot: { width: 7, height: 7, borderRadius: "50%" },
  meta: { color: colors.mutedForeground, fontSize: "0.75rem", width: 48, textAlign: "right", flexShrink: 0 },
  gh: { color: colors.mutedForeground, display: "inline-flex", flexShrink: 0 },
  blocked: { color: colors.destructive, display: "inline-flex", flexShrink: 0 },
  projectChip: {
    display: "inline-flex",
    alignItems: "center",
    gap: 5,
    flexShrink: 0,
    maxWidth: 140,
    color: colors.mutedForeground,
    fontSize: "0.75rem",
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis"
  }
})

/**
 * Which status groups are collapsed, remembered per state across reloads. Only
 * explicit choices are stored; a state without one falls back to its type, so
 * Backlog, Done and Canceled start collapsed.
 */
const COLLAPSED_KEY = "gradient.collapsedGroups"
const collapsedByDefault: ReadonlySet<StateType> = new Set(["backlog", "completed", "canceled"])

const [collapsedGroups, setCollapsedGroups] = createSignal(loadRecord<boolean>(COLLAPSED_KEY))

export const isCollapsed = (state: WorkflowState) => collapsedGroups()[state.id] ?? collapsedByDefault.has(state.type)

export const toggleCollapsed = (state: WorkflowState) => {
  const next = { ...collapsedGroups(), [state.id]: !isCollapsed(state) }
  setCollapsedGroups(next)
  saveRecord(COLLAPSED_KEY, next)
}

const IssueRow = (props: {
  issue: Issue
  /** Where the row sits in the list, in pixels. */
  top: number
  showProject: boolean
  focused: boolean
  onFocus: () => void
  /** Registers the row's picker handles for an issue; the returned function drops them. */
  apis: (issueId: string, apis: PickerApis) => () => void
}) => {
  const sync = useContext(Sync)
  const actions = useIssueActions()
  const navigate = useNavigate()
  const apis: PickerApis = {}
  // Rows are recycled while scrolling (see `assignSlots`), so the issue can change under a row: its
  // picker handles follow the issue, and a picker left open closes rather than edit the next one.
  createEffect(
    () => props.issue.id,
    (id, previous) => {
      if (previous !== undefined) for (const api of Object.values(apis)) api?.close()
      return props.apis(id, apis)
    }
  )
  const labels = () => props.issue.labelIds.map((id) => sync.state.labels[id]).filter((l) => l !== undefined)
  const blockers = () => sync.index.blockers().get(props.issue.id) ?? []
  /** The most relevant pull request that refers to the issue: an open one before a merged or closed one. */
  const pullRequest = () => sync.index.pullRequests().get(props.issue.id)?.[0]
  return (
    <div
      role="link"
      aria-current={props.focused ? "true" : undefined}
      data-issue={props.issue.id}
      onClick={(e) => !fromControl(e) && navigate(issueHref(sync.state, props.issue))}
      onMouseMove={() => !props.focused && props.onFocus()}
      {...stylex.attrs(s.row, props.focused && s.rowFocused)}
      style={{ top: `${props.top}px` }}
    >
      <PriorityPicker
        variant="icon"
        value={props.issue.priority}
        onChange={(priority) => actions.update(props.issue, { priority })}
        apiRef={(a) => (apis.priority = a)}
      />
      <span {...stylex.attrs(s.key)}>{issueKey(sync.state, props.issue)}</span>
      <StatePicker
        variant="icon"
        teamId={props.issue.teamId}
        value={props.issue.stateId}
        onChange={(stateId) => actions.update(props.issue, { stateId })}
        apiRef={(a) => (apis.status = a)}
      />
      <Show when={blockers().length > 0}>
        <span
          {...stylex.attrs(s.blocked)}
          title={`Blocked by ${blockers().map((b) => issueKey(sync.state, b)).join(", ")}`}
          aria-label="Blocked"
        >
          <BlockedIcon size={13} />
        </span>
      </Show>
      <span {...stylex.attrs(s.title)}>{props.issue.title}</span>
      <div {...stylex.attrs(s.labels)}>
        <For each={labels()}>
          {(label) => (
            // The Badge's look on a plain span: base-ui's render machinery costs more than the rest of a label.
            <span data-slot="badge" {...stylex.attrs(...badgeStyles({ variant: "outline" }), s.label)}>
              <span {...stylex.attrs(s.dot)} style={{ "background-color": label.color }} />
              {label.name}
            </span>
          )}
        </For>
      </div>
      <Show when={props.showProject && props.issue.projectId ? sync.state.projects[props.issue.projectId] : undefined}>
        {(p) => (
          <span {...stylex.attrs(s.projectChip)} title={`Project: ${p().name}`}>
            <ProjectGlyph project={p()} size={12} />
            {p().name}
          </span>
        )}
      </Show>
      <Show when={pullRequest()}>
        {(pr) => (
          <span {...stylex.attrs(s.gh)} title={`${pullRequestLabel[pr().state]} pull request #${pr().number}: ${pr().title}`}>
            <PullRequestIcon state={pr().state} size={13} />
          </span>
        )}
      </Show>
      <Show when={props.issue.github}>
        {(gh) => (
          <span {...stylex.attrs(s.gh)} title={`${gh().owner}/${gh().repo}#${gh().number}`}>
            <GithubIcon size={13} />
          </span>
        )}
      </Show>
      <span {...stylex.attrs(s.meta)}>{formatDate(props.issue.createdAt)}</span>
      <AssigneePicker
        variant="icon"
        value={props.issue.assigneeId}
        onChange={(assigneeId) => actions.update(props.issue, { assigneeId })}
        apiRef={(a) => (apis.assignee = a)}
      />
    </div>
  )
}

/**
 * A status group's header and the space its rows take. The rows themselves are
 * drawn in one layer over all the groups (see IssueList), so they can be
 * recycled across groups; the header sticks while its section is in view.
 */
const GroupHeader = (props: {
  state: WorkflowState
  count: number
  collapsed: boolean
  onToggle: () => void
}) => {
  const composer = useContext(ComposerContext)
  return (
    <Collapsible render={<section />} open={!props.collapsed} onOpenChange={() => props.onToggle()}>
      <div {...stylex.attrs(s.group)}>
        <CollapsibleTrigger xstyle={s.groupToggle}>
          <span {...stylex.attrs(s.chevron)}>
            <Show when={props.collapsed} fallback={<ChevronDownIcon size={13} />}>
              <ChevronRightIcon size={13} />
            </Show>
          </span>
          <StateIcon type={props.state.type} color={props.state.color} />
          {props.state.name}
          <span {...stylex.attrs(s.count)}>{props.count}</span>
        </CollapsibleTrigger>
        <span {...stylex.attrs(s.spacer)} />
        <Button variant="ghost" size="icon-xs" title={`New issue in ${props.state.name}`} onClick={() => composer.open({ stateId: props.state.id })}>
          <PlusIcon size={14} />
        </Button>
      </div>
      <CollapsibleContent>
        <div aria-hidden="true" style={{ height: `${props.count * ROW_HEIGHT}px` }} />
      </CollapsibleContent>
    </Collapsible>
  )
}

/** What a recycled row element shows: an issue, at a position in the list. */
interface PlacedRow {
  readonly issue: Issue
  readonly top: number
}
const samePlace = (a: PlacedRow, b: PlacedRow) => a.issue === b.issue && a.top === b.top

export const IssueList = (props: IssueViewProps) => {
  const viewport = createViewport()
  /** Where each group's rows start in the list, by state id. Collapsed groups are just a header. */
  const rowsTop = createMemo(() => {
    const offsets = rowOffsets(
      props.groups.map((g) => ({ rows: isCollapsed(g.state) ? 0 : g.issues.length })),
      { headerHeight: HEADER_HEIGHT, rowHeight: ROW_HEIGHT }
    )
    return new Map(props.groups.map((g, i) => [g.state.id, offsets[i]!]))
  })

  /**
   * The rows near the viewport, across all groups, each in a recycled element
   * slot (see `assignSlots`): scrolling hands the elements of rows that leave
   * to rows that come into view, also from one group to the next.
   */
  const visible = createMemo(
    () => {
      const offsets = rowsTop()
      return props.groups.map((g) =>
        isCollapsed(g.state)
          ? { start: 0, end: 0 }
          : visibleRows(offsets.get(g.state.id) ?? 0, g.issues.length, ROW_HEIGHT, viewport.top(), viewport.bottom())
      )
    },
    { equals: (a, b) => a.length === b.length && a.every((r, i) => sameRange(r, b[i]!)) }
  )
  let slots = new Map<string, Slotted<PlacedRow>>()
  const rows = createMemo(() => {
    const offsets = rowsTop()
    const ranges = visible()
    const placed: Array<{ key: string; value: PlacedRow }> = []
    props.groups.forEach((g, i) => {
      const range = ranges[i]
      const top = offsets.get(g.state.id) ?? 0
      if (!range) return
      for (let n = range.start; n < range.end; n++) {
        const issue = g.issues[n]!
        placed.push({ key: issue.id, value: { issue, top: top + n * ROW_HEIGHT } })
      }
    })
    slots = assignSlots(slots, placed, samePlace)
    return [...slots.values()]
  })

  untrack(() => props.apiRef)({
    reveal: (issue) => {
      const el = viewport.element()
      const group = props.groups.find((g) => g.state.id === issue.stateId)
      if (!el || !group || isCollapsed(group.state)) return
      const index = group.issues.findIndex((i) => i.id === issue.id)
      const top = rowsTop().get(group.state.id)
      if (index === -1 || top === undefined) return
      // The sticky header must not cover the row.
      const next = scrollToReveal(el.scrollTop, el.clientHeight, top + index * ROW_HEIGHT, ROW_HEIGHT, HEADER_HEIGHT)
      if (next !== null) viewport.scrollTo(next)
    }
  })

  return (
    <div ref={viewport.ref} onScroll={viewport.onScroll} {...stylex.attrs(s.list)}>
      <div {...stylex.attrs(s.rowsArea)}>
        <For each={props.groups} keyed={(g) => g.state.id}>
          {(g) => (
            <GroupHeader
              state={g().state}
              count={g().issues.length}
              collapsed={isCollapsed(g().state)}
              onToggle={() => toggleCollapsed(g().state)}
            />
          )}
        </For>
        <div {...stylex.attrs(s.rowLayer)}>
          <For each={rows()} keyed={(row) => row.slot}>
            {(row) => {
              // Memos, so a recycled row only updates what changed: its issue, or its position.
              const issue = createMemo(() => row().value.issue)
              const top = createMemo(() => row().value.top)
              return (
                <IssueRow
                  issue={issue()}
                  top={top()}
                  showProject={props.showProject}
                  focused={props.focusedId === issue().id}
                  onFocus={() => props.onFocus(issue().id)}
                  apis={props.apis}
                />
              )
            }}
          </For>
        </div>
      </div>
    </div>
  )
}
