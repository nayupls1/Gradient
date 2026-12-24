import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { Db } from "../src/db/Db.ts"
import { createApiKey, signUp, startServer } from "./helpers.ts"

const server = startServer()
const { base } = server
let agentKey = ""

let session = ""
let nextId = 1
const rpc = async (method: string, params: object = {}) => {
  const res = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
      authorization: `Bearer ${agentKey}`,
      ...(session ? { "mcp-session-id": session } : {})
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params })
  })
  session ||= res.headers.get("mcp-session-id") ?? ""
  const text = await res.text()
  // Responses may come as JSON or as a single SSE event.
  const json = text.startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data:"))!.slice(5)
  return JSON.parse(json)
}
const call = async (name: string, args: object = {}) => {
  const { result } = await rpc("tools/call", { name, arguments: args })
  return { isError: result.isError === true, data: result.structuredContent, text: result.content?.[0]?.text as string }
}

beforeAll(async () => {
  await server.start()
  agentKey = (await createApiKey(base, await signUp(base))).key
  await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } })
  await fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-session-id": session,
      "mcp-protocol-version": "2025-06-18",
      authorization: `Bearer ${agentKey}`
    },
    body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })
  })
})
afterAll(() => server.dispose())

describe("MCP", () => {
  test("lists the tools with read-only hints", async () => {
    const { result } = await rpc("tools/list")
    const tools = Object.fromEntries(result.tools.map((t: any) => [t.name, t]))
    expect(Object.keys(tools).sort()).toEqual([
      "add_team_member",
      "comment_on_issue",
      "comment_on_pull_request",
      "create_issue",
      "create_project",
      "create_team",
      "describe_workspace",
      "get_issue",
      "get_pull_request",
      "github_sign_in",
      "github_status",
      "invite_person",
      "link_issues",
      "list_issues",
      "merge_pull_request",
      "remove_team_member",
      "review_pull_request",
      "unlink_issues",
      "update_issue",
      "update_project",
      "update_team"
    ])
    expect(tools.github_status.annotations.readOnlyHint).toBe(true)
    expect(tools.list_issues.annotations.readOnlyHint).toBe(true)
    expect(tools.create_issue.annotations.destructiveHint).toBe(false)
    expect(tools.merge_pull_request.annotations.destructiveHint).toBe(true)
  })

  test("describes the workspace in names, not ids", async () => {
    const { data } = await call("describe_workspace")
    expect(data.team.key).toBe("GRD")
    expect(data.states.map((s: any) => s.name)).toContain("In Progress")
    expect(data.labels).toContain("Bug")
    expect(data.projects.map((p: any) => p.name).sort()).toEqual(["App", "Sync engine"])
    expect(data.projects.every((p: any) => p.githubRepo === null)).toBe(true)
  })

  test("projects: create one, file issues into it, filter by it, move issues out", async () => {
    const project = await call("create_project", { name: "Agents" })
    expect(project.data).toMatchObject({ name: "Agents", github_repo: null })
    const dup = await call("create_project", { name: "agents" })
    expect(dup.isError).toBe(true)
    expect(dup.text).toContain("already exists")

    const created = await call("create_issue", { title: "Teach agents about projects", project: "Agents" })
    expect(created.data.project).toBe("Agents")
    // The identifier carries the project's key; the team key with the same number still finds it.
    expect(created.data.id).toMatch(/^AGE-\d+$/)
    const number = created.data.id.split("-")[1]
    expect((await call("get_issue", { id: `GRD-${number}` })).data.title).toBe("Teach agents about projects")
    const listed = await call("list_issues", { project: "agents" })
    expect(listed.data.issues.map((i: any) => i.title)).toEqual(["Teach agents about projects"])

    const moved = await call("update_issue", { id: created.data.id, project: "none" })
    expect(moved.data.project).toBeNull()
    expect(moved.data.id).toBe(`GRD-${number}`)
    const unknown = await call("list_issues", { project: "Nope" })
    expect(unknown.isError).toBe(true)
    expect(unknown.text).toContain("Agents")
  })

  test("update_project renames and recolors; icons need a linked repository", async () => {
    await call("create_project", { name: "Docs" })
    const updated = await call("update_project", { project: "docs", name: "Handbook", key: "HBK", color: "#46a758" })
    expect(updated.data).toMatchObject({ name: "Handbook", key: "HBK", color: "#46a758", icon: "auto", icon_file: null })
    const ws = await call("describe_workspace")
    expect(ws.data.projects.find((p: any) => p.name === "Handbook")).toMatchObject({ key: "HBK", icon: "auto" })

    const cube = await call("update_project", { project: "Handbook", icon: "none" })
    expect(cube.data.icon).toBe("none")
    const file = await call("update_project", { project: "Handbook", icon: "public/logo.svg" })
    expect(file.isError).toBe(true)
    expect(file.text).toContain("Link a GitHub repository")
    const bad = await call("update_project", { project: "Nope", name: "x" })
    expect(bad.isError).toBe(true)
    expect(bad.text).toContain("Handbook")
  })

  test("create, update and read back an issue through the shared write path", async () => {
    const created = await call("create_issue", {
      title: "Agent-made issue",
      description: "From **MCP**",
      priority: "high",
      assignee: "me",
      labels: ["Bug"]
    })
    expect(created.isError).toBe(false)
    expect(created.data).toMatchObject({ title: "Agent-made issue", state: "Todo", priority: "high", labels: ["Bug"] })
    const id = created.data.id as string
    expect(id).toMatch(/^GRD-\d+$/)

    const updated = await call("update_issue", { id, state: "In Progress", add_labels: ["Feature"], remove_labels: ["Bug"] })
    expect(updated.data).toMatchObject({ state: "In Progress", labels: ["Feature"] })

    const got = await call("get_issue", { id })
    expect(got.data.description).toBe("From **MCP**")

    const listed = await call("list_issues", { state: "started", query: "agent-made" })
    expect(listed.data.issues.map((i: any) => i.id)).toEqual([id])

    // The write went through the sync log, tagged as an agent change.
    const origins = await server.runtime.runPromise(
      Effect.gen(function*() {
        const db = yield* Db
        return yield* db.sql`SELECT DISTINCT origin FROM sync_log WHERE model = 'issue' AND origin = 'mcp'`
      })
    )
    expect(origins).toHaveLength(1)
  })

  test("update_issue reorders with above and below, in the order list_issues returns", async () => {
    const make = async (title: string, priority = "low") =>
      (await call("create_issue", { title: `Ordering ${title}`, priority })).data.id as string
    const a = await make("a")
    const b = await make("b")
    const c = await make("c")
    const urgent = await make("urgent", "urgent")
    const order = async () => (await call("list_issues", { query: "Ordering" })).data.issues.map((i: any) => i.id)
    expect(await order()).toEqual([urgent, c, b, a])

    await call("update_issue", { id: a, above: b })
    expect(await order()).toEqual([urgent, c, a, b])
    await call("update_issue", { id: c, below: b })
    expect(await order()).toEqual([urgent, a, b, c])

    // Priority comes first, so an issue only goes next to one it shares state and priority with.
    const refused = await call("update_issue", { id: b, above: urgent })
    expect(refused.isError).toBe(true)
    expect(refused.text).toContain("priority urgent")
    await call("update_issue", { id: b, above: urgent, priority: "urgent" })
    expect(await order()).toEqual([b, urgent, a, c])
  })

  test("relations: link, read back from both sides, filter by blocked, replace and unlink", async () => {
    const first = (await call("create_issue", { title: "Design the schema" })).data.id as string
    const second = (await call("create_issue", { title: "Build the API" })).data.id as string

    const linked = await call("link_issues", { id: second, relation: "blocked_by", other: first })
    expect(linked.isError).toBe(false)
    expect(linked.data).toMatchObject({ blocked: true, blocked_by: [{ id: first, title: "Design the schema", state: "Todo" }] })
    expect((await call("get_issue", { id: first })).data.blocks.map((i: any) => i.id)).toEqual([second])

    const blocked = await call("list_issues", { blocked: true, query: "Build the API" })
    expect(blocked.data.issues.map((i: any) => i.id)).toEqual([second])
    expect((await call("list_issues", { blocked: false, query: "Build the API" })).data.total).toBe(0)

    // A loop is refused with the reason.
    const third = (await call("create_issue", { title: "Ship the client" })).data.id as string
    await call("link_issues", { id: third, relation: "blocked_by", other: second })
    const loop = await call("link_issues", { id: first, relation: "blocked_by", other: third })
    expect(loop.isError).toBe(true)
    expect(loop.text).toContain(`${first} already blocks ${third}`)

    // Finishing the blocker frees the issue.
    await call("update_issue", { id: first, state: "Done" })
    expect((await call("get_issue", { id: second })).data.blocked).toBe(false)

    const replaced = await call("link_issues", { id: second, relation: "related", other: first })
    expect(replaced.data).toMatchObject({ blocked_by: [], related: [{ id: first }] })
    const removed = await call("unlink_issues", { id: first, other: second })
    expect(removed.data.related).toEqual([])
    const again = await call("unlink_issues", { id: first, other: second })
    expect(again.isError).toBe(true)
    expect(again.text).toContain("are not related")
  })

  test("get_issue lists what an issue mentions, and its comments", async () => {
    const target = (await call("create_issue", { title: "Mentioned one" })).data.id as string
    const number = target.split("-")[1]
    const source = await call("create_issue", {
      title: "Mentions things",
      description: `Depends on ${target} (also GRD-${number}), see acme/web#3.\n\n\`GRD-999\` is code.`
    })
    const got = await call("get_issue", { id: source.data.id })
    expect(got.data.comments).toEqual([])
    expect(got.data.mentions).toEqual([
      { kind: "issue", ref: target, title: "Mentioned one", state: "Todo", url: null },
      { kind: "github", ref: "acme/web#3", title: null, state: null, url: "https://github.com/acme/web/issues/3" }
    ])
  })

  test("get_issue lists GitHub's Development list with its pull requests, from any repository", async () => {
    const created = await call("create_issue", { title: "Search cases", description: "Backend: acme/api#738" })
    const key = created.data.id as string
    await server.runtime.runPromise(
      Effect.gen(function*() {
        const db = yield* Db
        const issue = (yield* db.issues).find((i) => i.title === "Search cases")!
        const repoId = crypto.randomUUID()
        yield* db.sql`INSERT INTO github_repo (id, team_id, project_id, owner, name, created_at)
                      VALUES (${repoId}, ${issue.teamId}, ${issue.projectId}, 'acme', 'web', 1)`
        yield* db.sql`INSERT INTO linked_pull_request (id, team_id, issue_id, repo_id, owner, repo, number, title, url, state,
                                                     author, updated_at)
                      VALUES (${crypto.randomUUID()}, ${issue.teamId}, ${issue.id}, ${repoId}, 'acme', 'api', 738,
                              'Server-side search', 'https://github.com/acme/api/pull/738', 'open', 'dev', 1)`
      })
    )
    const got = await call("get_issue", { id: key })
    expect(got.data.pull_requests).toEqual([
      { repo: "acme/api", number: 738, title: "Server-side search", state: "open", url: "https://github.com/acme/api/pull/738" }
    ])
    expect(got.data.mentions).toEqual([
      { kind: "pull_request", ref: "acme/api#738", title: "Server-side search", state: "open", url: "https://github.com/acme/api/pull/738" }
    ])
  })

  test("bad names come back as tool errors that list the valid values", async () => {
    const result = await call("update_issue", { id: "GRD-1", state: "Doing" })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result)).toContain("In Progress")
    const missing = await call("get_issue", { id: "GRD-999" })
    expect(missing.isError).toBe(true)
  })
})

