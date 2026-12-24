import { compareIssues, type Issue, type Priority, type WorkflowState } from "@gradient/domain"
import { describe, expect, test } from "bun:test"
import { adjacentState, columnEdge, dropAt, type IssueGroup, movePatch, stepColumn, stepRow } from "../src/lib/board.ts"

const state = (id: string): WorkflowState => ({ id, name: id }) as WorkflowState
const issue = (id: string, stateId: string, priority: Priority, sortOrder: string) => ({ id, stateId, priority, sortOrder }) as Issue

const columns: ReadonlyArray<IssueGroup> = [
  { state: state("todo"), issues: [issue("t1", "todo", 1, "a1"), issue("t2", "todo", 2, "a9"), issue("t3", "todo", 2, "a5")] },
  { state: state("doing"), issues: [] },
  { state: state("done"), issues: [issue("d1", "done", 2, "a7")] }
]
const [todo, doing, done] = columns as [IssueGroup, IssueGroup, IssueGroup]
const [t1, t2, t3] = todo.issues as [Issue, Issue, Issue]

describe("keyboard", () => {
  test("up and down stay in the column", () => {
    expect([stepRow(columns, "t1", 1), stepRow(columns, "t3", 1), stepRow(columns, "t1", -1)]).toEqual(["t2", "t3", "t1"])
  })
  test("left and right skip empty columns and keep the row where they can", () => {
    expect([stepColumn(columns, "t3", 1), stepColumn(columns, "d1", -1), stepColumn(columns, "d1", 1)]).toEqual(["d1", "t1", "d1"])
  })
  test("without a focused card, any move starts at the first one", () => {
    expect([stepRow(columns, null, 1), stepColumn(columns, "gone", -1), columnEdge(columns, null, "last")]).toEqual(["t1", "t1", "t1"])
    expect(stepRow([doing], null, 1)).toBeNull()
  })
  test("moving a card goes through every status, empty ones too", () => {
    expect(adjacentState(columns, t1, 1)?.id).toBe("doing")
    expect(adjacentState(columns, t1, -1)).toBeUndefined()
  })
})

describe("dropAt", () => {
  test("the gaps on either side of the dragged card leave it in place", () => {
    expect(dropAt(todo, t2, 1)).toEqual({ stateId: "todo", index: 1, gap: 1 })
    expect(dropAt(todo, t2, 2)).toEqual({ stateId: "todo", index: 1, gap: 1 })
    expect(dropAt(todo, t2, 3)).toEqual({ stateId: "todo", index: 2, gap: 3 })
  })
  test("the line shows where the card's priority lets it land", () => {
    expect(dropAt(todo, t3, 0)).toEqual({ stateId: "todo", index: 1, gap: 1 })
    expect(dropAt(todo, done.issues[0]!, 0)).toEqual({ stateId: "todo", index: 1, gap: 1 })
  })
})

describe("movePatch", () => {
  const taken = ["a1", "a5", "a7", "a9"]
  test("reorders within a column, touching only the order", () => {
    const patch = movePatch(todo, t3, 1, taken)!
    expect(Object.keys(patch)).toEqual(["sortOrder"])
    expect([t1, t2, { ...t3, ...patch }].sort(compareIssues).map((i) => i.id)).toEqual(["t1", "t3", "t2"])
  })
  test("a move to an empty column only changes the status", () => {
    expect(movePatch(doing, t1, 0, taken)).toEqual({ stateId: "doing" })
  })
  test("nothing to do when the card is there already", () => {
    expect(movePatch(todo, t2, 1, taken)).toBeNull()
  })
})
