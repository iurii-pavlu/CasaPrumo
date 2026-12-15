"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, type ComponentType } from "react";

/**
 * `next/dynamic` for a server-rendered part (a tab, a panel) whose JS loads on demand (A-37b).
 * React hydrates such a part only once its chunk arrives, after the rest of the page, so the part
 * sits in a `data-lazy-hydrated` wrapper that flips to "true" when it reacts to input. Playwright
 * waits for every wrapper after a navigation (tests/e2e/fixtures.ts).
 */
export function lazyPart<P extends object>(load: () => Promise<ComponentType<P>>) {
  return dynamic<P>(() => load().then(withHydrationMark));
}

function withHydrationMark<P extends object>(Inner: ComponentType<P>) {
  function LazyPart(props: P) {
    const ref = useRef<HTMLDivElement>(null);
    useEffect(() => {
      if (ref.current) ref.current.dataset.lazyHydrated = "true";
    }, []);
    return (
      <div ref={ref} data-lazy-hydrated="false" className="contents">
        <Inner {...props} />
      </div>
    );
  }
  return LazyPart;
}
