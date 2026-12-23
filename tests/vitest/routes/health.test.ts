import { execFileSync } from "node:child_process"
import { expect, it } from "vitest"
import { healthRoute } from "../../../src/routes/health"

it("GET /health reports the loaded commit without a token", async () => {
  const res = await healthRoute.handle(new Request("http://localhost/health"))
  const commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf-8" }).trim()
  expect(res.status).toBe(200)
  expect(await res.json()).toMatchObject({ status: "ok", buildTag: commit })
})
