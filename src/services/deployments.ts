import { dirname, join } from "path"
import { fileURLToPath } from "url"
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"

const _dir = import.meta.dir ?? dirname(fileURLToPath(import.meta.url))
export const DEPLOYMENTS_PATH = join(_dir, "..", "..", "data", "deployments.json")

async function readAll(path: string): Promise<Record<string, string>> {
  try {
    return JSON.parse(await readFile(path, "utf-8")) as Record<string, string>
  } catch {
    // Missing or unreadable: the worst outcome is one extra rebuild.
    return {}
  }
}

/** The commit SourceManager last built successfully for this service. */
export async function getDeployedCommit(serviceId: string, path = DEPLOYMENTS_PATH): Promise<string | null> {
  return (await readAll(path))[serviceId] ?? null
}

let lastWrite: Promise<void> = Promise.resolve()

/** Writes run one at a time so updates of different repos don't lose entries. */
export function recordDeployedCommit(serviceId: string, commit: string, path = DEPLOYMENTS_PATH): Promise<void> {
  const write = lastWrite.then(async () => {
    const all = await readAll(path)
    all[serviceId] = commit
    await mkdir(dirname(path), { recursive: true })
    await writeFile(`${path}.tmp`, JSON.stringify(all, null, 2), "utf-8")
    await rename(`${path}.tmp`, path)
  })
  lastWrite = write.catch(() => {})
  return write
}
