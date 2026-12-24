import { describe, expect, test } from "bun:test"
import { compareIssues, landingIndex, type Ordered, orderAt } from "../src/order.ts"

const at = (priority: Ordered["priority"], sortOrder: string): Ordered => ({ priority, sortOrder })
const keys = (list: ReadonlyArray<Ordered>) => list.map((i) => i.sortOrder)

// Urgent, then high, then none: within each, the highest key first.
const column = [at(1, "a5"), at(2, "a9"), at(2, "a4"), at(2, "a2"), at(0, "a7")]

/** The column after an issue is put at `index`, sorted the way every view sorts it. */
const put = (others: ReadonlyArray<Ordered>, issue: Ordered, index: number, taken = keys(others)) => {
  const moved = { ...issue, sortOrder: orderAt(others, issue, index, taken) }
  return [...others, moved].sort(compareIssues).indexOf(moved)
}

describe("landingIndex", () => {
  test("keeps an issue among the ones that share its priority", () => {
    expect([0, 1, 2, 3, 4, 5].map((i) => landingIndex(column, at(2, "a0"), i))).toEqual([1, 1, 2, 3, 4, 4])
    // No priority sorts last, and a priority nobody has still has its place.
    expect(landingIndex(column, at(0, "a0"), 0)).toBe(4)
    expect(landingIndex(column, at(3, "a0"), 0)).toBe(4)
  })
})

describe("orderAt", () => {
  test("puts the issue where landingIndex says, at every index", () => {
    for (const issue of [at(1, "a1"), at(2, "aZ"), at(2, "a3"), at(4, "a1"), at(0, "a1")]) {
      for (let i = 0; i <= column.length; i++) expect(put(column, issue, i)).toBe(landingIndex(column, issue, i))
    }
  })
  test("keeps the key when the issue already fits there", () => {
    expect(orderAt(column, at(2, "a3"), 3, [])).toBe("a3")
    expect(orderAt([], at(2, "a3"), 0, ["a3V"])).toBe("a3")
  })
  test("never reuses a key of the team, such as one of another status", () => {
    const top = orderAt([at(2, "a4")], at(2, "a1"), 0, ["a4", "a5", "a6"])
    expect(top > "a4" && top < "a5").toBe(true)
    const bottom = orderAt([at(2, "a4")], at(2, "a8"), 1, ["a4", "a3", "a2"])
    expect(bottom > "a3" && bottom < "a4").toBe(true)
  })
  test("two issues with the same key do not break it", () => {
    const tied = [at(2, "a4"), at(2, "a4")]
    expect(orderAt(tied, at(2, "a1"), 1, keys(tied)) > "a4").toBe(true)
  })
})
