export type ImageCandidate = {
  url: string
  sourceUrl: string
  alt: string
  naturalWidth: number
  naturalHeight: number
  order: number
  canvasData?: string
  canvasMimeType?: string
  canvasError?: string
  cacheData?: string
  cacheMimeType?: string
  cacheError?: string
}

export function originalImageUrl(input: string): string {
  try {
    const url = new URL(input)
    if (
      url.hostname.toLowerCase() === "pbs.twimg.com" &&
      url.pathname.startsWith("/media/")
    ) {
      url.searchParams.set("name", "orig")
      return url.toString()
    }
  } catch (_) {
    return input
  }
  return input
}

export function largestSrcsetCandidate(srcset: string): string | undefined {
  const candidates = srcset
    .split(",")
    .map((part, order) => {
      const tokens = part.trim().split(/\s+/)
      const url = tokens[0]
      if (!url) return undefined
      const descriptor = tokens[1] ?? "1x"
      const match = /^(\d+(?:\.\d+)?)(w|x)$/.exec(descriptor)
      const score = match ? Number(match[1]) : 1
      const unit = match?.[2] ?? "x"
      return { url, score: unit === "w" ? score * 1000000 : score, order }
    })
    .filter(
      (candidate): candidate is NonNullable<typeof candidate> => !!candidate
    )
  candidates.sort((a, b) => b.score - a.score || b.order - a.order)
  return candidates[0]?.url
}
