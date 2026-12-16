"use client";

import { useRef } from "react";
import { useTranslations } from "next-intl";
import { Camera, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { JobPhoto, PhotoKind } from "./job-flow";
import type { PhotoUpload } from "./workday-context";

/** What the phone's picker offers: the camera or the gallery; iPhones turn HEIC into JPEG for these. */
const ACCEPT = "image/jpeg,image/png,image/webp";

interface Props {
  jobId: string;
  kind: PhotoKind;
  /** The job's stored photos (both kinds); this block shows its own kind. */
  photos: readonly JobPhoto[];
  /** The count line, e.g. "Фото после: 1 из 2". */
  label: string;
  disabled: boolean;
  uploading: PhotoUpload | null;
  onFiles: (kind: PhotoKind, files: File[]) => void;
}

/**
 * Photos before or after the work on the phone (B-21b, S-26): a button that
 * opens the camera or the gallery (several pictures at once), the stored
 * photos as small thumbnails, and "Sending 1 of 3" while they go up. The
 * server makes each picture safe (WebP, ≤ 2000 px, no location) and counts it.
 */
export function JobPhotos({ jobId, kind, photos, label, disabled, uploading, onFiles }: Props) {
  const t = useTranslations("installer.photos");
  const input = useRef<HTMLInputElement>(null);
  const own = photos.filter((p) => p.kind === kind);
  const sending = uploading?.kind === kind ? uploading : null;

  return (
    <div className="flex flex-col gap-2" data-testid={`job-photos-${kind}`}>
      <div className="flex items-center justify-between gap-2">
        <span data-testid={kind === "after" ? "photos-after" : "photos-before"}>{label}</span>
        <Button
          variant="outline"
          className="min-h-12"
          disabled={disabled || uploading !== null}
          onClick={() => input.current?.click()}
        >
          {sending ? (
            <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
          ) : (
            <Camera className="size-4" aria-hidden="true" />
          )}
          {sending
            ? t("sending", { n: sending.done + 1, total: sending.total })
            : t(kind === "after" ? "addAfter" : "addBefore")}
        </Button>
        <input
          ref={input}
          type="file"
          accept={ACCEPT}
          multiple
          hidden
          aria-label={t(kind === "after" ? "addAfter" : "addBefore")}
          data-testid={`photo-input-${kind}`}
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            // The same picture may be chosen again after a refusal.
            event.target.value = "";
            if (files.length > 0) onFiles(kind, files);
          }}
        />
      </div>
      {own.length > 0 && (
        <div className="flex gap-1.5 overflow-x-auto pb-0.5">
          {own.map((photo, i) => (
            // eslint-disable-next-line @next/next/no-img-element -- a private photo from our own route, not a static asset
            <img
              key={photo.id}
              src={`/api/jobs/${jobId}/photos/${photo.id}?size=thumb`}
              alt={t("alt", { kind: t(kind), index: i + 1 })}
              loading="lazy"
              className="size-14 shrink-0 rounded-md bg-surface object-cover"
              data-testid="job-photo-thumb"
            />
          ))}
        </div>
      )}
    </div>
  );
}
