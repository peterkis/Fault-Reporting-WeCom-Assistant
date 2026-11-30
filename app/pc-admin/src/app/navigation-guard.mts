type Snapshot = {href: string; state: unknown};
type NavigationWindow = EventTarget & {
  history: {pushState(state: unknown, unused: string, url: string): void};
};

const blocked = new Set<Snapshot>();
let installed = false;

// Subscribe before BrowserRouter can consume a POP and unmount the blocked form.
export function installNavigationGuard(target: NavigationWindow): void {
  if (installed) return;
  target.addEventListener('popstate', event => {
    // When effects overlap, restore the most recently registered owner's entry.
    const snapshot = Array.from(blocked).at(-1);
    if (!snapshot) return;
    event.stopImmediatePropagation();
    target.history.pushState(snapshot.state, '', snapshot.href);
  }, {capture: true});
  installed = true;
}

export function retainNavigation(href: string, state: unknown): () => void {
  const snapshot = {href, state};
  blocked.add(snapshot);
  return () => { blocked.delete(snapshot); };
}
