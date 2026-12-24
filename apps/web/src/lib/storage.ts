/** A small record of choices kept in localStorage, such as which groups are collapsed. */
export const loadRecord = <V>(key: string): Readonly<Record<string, V>> => {
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? "{}")
    return raw !== null && typeof raw === "object" ? raw : {}
  } catch {
    return {}
  }
}

export const saveRecord = (key: string, value: Readonly<Record<string, unknown>>) => {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Storage can be unavailable (private mode); the choice then lasts for the session.
  }
}
