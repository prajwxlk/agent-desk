"use client";
import * as React from "react";
import { toast } from "sonner";
import type { SessionPageDTO, ShotPairDTO } from "@server/types";
import { api, useDeskMutation } from "@/lib/api";
import { ago } from "@/lib/format";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { FilledButton, OutlineButton, ShotFrame } from "@/components/desk-ui";

export function BeforeAfterDialog({
  page,
  pairId,
  onOpenChange,
  onAskChange,
}: {
  page: SessionPageDTO;
  pairId: string | null;
  onOpenChange: (v: boolean) => void;
  onAskChange: () => void;
}) {
  const [tab, setTab] = React.useState<string>(pairId ?? "");
  React.useEffect(() => {
    if (pairId) setTab(pairId);
  }, [pairId]);
  const review = useDeskMutation((v: { id: string; reviewed: "looks-right" | "change-asked" }) => api.reviewShot(v.id, v.reviewed), {
    onError: (e) => toast.error(e.message),
  });
  const waiting = page.card.state === "asking" ? "It is waiting on your answer." : page.card.state === "working" ? "It is being built now." : "";
  return (
    <Dialog open={!!pairId} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} className="flex max-h-[calc(100dvh-48px)] w-[980px] max-w-[calc(100%-2rem)] flex-col gap-4 overflow-auto rounded-[14px] p-6 sm:max-w-[980px]">
        <Tabs value={tab} onValueChange={setTab} className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <DialogTitle className="m-0 text-lg font-semibold">Before and after</DialogTitle>
            <div className="flex flex-wrap items-center gap-2">
              <TabsList aria-label="Change" className="h-auto gap-0.5 rounded-[10px] bg-desk-fill p-[3px]">
                {page.shots.map((p) => (
                  <TabsTrigger
                    key={p.id}
                    value={p.id}
                    className="h-[30px] cursor-pointer rounded-lg border-0 px-3 text-[13px] font-medium text-foreground data-[state=active]:bg-white data-[state=active]:shadow-[0_1px_2px_rgba(0,0,0,.1)]"
                  >
                    {p.label}
                  </TabsTrigger>
                ))}
              </TabsList>
              <DialogClose asChild>
                <OutlineButton className="h-8 px-2.5 text-[13px] font-normal">Close</OutlineButton>
              </DialogClose>
            </div>
          </div>
          {page.shots.map((p) => (
            <TabsContent key={p.id} value={p.id} className="mt-0 flex flex-col gap-4">
              <Pair pair={p} waiting={waiting} />
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="text-[13px] text-desk-quiet">
                  {p.before?.capturedAt && p.after?.capturedAt
                    ? `Captured ${ago(p.before.capturedAt)} and ${ago(p.after.capturedAt)}${p.before.pageUrl ? ` from ${p.before.pageUrl}` : ""}.`
                    : "Captured at the start and end of the task."}
                  {p.reviewed === "looks-right" && " You marked it as checked."}
                  {p.reviewed === "change-asked" && " You asked for a change."}
                </span>
                {(p.after || p.sample?.after) && (
                  <div className="flex gap-2">
                    <OutlineButton
                      onClick={() => {
                        review.mutate({ id: p.id, reviewed: "change-asked" });
                        onAskChange();
                      }}
                    >
                      Ask for a change
                    </OutlineButton>
                    <FilledButton
                      onClick={() =>
                        review.mutate(
                          { id: p.id, reviewed: "looks-right" },
                          {
                            onSuccess: () => {
                              toast("Marked as checked.");
                              onOpenChange(false);
                            },
                          },
                        )
                      }
                    >
                      Looks right
                    </FilledButton>
                  </div>
                )}
              </div>
            </TabsContent>
          ))}
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

function Pair({ pair, waiting }: { pair: ShotPairDTO; waiting: string }) {
  const caption = (side: "before" | "after") => {
    const has = !!(pair[side] || pair.sample?.[side]);
    return (
      <figcaption className="text-sm text-desk-quiet">
        <strong className="font-semibold text-foreground">{side === "before" ? "Before" : "After"}</strong>
        {has ? (pair[side]?.pageUrl ? ` · ${pair[side]!.pageUrl}` : "") : " · not captured yet"}
      </figcaption>
    );
  };
  return (
    <div className="flex flex-wrap gap-4">
      <figure className="m-0 flex min-w-0 flex-[1_1_300px] flex-col gap-2">
        {pair.before?.url ? (
          <a href={pair.before.url} target="_blank" rel="noreferrer" aria-label="Open the before picture full size">
            <ShotFrame pair={pair} side="before" big />
          </a>
        ) : (
          <ShotFrame pair={pair} side="before" big missingText="No before picture was taken." />
        )}
        {caption("before")}
      </figure>
      <figure className="m-0 flex min-w-0 flex-[1_1_300px] flex-col gap-2">
        {pair.after?.url ? (
          <a href={pair.after.url} target="_blank" rel="noreferrer" aria-label="Open the after picture full size">
            <ShotFrame pair={pair} side="after" big />
          </a>
        ) : (
          <ShotFrame pair={pair} side="after" big missingText={`The after picture appears when this task is done.${waiting ? ` ${waiting}` : ""}`} />
        )}
        {caption("after")}
      </figure>
    </div>
  );
}
