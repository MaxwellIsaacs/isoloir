export const keys = {
  secret: (id: string) => `voter:${id}:secret`,
  leaf: (id: string) => `voter:${id}:leaf_index`,
  admin: (id: string) => `admin:${id}:token`,
}

export function saveVoter(id: string, secretHex: string, leafIndex: number) {
  localStorage.setItem(keys.secret(id), secretHex)
  localStorage.setItem(keys.leaf(id), String(leafIndex))
}

export function loadVoter(id: string): { secretHex: string | null; leafIndex: number | null } {
  const secretHex = localStorage.getItem(keys.secret(id))
  const leafRaw = localStorage.getItem(keys.leaf(id))
  return { secretHex, leafIndex: leafRaw === null ? null : Number(leafRaw) }
}

export function clearVoter(id: string) {
  localStorage.removeItem(keys.secret(id))
  localStorage.removeItem(keys.leaf(id))
}

export function saveAdminToken(id: string, token: string) {
  localStorage.setItem(keys.admin(id), token)
}
export function loadAdminToken(id: string): string | null {
  return localStorage.getItem(keys.admin(id))
}
