"use client";

import { useState } from "react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  /**
   * The drawer is open as the page arrives (an address that opens it), so it appears at once.
   * Sliding in while the page still loads can freeze the whole tab: Chrome's compositor then
   * sometimes never finishes a frame, and the page's thread waits for it for ever (Chrome 153).
   */
  openOnArrival?: boolean;
  children: React.ReactNode;
}

/** True while a drawer that was open on arrival stays open; once closed, it slides in as usual. */
export function useOpenOnArrival(open: boolean): boolean {
  const [arrived, setArrived] = useState(open);
  if (arrived && !open) setArrived(false);
  return arrived && open;
}

/** Right drawer, 420 px on desktop and full-screen on phones (docs/03_screens.md §5). */
export function Drawer({ open, onOpenChange, title, description, openOnArrival = false, children }: Props) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="w-full overflow-y-auto sm:max-w-[420px]"
        animateIn={!openOnArrival}
      >
        <SheetHeader>
          <SheetTitle>{title}</SheetTitle>
          {description && <SheetDescription>{description}</SheetDescription>}
        </SheetHeader>
        <div className="flex flex-col gap-3 px-4 pb-4">{children}</div>
      </SheetContent>
    </Sheet>
  );
}
