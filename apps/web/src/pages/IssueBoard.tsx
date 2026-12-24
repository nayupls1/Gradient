import type { Issue } from "@gradient/domain"
import * as stylex from "@stylexjs/stylex"
import { useNavigate } from "@solidjs/router"
import { createEffect, createMemo, createSignal, For, onSettled, Show, untrack, useContext } from "solid-js"
import { ComposerContext, Sync } from "../app/context.ts"
import type { PickerApis } from "../app/issueCommands.ts"
import { ProjectGlyph } from "../app/ProjectGlyph.tsx"
import { AssigneePicker, PriorityPicker, StatePicker, useIssueActions } from "../app/properties.tsx"
import { type Drop, dropAt, type IssueGroup, sameDrop } from "../lib/board.ts"
import { issueHref, issueKey } from "../lib/select.ts"
import { colors } from "../lib/tokens.stylex.ts"
import { fromControl } from "../lib/utils.ts"
import { createViewport } from "../lib/viewport.ts"
import { assignSlots, sameRange, scrollToReveal, type Slotted, visibleRows } from "../lib/window.ts"
import { color } from "../theme/tokens.stylex.ts"
import { badgeStyles } from "../ui/badge.tsx"
import { Button } from "../ui/button.tsx"
import { BlockedIcon, GithubIcon, PlusIcon, PullRequestIcon, pullRequestLabel, StateIcon } from "../ui/icons.tsx"
import type { IssueViewProps } from "./IssueList.tsx"

/**
 * The board: a column per status, each scrolling and virtualized on its own
 * with recycled cards, like the list's rows. Fixed sizes make that possible;
 * these are the source of truth for the styles below.
 */
const COLUMN_WIDTH = 288
const COLUMN_GAP = 12
const BOARD_PADDING = 12
const CARD_HEIGHT = 112
const CARD_GAP = 8
/** From the top of one card to the next. */
const CARD_STEP = CARD_HEIGHT + CARD_GAP

const s = stylex.create({
  board: {
    display: "flex",
    gap: COLUMN_GAP,
    flexGrow: 1,
    minHeight: 0,
    padding: BOARD_PADDING,
    overflowX: "auto",
    overflowY: "hidden"
  },
  column: {
    display: "flex",
    flexDirection: "column",
    width: COLUMN_WIDTH,
    flexShrink: 0,
    minHeight: 0,
    borderRadius: 8,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: "transparent",
    backgroundColor: color.subtle
  },
  columnTarget: { borderColor: color.borderStrong },
  header: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    height: 40,
    flexShrink: 0,
    paddingLeft: 12,
    paddingRight: 8,
    fontWeight: 500,
    userSelect: "none"
  },
  count: { color: colors.mutedForeground, fontWeight: 400 },
  spacer: { flexGrow: 1 },
  cards: { flexGrow: 1, minHeight: 0, overflowY: "auto", overflowAnchor: "none", paddingInline: 8 },
  cardLayer: { position: "relative" },
  card: {
    position: "absolute",
    left: 0,
    right: 0,
    // Keeps a card's layout and paint to itself, like the list's rows.
    contain: "strict",
    display: "flex",
    flexDirection: "column",
    gap: 4,
    height: CARD_HEIGHT,
    paddingBlock: 8,
    paddingInline: 10,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: 8,
    backgroundColor: color.panel,
    cursor: "pointer",
    outline: "none"
  },
  cardFocused: { borderColor: color.accent, backgroundColor: color.hover },
  cardDragged: { opacity: 0.4 },
  line: { display: "flex", alignItems: "center", gap: 6, height: 24, flexShrink: 0, minWidth: 0 },
  key: { color: colors.mutedForeground, fontSize: "0.75rem", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" },
  title: {
    flexGrow: 1,
    margin: 0,
    fontWeight: 500,
    lineHeight: "18px",
    maxHeight: 36,
    overflow: "hidden",
    overflowWrap: "anywhere",
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2
  },
  labels: { display: "flex", gap: 4, flexGrow: 1, minWidth: 0, overflow: "hidden" },
  label: { color: colors.mutedForeground, flexShrink: 0 },
  dot: { width: 7, height: 7, borderRadius: "50%" },
  mark: { color: colors.mutedForeground, display: "inline-flex", flexShrink: 0 },
  blocked: { color: colors.destructive },
  project: {
    display: "inline-flex",
    alignItems: "center",
    gap: 5,
    flexShrink: 0,
    maxWidth: 110,
    color: colors.mutedForeground,
    fontSize: "0.75rem"
  },
  projectName: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  /** Where a dragged card will land. */
  dropLine: {
    position: "absolute",
    left: 0,
    right: 0,
    height: 2,
    borderRadius: 1,
    backgroundColor: color.accent,
    pointerEvents: "none"
  }
})

