import { type Issue, landingIndex, orderAt, type WorkflowState } from "@gradient/domain"

/*
 * What the board needs to know about its columns: where the keyboard goes
 * next, and where a dragged card lands. Framework free, so it is unit tested
 * on its own (`test/board.test.ts`).
 */

export interface IssueGroup {
  readonly state: WorkflowState
  /** In order (`compareIssues`). */
  readonly issues: ReadonlyArray<Issue>
}

/** The column and row of a card, or null when it is not on the board. */
const locate = (columns: ReadonlyArray<IssueGroup>, id: string | null) => {
  if (id === null) return null
  for (const [column, c] of columns.entries()) {
    const row = c.issues.findIndex((i) => i.id === id)
    if (row !== -1) return { column, row }
  }
  return null
}

/** The card `delta` rows away in the same column, stopping at its ends. Without a card, the board's first one. */
export const stepRow = (columns: ReadonlyArray<IssueGroup>, id: string | null, delta: number): string | null => {
  const at = locate(columns, id)
  if (!at) return columns.find((c) => c.issues.length > 0)?.issues[0]?.id ?? null
  const issues = columns[at.column]!.issues
  return issues[Math.min(Math.max(at.row + delta, 0), issues.length - 1)]!.id
}

/** The card beside this one: the same row, or the last one, of the next column that has cards. */
export const stepColumn = (columns: ReadonlyArray<IssueGroup>, id: string | null, delta: 1 | -1): string | null => {
  const at = locate(columns, id)
  if (!at) return stepRow(columns, null, 0)
  for (let n = at.column + delta; n >= 0 && n < columns.length; n += delta) {
    const issues = columns[n]!.issues
    if (issues.length > 0) return issues[Math.min(at.row, issues.length - 1)]!.id
  }
  return id
}

/** The status before or after an issue's own, in workflow order. */
export const adjacentState = (columns: ReadonlyArray<IssueGroup>, issue: Issue, delta: 1 | -1): WorkflowState | undefined =>
  columns[columns.findIndex((c) => c.state.id === issue.stateId) + delta]?.state

/** The first card or the last of the column a card is in. */
export const columnEdge = (columns: ReadonlyArray<IssueGroup>, id: string | null, edge: "first" | "last"): string | null => {
  const at = locate(columns, id)
  return at ? columns[at.column]!.issues.at(edge === "first" ? 0 : -1)!.id : stepRow(columns, null, 0)
}

export interface Drop {
  readonly stateId: string
  /** Where the card goes among the column's other cards. */
  readonly index: number
  /** The gap that shows it: the number of cards drawn above, the dragged one included. */
  readonly gap: number
}
export const sameDrop = (a: Drop | null, b: Drop | null) =>
  a === b || (a !== null && b !== null && a.stateId === b.stateId && a.index === b.index && a.gap === b.gap)

/**
 * Where a card held over a column's gap (0 above its first card) would land:
 * the nearest place its priority allows, since columns sort by priority first.
 */
export const dropAt = (column: IssueGroup, issue: Issue, gap: number): Drop => {
  const from = column.issues.findIndex((i) => i.id === issue.id)
  const others = column.issues.filter((i) => i.id !== issue.id)
  const index = landingIndex(others, issue, from !== -1 && gap > from ? gap - 1 : gap)
  return { stateId: column.state.id, index, gap: from !== -1 && index > from ? index + 1 : index }
}

/** What to change so an issue sits at `index` among the column's other cards, or null when it is there already. */
export const movePatch = (
  column: IssueGroup,
  issue: Issue,
  index: number,
  taken: Iterable<string>
): { stateId?: string; sortOrder?: string } | null => {
  const others = column.issues.filter((i) => i.id !== issue.id)
  const sortOrder = orderAt(others, issue, index, taken)
  const patch = {
    ...(issue.stateId !== column.state.id ? { stateId: column.state.id } : {}),
    ...(sortOrder !== issue.sortOrder ? { sortOrder } : {})
  }
  return Object.keys(patch).length > 0 ? patch : null
}

