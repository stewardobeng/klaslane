import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Upload, FileText, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

type Doc = { name: string; kind: "pdf" | "image"; url: string; pages: number; pdf?: any };
const MAX = 20 * 1024 * 1024;

export function DocViewer({ isHost, onShared }: { isHost: boolean; onShared: (f: { name: string; size: string }) => void }) {
  const [doc, setDoc] = useState<Doc | null>(null);
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const input = useRef<HTMLInputElement>(null);

  const open = async (f: File) => {
    const head = new Uint8Array(await f.slice(0, 8).arrayBuffer());
    const isPdf = head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46;
    const isPng = head[0] === 0x89 && head[1] === 0x50; const isJpg = head[0] === 0xff && head[1] === 0xd8;
    if (f.size > MAX) { toast.error("Files must be 20 MB or smaller."); return; }
    if (!isPdf && !isPng && !isJpg) { toast.error("Only PDF, PNG or JPEG files can be shared."); return; }
    setBusy(true);
    try {
      const url = URL.createObjectURL(f);
      if (isPdf) {
        const pdfjs = await import("pdfjs-dist");
        const worker = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
        pdfjs.GlobalWorkerOptions.workerSrc = worker;
        const pdf = await pdfjs.getDocument(url).promise;
        setDoc({ name: f.name, kind: "pdf", url, pages: pdf.numPages, pdf });
      } else setDoc({ name: f.name, kind: "image", url, pages: 1 });
      setPage(1); onShared({ name: f.name, size: `${Math.max(1, Math.round(f.size / 1024))} KB` });
      toast.success(`Presenting ${f.name}`);
    } catch { toast.error("That file couldn't be opened."); } finally { setBusy(false); }
  };

  useEffect(() => {
    if (doc?.kind !== "pdf" || !canvas.current) return undefined;
    let task: any;
    doc.pdf.getPage(page).then((p: any) => {
      const vp = p.getViewport({ scale: 1.6 }); const c = canvas.current!; c.width = vp.width; c.height = vp.height;
      task = p.render({ canvasContext: c.getContext("2d"), viewport: vp });
    });
    return () => task?.cancel?.();
  }, [doc, page]);

  if (!doc)
    return (
      <div className="grid size-full place-items-center rounded-xl border border-dashed bg-tile p-6 text-center">
        <div>
          <FileText className="mx-auto size-10 text-muted-foreground" />
          <p className="mt-3 font-semibold">{isHost ? "Share a document with the class" : "No document is being presented"}</p>
          {isHost && <><p className="text-sm text-muted-foreground">PDF, PNG or JPEG up to 20 MB. Everyone follows your page.</p>
            <Button className="mt-4" disabled={busy} onClick={() => input.current?.click()}><Upload />{busy ? "Opening…" : "Choose file"}</Button>
            <input ref={input} type="file" accept="application/pdf,image/png,image/jpeg" className="hidden" onChange={(e) => e.target.files?.[0] && open(e.target.files[0])} /></>}
        </div>
      </div>
    );
  return (
    <div className="flex size-full flex-col gap-2">
      <div className="flex items-center gap-2 rounded-xl border bg-card p-1.5 text-sm">
        <FileText className="ml-1.5 size-4 text-primary" /><span className="truncate font-medium">{doc.name}</span>
        <div className="ml-auto flex items-center gap-1">
          <Button size="icon" variant="ghost" className="size-8" aria-label="Previous page" disabled={!isHost || page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft /></Button>
          <span aria-live="polite">Page {page} of {doc.pages}</span>
          <Button size="icon" variant="ghost" className="size-8" aria-label="Next page" disabled={!isHost || page >= doc.pages} onClick={() => setPage(page + 1)}><ChevronRight /></Button>
          {isHost && <Button size="icon" variant="ghost" className="size-8" aria-label="Stop presenting" onClick={() => setDoc(null)}><X /></Button>}
        </div>
      </div>
      <div className="grid min-h-0 flex-1 place-items-center overflow-auto rounded-xl border bg-tile p-3">
        {doc.kind === "pdf" ? <canvas ref={canvas} className="max-h-full max-w-full rounded bg-foreground shadow-xl" /> : <img src={doc.url} alt={doc.name} className="max-h-full max-w-full rounded object-contain" />}
      </div>
    </div>
  );
}