const IssueCard = (props: {
  issue: Issue
  /** Where the card sits in its column, in pixels. */
  top: number
  showProject: boolean
  focused: boolean
  dragged: boolean
  onFocus: () => void
  onDragStart: () => void
  onDragEnd: () => void
  apis: (issueId: string, apis: PickerApis) => () => void
}) => {
  const sync = useContext(Sync)
  const actions = useIssueActions()
  const navigate = useNavigate()
  const apis: PickerApis = {}
  // Cards are recycled while scrolling, so the picker handles follow the issue (see IssueRow).
  createEffect(
    () => props.issue.id,
    (id, previous) => {
      if (previous !== undefined) for (const api of Object.values(apis)) api?.close()
      return props.apis(id, apis)
    }
  )
  const labels = () => props.issue.labelIds.map((id) => sync.state.labels[id]).filter((l) => l !== undefined)
  const blockers = () => sync.index.blockers().get(props.issue.id) ?? []
  const pullRequest = () => sync.index.pullRequests().get(props.issue.id)?.[0]
  return (
    <div
      role="link"
      aria-current={props.focused ? "true" : undefined}
      data-issue={props.issue.id}
      draggable="true"
      onDragStart={(e) => {
        // Firefox only starts a drag that carries data.
        e.dataTransfer?.setData("text/plain", issueKey(sync.state, props.issue))
        if (e.dataTransfer) e.dataTransfer.effectAllowed = "move"
        props.onDragStart()
      }}
      onDragEnd={() => props.onDragEnd()}
      onClick={(e) => !fromControl(e) && navigate(issueHref(sync.state, props.issue))}
      onMouseMove={() => !props.focused && props.onFocus()}
      {...stylex.attrs(s.card, props.focused && s.cardFocused, props.dragged && s.cardDragged)}
      style={{ top: `${props.top}px` }}
    >
      <div {...stylex.attrs(s.line)}>
        <StatePicker
          variant="icon"
          teamId={props.issue.teamId}
          value={props.issue.stateId}
          onChange={(stateId) => actions.update(props.issue, { stateId })}
          apiRef={(a) => (apis.status = a)}
        />
        <span {...stylex.attrs(s.key)}>{issueKey(sync.state, props.issue)}</span>
        <Show when={blockers().length > 0}>
          <span
            {...stylex.attrs(s.mark, s.blocked)}
            title={`Blocked by ${blockers().map((b) => issueKey(sync.state, b)).join(", ")}`}
            aria-label="Blocked"
          >
            <BlockedIcon size={13} />
          </span>
        </Show>
        <span {...stylex.attrs(s.spacer)} />
        <Show when={pullRequest()}>
          {(pr) => (
            <span {...stylex.attrs(s.mark)} title={`${pullRequestLabel[pr().state]} pull request #${pr().number}: ${pr().title}`}>
              <PullRequestIcon state={pr().state} size={13} />
            </span>
          )}
        </Show>
        <Show when={props.issue.github}>
          {(gh) => (
            <span {...stylex.attrs(s.mark)} title={`${gh().owner}/${gh().repo}#${gh().number}`}>
              <GithubIcon size={13} />
            </span>
          )}
        </Show>
        <AssigneePicker
          variant="icon"
          value={props.issue.assigneeId}
          onChange={(assigneeId) => actions.update(props.issue, { assigneeId })}
          apiRef={(a) => (apis.assignee = a)}
        />
      </div>
      <p {...stylex.attrs(s.title)} title={props.issue.title}>{props.issue.title}</p>
      <div {...stylex.attrs(s.line)}>
        <PriorityPicker
          variant="icon"
          value={props.issue.priority}
          onChange={(priority) => actions.update(props.issue, { priority })}
          apiRef={(a) => (apis.priority = a)}
        />
        <div {...stylex.attrs(s.labels)}>
          <For each={labels()}>
            {(label) => (
              <span data-slot="badge" {...stylex.attrs(...badgeStyles({ variant: "outline" }), s.label)}>
                <span {...stylex.attrs(s.dot)} style={{ "background-color": label.color }} />
                {label.name}
              </span>
            )}
          </For>
        </div>
        <Show when={props.showProject && props.issue.projectId ? sync.state.projects[props.issue.projectId] : undefined}>
          {(p) => (
            <span {...stylex.attrs(s.project)} title={`Project: ${p().name}`}>
              <ProjectGlyph project={p()} size={12} />
              <span {...stylex.attrs(s.projectName)}>{p().name}</span>
            </span>
          )}
        </Show>
      </div>
    </div>
  )
}

