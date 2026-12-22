/** The first `max` UTF-16 units of `s`, never ending inside a surrogate pair.
 * A lone surrogate is invalid Unicode and some provider APIs refuse the
 * request that carries it. */
export function safeSlice(s: string, max: number): string {
  if (s.length <= max) return s
  let end = max
  const last = s.charCodeAt(end - 1)
  if (end > 0 && last >= 0xd800 && last <= 0xdbff) end--
  return s.slice(0, end)
}
