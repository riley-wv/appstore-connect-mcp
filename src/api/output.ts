/** Turning Apple's answers into text for a tool result. */

/** About 25,000 tokens, past which clients cut a tool result short or refuse it. */
const MAX_LENGTH = 80_000

/** As much of `text` as fits in one result, starting at `offset`, and how to get the rest. */
export function excerpt(text: string, offset = 0): string {
  const end = offset + MAX_LENGTH
  const part = text.slice(offset, end)
  if (offset > 0 && !part) return `There is nothing at offset ${offset}: the answer has ${text.length} characters.`
  if (end >= text.length) return part
  return `${part}\n\n[Characters ${offset} to ${end} of ${text.length}. Call again with offset: ${end} for more, or ask for less.]`
}

/** Apple links every resource and relationship to its endpoints, which is most of an answer. */
function withoutLinks(resource: any): any {
  if (typeof resource !== 'object' || resource === null) return resource
  const { links, relationships, attributes, ...rest } = resource
  const related = Object.entries<any>(relationships ?? {})
    .map(([name, { links: _links, ...relationship }]) => [name, relationship] as const)
    .filter(([, relationship]) => relationship.data !== undefined)
  // As in get_review_details: say whether there is a demo password, not what it is.
  const shown = attributes?.demoAccountPassword ? { ...attributes, demoAccountPassword: '(set, not shown)' } : attributes
  return {
    ...rest,
    ...(shown && { attributes: shown }),
    ...(related.length > 0 && { relationships: Object.fromEntries(related) }),
  }
}

/** An answer as JSON, without the links, and with the cursor of the next page if there is one. */
export function describeAnswer(answer: any): string {
  if (answer === null) return 'Done. Apple sent no content back.'
  const { data, included, links, ...rest } = answer
  const seen = new Set<string>()
  const others = (included ?? []).filter((resource: any) => {
    const key = `${resource.type} ${resource.id}`
    return !seen.has(key) && seen.add(key)
  })
  const nextCursor = links?.next && new URL(links.next, 'https://api.appstoreconnect.apple.com').searchParams.get('cursor')
  const shown = {
    data: Array.isArray(data) ? data.map(withoutLinks) : withoutLinks(data),
    ...(others.length > 0 && { included: others.map(withoutLinks) }),
    ...rest,
    ...(nextCursor && { nextCursor }),
  }
  return JSON.stringify(shown, null, 1)
}