interface PlacedCard {
  readonly issue: Issue
  readonly row: number
}
const samePlace = (a: PlacedCard, b: PlacedCard) => a.issue === b.issue && a.row === b.row

/** Scrolls a column to one of its cards. */
type RevealRow = (row: number) => void

const Column = (props: {
  group: IssueGroup
  focusedId: string | null
  showProject: boolean
  /** The card being dragged, from any column. */
  dragged: Issue | undefined
  /** Where it would land, when that is in this column. */
  drop: Drop | null
  onFocus: (issueId: string) => void
  onDragStart: (issueId: string) => void
  onDragEnd: () => void
  onDragOver: (drop: Drop) => void
  onDrop: () => void
  apis: IssueViewProps["apis"]
  revealRef: (stateId: string, reveal: RevealRow) => () => void
}) => {
  const composer = useContext(ComposerContext)
  const viewport = createViewport()
  /** The row of the dragged card, or -1 when it comes from another column. */
  const draggedRow = createMemo(() => {
    const id = props.dragged?.id
    return id === undefined ? -1 : props.group.issues.findIndex((i) => i.id === id)
  })
  const visible = createMemo(
    () => visibleRows(0, props.group.issues.length, CARD_STEP, viewport.top(), viewport.bottom()),
    { equals: sameRange }
  )
  let slots = new Map<string, Slotted<PlacedCard>>()
  const cards = createMemo(() => {
    const { start, end } = visible()
    const { issues } = props.group
    const rows: Array<number> = []
    for (let row = start; row < end; row++) rows.push(row)
    // The browser ends a drag silently when its card leaves the DOM: keep it while its column scrolls.
    const kept = draggedRow()
    if (kept !== -1 && (kept < start || kept >= end)) rows.push(kept)
    slots = assignSlots(slots, rows.map((row) => ({ key: issues[row]!.id, value: { issue: issues[row]!, row } })), samePlace)
    return [...slots.values()]
  })
  onSettled(() =>
    props.revealRef(props.group.state.id, (row) => {
      const el = viewport.element()
      const next = el ? scrollToReveal(el.scrollTop, el.clientHeight, row * CARD_STEP, CARD_STEP) : null
      if (next !== null) viewport.scrollTo(next)
    })
  )
  /** The gap line, hidden where dropping would leave the card in place. */
  const line = () => (props.drop && props.drop.gap !== draggedRow() ? props.drop : null)

  return (
    <section
      aria-label={props.group.state.name}
      data-state={props.group.state.id}
      onDragOver={(e) => {
        const el = viewport.element()
        if (!props.dragged || !el) return
        e.preventDefault()
        const y = e.clientY - el.getBoundingClientRect().top + el.scrollTop
        const gap = Math.min(Math.max(Math.round(y / CARD_STEP), 0), props.group.issues.length)
        props.onDragOver(dropAt(props.group, props.dragged, gap))
      }}
      onDrop={(e) => {
        if (!props.dragged) return
        e.preventDefault()
        props.onDrop()
      }}
      {...stylex.attrs(s.column, props.drop !== null && s.columnTarget)}
    >
      <header {...stylex.attrs(s.header)}>
        <StateIcon type={props.group.state.type} color={props.group.state.color} />
        {props.group.state.name}
        <span {...stylex.attrs(s.count)}>{props.group.issues.length}</span>
        <span {...stylex.attrs(s.spacer)} />
        <Button
          variant="ghost"
          size="icon-xs"
          title={`New issue in ${props.group.state.name}`}
          onClick={() => composer.open({ stateId: props.group.state.id })}
        >
          <PlusIcon size={14} />
        </Button>
      </header>
      <div ref={viewport.ref} onScroll={viewport.onScroll} {...stylex.attrs(s.cards)}>
        <div {...stylex.attrs(s.cardLayer)} style={{ height: `${props.group.issues.length * CARD_STEP}px` }}>
          <For each={cards()} keyed={(card) => card.slot}>
            {(card) => {
              // Memos, so a recycled card only updates what changed: its issue, or its place.
              const issue = createMemo(() => card().value.issue)
              const row = createMemo(() => card().value.row)
              return (
                <IssueCard
                  issue={issue()}
                  top={row() * CARD_STEP}
                  showProject={props.showProject}
                  focused={props.focusedId === issue().id}
                  dragged={draggedRow() === row()}
                  onFocus={() => props.onFocus(issue().id)}
                  onDragStart={() => props.onDragStart(issue().id)}
                  onDragEnd={() => props.onDragEnd()}
                  apis={props.apis}
                />
              )
            }}
          </For>
          <Show when={line()}>
            {(drop) => (
              <div {...stylex.attrs(s.dropLine)} style={{ top: `${Math.max(drop().gap * CARD_STEP - CARD_GAP / 2 - 1, 0)}px` }} />
            )}
          </Show>
        </div>
      </div>
    </section>
  )
}

