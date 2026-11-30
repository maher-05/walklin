export const routes = { Dashboard: '#dashboard', 'Live Session': '#live', 'Device Linking': '#linking', Settings: '#settings' } as const;
export type Page = keyof typeof routes;
export function pageFromHash(hash: string): Page {
  const page = (Object.keys(routes) as Page[]).find(candidate => routes[candidate] === hash);
  // Keep existing bookmarks working while the camera becomes the dashboard.
  return !page || page === 'Live Session' ? 'Dashboard' : page;
}
