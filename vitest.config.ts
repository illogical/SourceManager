import { defineConfig } from "vitest/config"

// VS Code starts terminals in "c:\...". Vitest then sees two ids for each file,
// vi.mock() silently stops applying, and route tests run the real services: one
// of them overwrites data/projects.json. Force one spelling of the drive letter.
process.chdir(process.cwd().replace(/^[a-z]:/, (drive) => drive.toUpperCase()))

export default defineConfig({
  root: process.cwd(),
  test: {
    projects: [
      {
        test: {
          name: "backend",
          include: ["tests/vitest/**/*.test.ts"],
          environment: "node",
        },
      },
      "./frontend/vitest.config.ts",
    ],
  },
})
