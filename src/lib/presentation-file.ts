import type { PDFDocumentProxy } from "pdfjs-dist";
import { presentationResolution } from "@/lib/presentation-quality";
import { API_BASE } from "@/lib/api";
import { openMediaPresentation, type MediaPresentation } from "@/lib/presentation-media";

export type PresentationKind = "slides" | "pdf" | "video" | "audio";

export const presentationTypes = {
  slides: { label: "Slides", accept: ".ppt,.pptx,.odp,.pdf" },
  pdf: { label: "PDF", accept: ".pdf" },
  video: { label: "Video", accept: ".mp4,.webm,.mov,.m4v,.ogv" },
  audio: { label: "Audio", accept: ".mp3,.wav,.m4a,.aac,.ogg,.oga,.opus,.flac,.webm" },
} satisfies Record<PresentationKind, { label: string; accept: string }>;

export type DocumentPresentation = {
  name: string;
  kind: "slides" | "pdf";
  pageCount: number;
  track: MediaStreamTrack;
  render: (page: number) => Promise<void>;
  close: () => void;
};

export type FilePresentation = DocumentPresentation | MediaPresentation;

const maxFileBytes = 25 * 1024 * 1024;

async function presentationPdf(file: File, classId: string, token: string, signal: AbortSignal) {
  if (/\.pdf$/i.test(file.name)) return file.arrayBuffer();

  const form = new FormData();
  form.set("file", file);
  const response = await fetch(`${API_BASE}/classes/${classId}/presentation/convert`, {
    method: "POST",
    headers: { "X-Participant-Token": token },
    body: form,
    signal,
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.detail || "Could not convert this slide deck.");
  }
  return response.arrayBuffer();
}

export async function openFilePresentation(
  file: File,
  kind: PresentationKind,
  classId: string,
  token: string,
  signal: AbortSignal,
  convertDeck: (file: File) => Promise<ArrayBuffer> = (deck) => presentationPdf(deck, classId, token, signal),
): Promise<FilePresentation> {
  const extension = file.name.slice(file.name.lastIndexOf(".")).toLowerCase();
  if (!presentationTypes[kind].accept.split(",").includes(extension)) {
    throw new Error(`Choose a supported ${presentationTypes[kind].label} file.`);
  }
  if (kind === "video" || kind === "audio") {
    return openMediaPresentation(file, kind, signal);
  }
  if (!file.size || file.size > maxFileBytes) {
    throw new Error("Choose a file between 1 byte and 25 MB.");
  }

  const createCanvas = () => document.createElement("canvas");
  const output = createCanvas();
  const buffer = createCanvas();
  const outputContext = output.getContext("2d");
  const context = buffer.getContext("2d");
  if (!outputContext || !context || typeof output.captureStream !== "function") {
    throw new Error("This browser does not support sharing files in the room.");
  }

  const data = /\.pdf$/i.test(file.name) ? await file.arrayBuffer() : await convertDeck(file);
  signal.throwIfAborted();
  const [{ getDocument, GlobalWorkerOptions }, worker] = await Promise.all([
    import("pdfjs-dist"),
    import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
  ]);
  GlobalWorkerOptions.workerSrc = worker.default;
  const pdf: PDFDocumentProxy = await getDocument({
    data,
    isEvalSupported: false,
    stopAtErrors: true,
  }).promise;

  const { width: longEdge, height: shortEdge } = presentationResolution;
  let width = longEdge;
  let height = shortEdge;

  const render = async (pageNumber: number) => {
    const page = await pdf.getPage(pageNumber);
    const original = page.getViewport({ scale: 1 });
    const scale = Math.min(width / original.width, height / original.height);
    const viewport = page.getViewport({ scale });
    const left = (width - viewport.width) / 2;
    const top = (height - viewport.height) / 2;
    context.clearRect(0, 0, width, height);
    await page.render({
      canvasContext: context,
      viewport,
      transform: [1, 0, 0, 1, left, top],
      background: "rgba(0, 0, 0, 0)",
    }).promise;
    context.globalCompositeOperation = "destination-over";
    context.fillStyle = "white";
    context.fillRect(left, top, viewport.width, viewport.height);
    context.fillStyle = "#121815";
    context.fillRect(0, 0, width, height);
    context.globalCompositeOperation = "source-over";
    outputContext.drawImage(buffer, 0, 0);
  };

  try {
    signal.throwIfAborted();
    const firstPage = await pdf.getPage(1);
    const firstViewport = firstPage.getViewport({ scale: 1 });
    if (firstViewport.height > firstViewport.width) {
      width = shortEdge;
      height = longEdge;
    }
    output.width = buffer.width = width;
    output.height = buffer.height = height;
    await render(1);
    signal.throwIfAborted();
    const [track] = output.captureStream(12).getVideoTracks();
    if (!track) throw new Error("Could not create a presentation stream.");
    track.contentHint = "detail";
    // Draw again when a viewer subscribes between page changes.
    const refresh = window.setInterval(() => outputContext.drawImage(output, 0, 0), 750);
    return {
      name: file.name,
      kind,
      pageCount: pdf.numPages,
      track,
      render,
      close: () => {
        window.clearInterval(refresh);
        track.stop();
        void pdf.destroy().catch(() => undefined);
      },
    };
  } catch (error) {
    await pdf.destroy().catch(() => undefined);
    throw error;
  }
}
