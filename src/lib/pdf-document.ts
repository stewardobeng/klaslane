export async function loadPdfTask(source: { data: ArrayBuffer } | { url: string }) {
  const [{ getDocument, GlobalWorkerOptions }, worker] = await Promise.all([
    import("pdfjs-dist"),
    import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
  ]);
  GlobalWorkerOptions.workerSrc = worker.default;
  return getDocument({ ...source, isEvalSupported: false, stopAtErrors: true });
}
