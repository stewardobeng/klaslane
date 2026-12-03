import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Copy, Download, ExternalLink, FileText, Link2, Upload } from "lucide-react";
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  api, API_BASE, formatBytes, type ClassroomFilePreview, type ClassroomLinkPreview, type ClassroomResource,
} from "@/lib/api";
import { loadPdfTask } from "@/lib/pdf-document";

type Preview =
  | { kind: "text"; text: string }
  | { kind: "link"; metadata: ClassroomLinkPreview }
  | { kind: "file"; file: ClassroomFilePreview };

function linkHost(link: string) {
  try {
    return new URL(link).hostname;
  } catch {
    return link;
  }
}

export function ClassroomResourceRow({ classroomId, resource, userId }: {
  classroomId: string;
  resource: ClassroomResource;
  userId: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  const cache = useQueryClient();
  const link = resource.url;
  const snippet = Boolean(resource.has_text);
  const kind = snippet ? "text" : link ? "link" : "file";
  const Icon = { text: FileText, link: Link2, file: Upload }[kind];
  const label = { text: "Text snippet", link: "Web link", file: "Uploaded file" }[kind];
  const base = `${API_BASE}/classrooms/${classroomId}/resources/${resource.id}`;
  const options = {
    queryKey: ["classroom-resource-preview", userId, classroomId, resource.id, kind],
    queryFn: async (): Promise<Preview> => {
      if (snippet) return { kind: "text", ...await api.resourceText(classroomId, resource.id) };
      if (link) return { kind: "link", metadata: await api.resourceLinkPreview(classroomId, resource.id) };
      return { kind: "file", file: await api.resourceFilePreview(classroomId, resource.id) };
    },
    staleTime: kind === "link" ? 15 * 60_000 : Infinity,
    retry: false,
  };
  const { data, isPending, isError } = useQuery({ ...options, enabled: open });
  const visibleText = data?.kind === "text" ? data.text
    : data?.kind === "file" && data.file.kind === "text" ? data.file.text : null;

  async function copy() {
    try {
      if (link !== null || visibleText !== null) {
        await navigator.clipboard.writeText(link ?? visibleText ?? "");
      } else if (snippet) {
        const read = cache.fetchQuery(options).then((preview) => {
          if (preview.kind !== "text") throw new Error("Text unavailable");
          return preview.text;
        });
        if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
          // Preserve the click's clipboard permission while the snippet loads.
          const blob = read.then((text) => new Blob([text], { type: "text/plain" }));
          void blob.catch(() => {});
          await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
        } else {
          await navigator.clipboard.writeText(await read);
        }
      }
      toast.success(link ? "Link copied" : "Text copied");
    } catch {
      setOpen(true);
      toast.error("Could not copy automatically. Select and copy from the preview.");
    }
  }

  const destination = link ?? `${base}/file`;
  const destinationLabel = link ? "Open link" : snippet ? "Download .txt" : "Download file";
  const DestinationIcon = link ? ExternalLink : Download;
  const copyLabel = link ? "Copy link" : "Copy text";
  const detail = link ? linkHost(link) : resource.file_name
    ? `${resource.file_name}${resource.size_bytes === null ? "" : ` · ${formatBytes(resource.size_bytes)}`}`
    : null;

  return (
    <li className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:px-5">
      <Dialog open={open} onOpenChange={setOpen}>
        <div className="flex min-w-0 items-start gap-3 sm:flex-1">
          <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <div className="min-w-0">
            <DialogTrigger asChild>
              <button type="button" className="text-left font-semibold wrap-anywhere hover:underline">
                {resource.title}
              </button>
            </DialogTrigger>
            <p className="truncate text-xs text-muted-foreground" title={detail ?? undefined}>
              {label}{detail && ` · ${detail}`}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t pt-2 sm:shrink-0 sm:border-0 sm:pt-0">
          {(link || snippet) && (
            <Button type="button" size="sm" variant="outline" className="max-sm:h-11"
              aria-label={`Copy ${resource.title}`} onClick={() => void copy()}>
              <Copy /> {copyLabel}
            </Button>
          )}
          <Button size="sm" variant="ghost" className="max-sm:h-11" asChild>
            <a href={destination} {...(link ? { target: "_blank", rel: "noreferrer" } : {})}
              aria-label={link ? `Open ${resource.title}` : snippet ? `Download ${resource.title} as a text file` : `Download ${resource.title}`}>
              <DestinationIcon /> {link ? "Open" : snippet ? ".txt" : "Download"}
            </a>
          </Button>
        </div>
        <DialogContent className="max-h-[90dvh] w-[calc(100%-2rem)] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle className="wrap-anywhere">{resource.title}</DialogTitle>
            <DialogDescription className="wrap-anywhere">{detail ?? label}</DialogDescription>
          </DialogHeader>
          {isPending && <p role="status" className="text-sm text-muted-foreground">Loading preview…</p>}
          {isError && <p role="alert" className="text-sm text-destructive">Could not load this preview.</p>}
          {link && (
            <>
              {data?.kind === "link" && <LinkCard metadata={data.metadata} imageUrl={`${base}/link-preview/image`} />}
              <Input aria-label="Web address" value={link} readOnly onFocus={(event) => event.currentTarget.select()} />
            </>
          )}
          {visibleText !== null && (
            <Textarea aria-label="Shared text" className="min-h-52 font-mono leading-relaxed" value={visibleText} readOnly />
          )}
          {data?.kind === "file" && data.file.kind !== "text" && (
            <UploadedFilePreview kind={data.file.kind} url={`${base}/file-preview/content`} />
          )}
          <div className="flex flex-wrap justify-end gap-2">
            {(link || visibleText !== null) && (
              <Button type="button" variant="outline" onClick={() => void copy()}><Copy /> {copyLabel}</Button>
            )}
            <Button asChild>
              <a href={destination} {...(link ? { target: "_blank", rel: "noreferrer" } : {})}>
                <DestinationIcon /> {destinationLabel}
              </a>
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </li>
  );
}

