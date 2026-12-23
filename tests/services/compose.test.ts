import { afterEach, describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "fs"
import { join } from "path"
import { tmpdir } from "os"
import { composeEnvironment, rebuildComposeService } from "../../src/services/compose"
import { getDeployedCommit, recordDeployedCommit } from "../../src/services/deployments"

const dirs: string[] = []
function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "sm-compose-"))
  dirs.push(dir)
  return dir
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

/** A stand-in for docker: a Bun script that receives the same arguments. */
function fakeDocker(script: string) {
  const dir = tempDir()
  const file = join(dir, "docker.ts")
  writeFileSync(file, script)
  return { dir, command: [process.execPath, file] }
}

describe("rebuildComposeService", () => {
  it("runs the fixed compose command in the repo", async () => {
    const { dir, command } = fakeDocker(
      `await Bun.write("call.json", JSON.stringify(process.argv.slice(2)))`,
    )
    expect((await rebuildComposeService(dir, "memory-dev", command)).status).toBe("success")
    expect(await Bun.file(join(dir, "call.json")).json()).toEqual(
      ["compose", "up", "-d", "--build", "--wait", "--wait-timeout", "120", "memory-dev"],
    )
  })

  it("reports the end of the output on failure", async () => {
    const { dir, command } = fakeDocker(`console.error("x".repeat(5000) + "THE END"); process.exit(1)`)
    const result = await rebuildComposeService(dir, "memory-dev", command)
    expect(result.status).toBe("failure")
    expect(result.message).toEndWith("THE END")
    expect(result.message.length).toBe(2000)
  })

  it("stops a build that takes too long", async () => {
    const { dir, command } = fakeDocker(`await Bun.sleep(30_000)`)
    const result = await rebuildComposeService(dir, "memory-dev", command, 300)
    expect(result.message).toContain("timed out")
  })

  it("rejects names that could be read as options, and a missing CLI", async () => {
    expect((await rebuildComposeService(tempDir(), "--help")).message).toContain("Invalid")
    expect((await rebuildComposeService(tempDir(), "app", ["no-such-docker-cli"])).message).toContain("Could not run")
  })
})

it("does not pass SourceManager's settings to compose", () => {
  expect(composeEnvironment({ SOURCEMANAGER_TOKEN: "secret", PATH: "x" })).toEqual({ PATH: "x" })
})

it("records deployed commits per service without losing parallel writes", async () => {
  const path = join(tempDir(), "deployments.json")
  expect(await getDeployedCommit("a", path)).toBeNull()
  await Promise.all([recordDeployedCommit("a", "1", path), recordDeployedCommit("b", "2", path)])
  expect([await getDeployedCommit("a", path), await getDeployedCommit("b", path)]).toEqual(["1", "2"])
})
