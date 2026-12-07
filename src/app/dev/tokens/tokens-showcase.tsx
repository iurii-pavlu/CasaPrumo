"use client";

/* Developer-only page: English labels on purpose, not part of the product UI. */
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardLabel, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

const colours = [
  "shell",
  "window",
  "page",
  "card",
  "surface",
  "border",
  "border-strong",
  "ink",
  "ink-soft",
  "muted",
  "accent",
  "accent-hover",
  "accent-soft",
  "success",
  "success-soft",
  "success-ink",
  "warning",
  "warning-soft",
  "danger",
  "gold",
  "whatsapp",
  "whatsapp-ink",
];

const eventColours = [
  ["new lead", "#1F5FAE"],
  ["Pix received", "#1C7A4C"],
  ["risk", "#C98A12"],
  ["complaint", "#B42318"],
  ["5★ review", "#B7791F"],
] as const;

const typeScale = [
  ["text-[11px] font-semibold uppercase tracking-[0.06em]", "Card label 11"],
  ["text-xs", "Caption 12"],
  ["text-[13px]", "Body small 13"],
  ["text-sm", "Body 14"],
  ["text-base font-semibold", "Title 16"],
  ["text-lg font-bold", "Section 18 · Цели и задачи"],
  ["text-[32px] font-bold", "KPI 32 · 0,53"],
] as const;

export function TokensShowcase() {
  return (
    <TooltipProvider>
      <main className="mx-auto flex max-w-5xl flex-col gap-6 p-6">
        <h1 className="text-2xl font-bold">Design tokens · Casa Prumo</h1>

        <section className="flex flex-col gap-3">
          <h2 className="text-lg font-semibold">Colours</h2>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
            {colours.map((name) => (
              <div key={name} className="flex flex-col gap-1 text-xs">
                <span className="h-12 rounded-lg border" style={{ background: `var(--cp-${name})` }} />
                <code>--cp-{name}</code>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap gap-3">
            {eventColours.map(([label, colour]) => (
              <span
                key={label}
                className="rounded-lg border-l-4 bg-card px-3 py-2 text-sm"
                style={{ borderColor: colour }}
              >
                {label}
              </span>
            ))}
          </div>
        </section>

        <section className="flex flex-col gap-2">
          <h2 className="text-lg font-semibold">Type · Inter (Latin + Cyrillic)</h2>
          {typeScale.map(([cls, label]) => (
            <span key={label} className={cls}>
              {label}
            </span>
          ))}
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="text-lg font-semibold">Buttons and badges</h2>
          <div className="flex flex-wrap items-center gap-2">
            <Button>Default</Button>
            <Button variant="outline">Outline</Button>
            <Button variant="secondary">Secondary</Button>
            <Button variant="ghost">Ghost</Button>
            <Button variant="success">Success</Button>
            <Button variant="dashed">Dashed</Button>
            <Button variant="whatsapp">WhatsApp</Button>
            <Button variant="destructive">Destructive</Button>
            <span className="rounded-lg bg-shell p-2">
              <Button variant="onDark">On dark</Button>
            </span>
            <Button size="touch">Touch 48 px</Button>
          </div>
          <div className="flex flex-wrap gap-2">
            <Badge variant="success">Portaria liberada</Badge>
            <Badge variant="warning">Portaria pendente</Badge>
            <Badge variant="neutral">Casa</Badge>
            <Badge variant="info">Info</Badge>
          </div>
        </section>

        <section className="grid gap-4 md:grid-cols-2">
          <Card>
            <CardHeader>
              <CardLabel>Спринт 1 · 60 дней</CardLabel>
              <CardTitle>Card</CardTitle>
            </CardHeader>
            <CardContent className="text-sm text-muted-foreground">
              White card on the light window.
            </CardContent>
          </Card>
          <Card>
            <CardContent>
              <Tabs defaultValue="channels">
                <TabsList>
                  <TabsTrigger value="channels">Channels</TabsTrigger>
                  <TabsTrigger value="campaigns">Campaigns</TabsTrigger>
                </TabsList>
                <TabsContent value="channels">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Channel</TableHead>
                        <TableHead className="text-right">Leads</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      <TableRow>
                        <TableCell>Instagram Ads</TableCell>
                        <TableCell className="text-right">9</TableCell>
                      </TableRow>
                    </TableBody>
                  </Table>
                </TabsContent>
                <TabsContent value="campaigns">Campaigns tab</TabsContent>
              </Tabs>
            </CardContent>
          </Card>
        </section>

        <section className="flex flex-wrap gap-2">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="outline">Tooltip</Button>
            </TooltipTrigger>
            <TooltipContent>Launch with OKR ≥ 0.7 and profit &gt; 0</TooltipContent>
          </Tooltip>
          <Dialog>
            <DialogTrigger asChild>
              <Button variant="outline">Dialog</Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Dialog</DialogTitle>
                <DialogDescription>Confirmations and short forms.</DialogDescription>
              </DialogHeader>
            </DialogContent>
          </Dialog>
          <Sheet>
            <SheetTrigger asChild>
              <Button variant="outline">Sheet</Button>
            </SheetTrigger>
            <SheetContent>
              <SheetHeader>
                <SheetTitle>Sheet</SheetTitle>
                <SheetDescription>Drawers such as the client card.</SheetDescription>
              </SheetHeader>
            </SheetContent>
          </Sheet>
          <Button variant="outline" onClick={() => toast.success("Pix received · R$ 980,00")}>
            Toast
          </Button>
        </section>
      </main>
    </TooltipProvider>
  );
}