function LinkCard({ metadata, imageUrl }: { metadata: ClassroomLinkPreview; imageUrl: string }) {
  const [imageFailed, setImageFailed] = useState(false);
  const showImage = metadata.has_image && !imageFailed;
  if (!showImage && !metadata.title && !metadata.description && !metadata.site_name) {
    return <p className="text-sm text-muted-foreground">This website has no preview available.</p>;
  }
  return (
    <div className="overflow-hidden rounded-xl border bg-card">
      {showImage && (
        <img alt="" src={imageUrl} onError={() => setImageFailed(true)}
          className="aspect-[2/1] w-full border-b bg-muted object-contain" />
      )}
      {(metadata.site_name || metadata.title || metadata.description) && (
        <div className="space-y-1 p-4">
          {metadata.site_name && <p className="text-xs text-muted-foreground">{metadata.site_name}</p>}
          {metadata.title && <p className="font-semibold wrap-anywhere">{metadata.title}</p>}
          {metadata.description && <p className="text-sm text-muted-foreground wrap-anywhere">{metadata.description}</p>}
        </div>
      )}
    </div>
  );
}

function UploadedFilePreview({ kind, url }: { kind: ClassroomFilePreview["kind"]; url: string }) {
  const [failed, setFailed] = useState(false);
  if (failed || kind === "unavailable") {
    return <p className="text-sm text-muted-foreground">Preview unavailable. Download the file to open it.</p>;
  }
  if (kind === "image") {
    return <img src={url} alt="Uploaded image" onError={() => setFailed(true)}
      className="max-h-[55dvh] w-full rounded-lg border bg-muted object-contain" />;
  }
  if (kind === "video") {
    return <video src={url} controls playsInline preload="metadata" aria-label="Video preview" onError={() => setFailed(true)}
      className="max-h-[55dvh] w-full rounded-lg bg-black" />;
  }
  if (kind === "audio") {
    return <audio src={url} controls preload="metadata" aria-label="Audio preview" onError={() => setFailed(true)} className="w-full" />;
  }
  return kind === "pdf" ? <PdfPreview url={url} /> : null;
}

function PdfPreview({ url }: { url: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(1);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let disposed = false;
    let loading: PDFDocumentLoadingTask | undefined;
    void loadPdfTask({ url }).then(async (task) => {
      loading = task;
      if (disposed) {
        await task.destroy();
        return;
      }
      const document = await task.promise;
      if (!disposed) setPdf(document);
    }).catch(() => { if (!disposed) setFailed(true); });
    return () => {
      disposed = true;
      void loading?.destroy().catch(() => {});
    };
  }, [url]);

  useEffect(() => {
    const target = canvas.current;
    if (!pdf || !target) return;
    let disposed = false;
    let rendering: RenderTask | undefined;
    void pdf.getPage(page).then((current) => {
      if (disposed) return;
      const original = current.getViewport({ scale: 1 });
      const viewport = current.getViewport({ scale: Math.min(1200 / original.width, 1500 / original.height) });
      target.width = Math.ceil(viewport.width);
      target.height = Math.ceil(viewport.height);
      const context = target.getContext("2d");
      if (!context) throw new Error("PDF canvas unavailable");
      rendering = current.render({ canvasContext: context, viewport, background: "white" });
      return rendering.promise;
    }).catch(() => { if (!disposed) setFailed(true); });
    return () => {
      disposed = true;
      rendering?.cancel();
    };
  }, [pdf, page]);

  if (failed) {
    return <p className="text-sm text-muted-foreground">Preview unavailable. Download the file to open it.</p>;
  }

  return (
    <div className="space-y-2">
      {!pdf && <p role="status" className="text-sm text-muted-foreground">Loading PDF…</p>}
      <div className="max-h-[52dvh] overflow-auto rounded-lg bg-muted">
        <canvas ref={canvas} aria-label={`PDF page ${page}`} className={pdf ? "mx-auto block h-auto max-w-full" : "hidden"} />
      </div>
      {pdf && pdf.numPages > 1 && (
        <div className="flex items-center justify-between gap-2 text-sm">
          <Button type="button" variant="outline" size="icon" aria-label="Previous PDF page"
            disabled={page < 2} onClick={() => setPage(page - 1)}><ChevronLeft /></Button>
          <span>Page {page} of {pdf.numPages}</span>
          <Button type="button" variant="outline" size="icon" aria-label="Next PDF page"
            disabled={page >= pdf.numPages} onClick={() => setPage(page + 1)}><ChevronRight /></Button>
        </div>
      )}
    </div>
  );
}
