"use client";

import { createContext, useContext } from "react";
import type { Viewer } from "@/lib/viewer";

const ViewerContext = createContext<Viewer | null>(null);

/**
 * The signed-in person, handed down by the server layout (B-10). Null in the
 * demo, where the role picker (demo-role.ts) decides who is looking.
 */
export function ViewerProvider({ viewer, children }: { viewer: Viewer | null; children: React.ReactNode }) {
  return <ViewerContext value={viewer}>{children}</ViewerContext>;
}

/** The signed-in person, or null in the demo. */
export function useSignedInViewer(): Viewer | null {
  return useContext(ViewerContext);
}