/** The issues as a kanban board. Drag a card to change its status or its place among the cards of its priority. */
export const IssueBoard = (props: IssueViewProps & {
  /** Puts an issue at `index` among the other cards of a status. */
  onPlace: (issue: Issue, stateId: string, index: number) => void
}) => {
  let boardEl: HTMLDivElement | undefined
  const [draggedId, setDraggedId] = createSignal<string | null>(null)
  const [drop, setDrop] = createSignal<Drop | null>(null, { equals: sameDrop })
  /** Undefined too when the issue left the board mid-drag (archived or filtered out by someone's change). */
  const dragged = createMemo(() => {
    const id = draggedId()
    if (id === null) return undefined
    for (const g of props.groups) {
      const issue = g.issues.find((i) => i.id === id)
      if (issue) return issue
    }
    return undefined
  })
  const endDrag = () => {
    setDraggedId(null)
    setDrop(null)
  }

  const revealRow = new Map<string, RevealRow>()
  const revealRef = (stateId: string, reveal: RevealRow) => {
    revealRow.set(stateId, reveal)
    return () => {
      if (revealRow.get(stateId) === reveal) revealRow.delete(stateId)
    }
  }
  untrack(() => props.apiRef)({
    reveal: (issue) => {
      const column = props.groups.findIndex((g) => g.state.id === issue.stateId)
      const row = props.groups[column]?.issues.findIndex((i) => i.id === issue.id) ?? -1
      if (!boardEl || row === -1) return
      const left = BOARD_PADDING + column * (COLUMN_WIDTH + COLUMN_GAP)
      const next = scrollToReveal(boardEl.scrollLeft, boardEl.clientWidth, left, COLUMN_WIDTH + BOARD_PADDING, BOARD_PADDING)
      if (next !== null) boardEl.scrollLeft = next
      revealRow.get(issue.stateId)?.(row)
    }
  })

  return (
    <div
      ref={boardEl}
      // The mouse does not move during a drag, so one that did not end properly (its card was removed) ends here.
      onMouseMove={() => draggedId() !== null && endDrag()}
      onDragLeave={(e) => {
        if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setDrop(null)
      }}
      {...stylex.attrs(s.board)}
    >
      <For each={props.groups} keyed={(g) => g.state.id}>
        {(g) => (
          <Column
            group={g()}
            focusedId={props.focusedId}
            showProject={props.showProject}
            dragged={dragged()}
            drop={drop()?.stateId === g().state.id ? drop() : null}
            onFocus={props.onFocus}
            onDragStart={setDraggedId}
            onDragEnd={endDrag}
            onDragOver={setDrop}
            onDrop={() => {
              const issue = dragged()
              const at = drop()
              endDrag()
              if (issue && at) props.onPlace(issue, at.stateId, at.index)
            }}
            apis={props.apis}
            revealRef={revealRef}
          />
        )}
      </For>
    </div>
  )
}