describe("GitHub tools", () => {
  test("github_status explains how to connect, and sign-in errors say what is missing", async () => {
    const status = await call("github_status")
    expect(status.data.connected).toBe(false)
    expect(status.data.sign_in_available).toBe(false)
    expect(status.data.hint).toContain("GITHUB_TOKEN")
    // Merging needs the explicit confirm: true, and every write needs a GitHub account.
    const unconfirmed = await rpc("tools/call", { name: "merge_pull_request", arguments: { pull_request: "acme/web#1" } })
    expect(unconfirmed.result?.isError === true || unconfirmed.error !== undefined).toBe(true)
    const comment = await call("comment_on_pull_request", { pull_request: "acme/web#1", body: "Hi" })
    expect(comment.isError).toBe(true)
    expect(comment.text).toContain("Connect your GitHub account")
    const bad = await call("review_pull_request", { pull_request: "not a ref", event: "approve" })
    expect(bad.text).toContain("is not a pull request")
    const signIn = await call("github_sign_in")
    expect(signIn.isError).toBe(true)
    expect(signIn.text).toContain("disabled")
  })
})

describe("local-only guard", () => {
  test("refuses foreign browser origins and rebound hosts, allows local ones", async () => {
    expect((await fetch(`${base}/health`, { headers: { origin: "https://evil.example" } })).status).toBe(403)
    expect((await fetch(`${base}/health`, { headers: { host: "evil.example" } })).status).toBe(403)
    expect((await fetch(`${base}/health`, { headers: { origin: "http://localhost:4200" } })).status).toBe(200)
    expect((await fetch(`${base}/health`)).status).toBe(200)
  })
})
