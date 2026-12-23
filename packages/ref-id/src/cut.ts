// SPDX-License-Identifier: Apache-2.0
//
// The one reading of where the version of a locator begins. The Package URL rule, comparison and
// `describe()` all make this cut, so it is written once.

/**
 * The first `@` that is neither the first character of the locator nor preceded by `/` — an `@` that
 * opens a segment belongs to a namespace — and the first `/` after it, which ends the package (-1 when
 * there is none). `undefined` when the locator carries no version marker.
 */
export function versionCut(locator: string): { at: number; slash: number } | undefined {
  for (let at = 1; at < locator.length; at += 1) {
    if (locator[at] === "@" && locator[at - 1] !== "/") return { at, slash: locator.indexOf("/", at) }
  }
  return undefined
}
