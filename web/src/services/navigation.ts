export const routes = { Dashboard: '#dashboard', 'Live Session': '#live', 'Device Linking': '#linking', Settings: '#settings' } as const;
export type Page = keyof typeof routes;
export function pageFromHash(hash: string): Page {
  return (Object.keys(routes) as Page[]).find(page => routes[page] === hash) ?? 'Dashboard';
}
