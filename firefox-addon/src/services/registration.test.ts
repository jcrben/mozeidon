import { expect, it, vi } from "vitest"
import type { Port } from "../models/port"

const storage = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }))
vi.mock("webextension-polyfill", () => {
  const runtime = {
    getBrowserInfo: async () => ({ name: "Firefox", version: "123" }),
    getManifest: () => ({ manifest_version: 2 }),
  }
  return { default: { storage: { local: storage }, runtime }, runtime }
})
import { register } from "./registration"

it("reuses the stored identity across native host reconnects", async () => {
  const port = { postMessage: vi.fn() } as unknown as Port
  const data: Record<string, unknown> = {}
  storage.get.mockImplementation(async () => data)
  storage.set.mockImplementation(async (value) => Object.assign(data, value))
  const first = await register(port)
  const second = await register(port)
  expect(second.profileId).toBe(first.profileId)
  expect(storage.set).toHaveBeenCalledOnce()
  storage.get.mockResolvedValue({ mozeidon_profile: { id: "" } })
  await expect(register(port)).rejects.toThrow(/stored profile/i)
  expect(storage.set).toHaveBeenCalledOnce()
})
