import { keyBetween } from "./fractional-index.ts"
import type { Issue } from "./models.ts"

/*
 * The order of issues within a status, the same in the list, on the board and
 * for agents: most urgent first, then by `sortOrder`, highest first. Moving an
 * issue by hand changes its `sortOrder`, never its priority, so it can only
 * move among the issues that share its priority.
 */

export type Ordered = Pick<Issue, "priority" | "sortOrder">

const priorityRank = (p: number) => (p === 0 ? 5 : p)

export const compareIssues = (a: Ordered, b: Ordered) =>
  priorityRank(a.priority) - priorityRank(b.priority) || (a.sortOrder < b.sortOrder ? 1 : a.sortOrder > b.sortOrder ? -1 : 0)

/** The stretch of `others` (in order, without the issue) that shares the issue's priority. */
const band = (others: ReadonlyArray<Ordered>, issue: Ordered) => {
  const rank = priorityRank(issue.priority)
  const start = others.filter((o) => priorityRank(o.priority) < rank).length
  return { start, end: start + others.filter((o) => priorityRank(o.priority) === rank).length }
}

/** Where the issue really lands when it is put at `index` among `others`: the nearest place its priority allows. */
export const landingIndex = (others: ReadonlyArray<Ordered>, issue: Ordered, index: number) => {
  const { start, end } = band(others, issue)
  return Math.min(Math.max(index, start), end)
}

/**
 * The `sortOrder` that puts an issue at `index` among `others` (in order,
 * without the issue). `taken` is every key of the team: the new one falls
 * between two neighbors in it, so it never equals the key of an issue that is
 * filtered out or in another status. Keeps the issue's own key when it fits.
 */
export const orderAt = (others: ReadonlyArray<Ordered>, issue: Ordered, index: number, taken: Iterable<string>): string => {
  const { start, end } = band(others, issue)
  const at = landingIndex(others, issue, index)
  const above = at > start ? others[at - 1]!.sortOrder : null
  const below = at < end ? others[at]!.sortOrder : null
  if ((above === null || above > issue.sortOrder) && (below === null || issue.sortOrder > below)) return issue.sortOrder
  let neighbor: string | null = null
  if (below !== null) {
    for (const key of taken) if (key > below && (neighbor === null || key < neighbor)) neighbor = key
    return keyBetween(below, neighbor)
  }
  for (const key of taken) if (key < above! && (neighbor === null || key > neighbor)) neighbor = key
  return keyBetween(neighbor, above)
}
