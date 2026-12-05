import { describe, expect, it } from "vitest"
import { largestSrcsetCandidate, originalImageUrl } from "./image-utils"

describe("image URL helpers", () => {
  it("chooses the largest width candidate from srcset", () => {
    expect(
      largestSrcsetCandidate("small.jpg 320w, medium.jpg 960w, large.jpg 1800w")
    ).toBe("large.jpg")
  })

  it("uses the pbs.twimg.com media original-size query", () => {
    const result = new URL(
      originalImageUrl(
        "https://pbs.twimg.com/media/Abc.jpg?format=jpg&name=small"
      )
    )
    expect(result.hostname).toBe("pbs.twimg.com")
    expect(result.pathname).toBe("/media/Abc.jpg")
    expect(result.searchParams.get("format")).toBe("jpg")
    expect(result.searchParams.get("name")).toBe("orig")
  })

  it("leaves non-media URLs unchanged", () => {
    const url = "https://pbs.twimg.com/profile_images/123/avatar_normal.jpg"
    expect(originalImageUrl(url)).toBe(url)
  })
})
