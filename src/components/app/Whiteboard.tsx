import { useEffect, useRef, useState } from "react";
import { Pen, Highlighter, Square, Circle, Minus, Type, Eraser, Undo2, Redo2, Download, Plus, ChevronLeft, ChevronRight, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";

type Tool = "pen" | "highlighter" | "rect" | "ellipse" | "line" | "text" | "eraser";
type Shape = { tool: Tool; color: string; width: number; pts: [number, number][]; text?: string };
const COLORS = ["#f4efe1", "#f2cd4a", "#ef8a5c", "#6fd39a", "#6cb6f0", "#e07ac8"];
const W = 1600, H = 900;

function draw(ctx: CanvasRenderingContext2D, s: Shape) {
  ctx.save();
  ctx.strokeStyle = s.color; ctx.fillStyle = s.color; ctx.lineWidth = s.tool === "highlighter" ? s.width * 4 : s.width;
  ctx.lineCap = "round"; ctx.lineJoin = "round";
  if (s.tool === "highlighter") ctx.globalAlpha = 0.35;
  if (s.tool === "eraser") { ctx.globalCompositeOperation = "destination-out"; ctx.lineWidth = s.width * 6; }
  const a = s.pts[0]!, b = s.pts[s.pts.length - 1]!;
  ctx.beginPath();
  if (s.tool === "rect") ctx.strokeRect(a[0], a[1], b[0] - a[0], b[1] - a[1]);
  else if (s.tool === "ellipse") { ctx.ellipse((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, Math.abs(b[0] - a[0]) / 2, Math.abs(b[1] - a[1]) / 2, 0, 0, Math.PI * 2); ctx.stroke(); }
  else if (s.tool === "line") { ctx.moveTo(...a); ctx.lineTo(...b); ctx.stroke(); }
  else if (s.tool === "text") { ctx.font = `600 ${s.width * 8 + 14}px Manrope, sans-serif`; ctx.fillText(s.text ?? "", a[0], a[1]); }
  else { s.pts.forEach((p, i) => (i ? ctx.lineTo(...p) : ctx.moveTo(...p))); ctx.stroke(); }
  ctx.restore();
}

export function Whiteboard({ canDraw }: { canDraw: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [pages, setPages] = useState<Shape[][]>([[]]);
  const [redo, setRedo] = useState<Shape[][]>([[]]);
  const [page, setPage] = useState(0);
  const [tool, setTool] = useState<Tool>("pen");
  const [color, setColor] = useState<string>(COLORS[1]!);
  const [width, setWidth] = useState(3);
  const cur = useRef<Shape | null>(null);

  const render = () => {
    const ctx = ref.current?.getContext("2d"); if (!ctx) return;
    ctx.clearRect(0, 0, W, H);
    (pages[page] ?? []).forEach((s) => draw(ctx, s));
    if (cur.current) draw(ctx, cur.current);
  };
  useEffect(render, [pages, page]);

  const pt = (e: React.PointerEvent): [number, number] => { const r = ref.current!.getBoundingClientRect(); return [((e.clientX - r.left) / r.width) * W, ((e.clientY - r.top) / r.height) * H]; };
  const commit = (s: Shape) => { setPages((p) => p.map((x, i) => (i === page ? [...x, s] : x))); setRedo((r) => r.map((x, i) => (i === page ? [] : x))); };
  const down = (e: React.PointerEvent) => {
    if (!canDraw) return;
    if (tool === "text") { const t = prompt("Text to add"); if (t?.trim()) commit({ tool, color, width, pts: [pt(e)], text: t.trim().slice(0, 200) }); return; }
    ref.current!.setPointerCapture(e.pointerId);
    cur.current = { tool, color, width, pts: [pt(e)] };
  };
  const move = (e: React.PointerEvent) => {
    if (!cur.current) return;
    const p = pt(e);
    if (["rect", "ellipse", "line"].includes(cur.current.tool)) cur.current.pts = [cur.current.pts[0]!, p]; else cur.current.pts.push(p);
    render();
  };
  const up = () => { if (cur.current) { commit(cur.current); cur.current = null; } };
  const undo = () => { const s = pages[page] ?? []; const last = s[s.length - 1]; if (!last) return; setRedo((r) => r.map((x, i) => (i === page ? [...x, last] : x))); setPages((p) => p.map((x, i) => (i === page ? x.slice(0, -1) : x))); };
  const doRedo = () => { const r = redo[page] ?? []; const last = r[r.length - 1]; if (!last) return; setPages((p) => p.map((x, i) => (i === page ? [...x, last] : x))); setRedo((rr) => rr.map((x, i) => (i === page ? x.slice(0, -1) : x))); };
  const exportPng = () => {
    const c = document.createElement("canvas"); c.width = W; c.height = H; const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#1d2a24"; ctx.fillRect(0, 0, W, H); ctx.drawImage(ref.current!, 0, 0);
    const a = document.createElement("a"); a.download = `whiteboard-page-${page + 1}.png`; a.href = c.toDataURL("image/png"); a.click();
  };
  const tools: [Tool, typeof Pen, string][] = [["pen", Pen, "Pen"], ["highlighter", Highlighter, "Highlighter"], ["line", Minus, "Line"], ["rect", Square, "Rectangle"], ["ellipse", Circle, "Ellipse"], ["text", Type, "Text"], ["eraser", Eraser, "Eraser"]];
  return (
    <div className="flex size-full flex-col gap-2">
      <div role="toolbar" aria-label="Whiteboard tools" className="flex flex-wrap items-center gap-1 rounded-xl border bg-card p-1.5">
        {tools.map(([t, I, l]) => <Button key={t} size="icon" variant={tool === t ? "default" : "ghost"} className="size-8" aria-label={l} title={l} aria-pressed={tool === t} disabled={!canDraw} onClick={() => setTool(t)}><I /></Button>)}
        <span className="mx-1 h-6 w-px bg-border" />
        {COLORS.map((c) => <button key={c} aria-label={`Color ${c}`} aria-pressed={color === c} disabled={!canDraw} onClick={() => setColor(c)} className={`size-6 rounded-full border-2 ${color === c ? "border-foreground" : "border-transparent"}`} style={{ background: c }} />)}
        <label className="ml-1 flex items-center gap-1 text-xs text-muted-foreground">Size<input type="range" min={1} max={10} value={width} disabled={!canDraw} onChange={(e) => setWidth(+e.target.value)} className="w-20 accent-[var(--primary)]" /></label>
        <span className="mx-1 h-6 w-px bg-border" />
        <Button size="icon" variant="ghost" className="size-8" aria-label="Undo" onClick={undo} disabled={!canDraw || !pages[page]?.length}><Undo2 /></Button>
        <Button size="icon" variant="ghost" className="size-8" aria-label="Redo" onClick={doRedo} disabled={!canDraw || !redo[page]?.length}><Redo2 /></Button>
        <Button size="icon" variant="ghost" className="size-8" aria-label="Export PNG" onClick={exportPng}><Download /></Button>
        <div className="ml-auto flex items-center gap-1 text-sm">
          <Button size="icon" variant="ghost" className="size-8" aria-label="Previous page" disabled={page === 0} onClick={() => setPage(page - 1)}><ChevronLeft /></Button>
          <span aria-live="polite">{page + 1} / {pages.length}</span>
          <Button size="icon" variant="ghost" className="size-8" aria-label="Next page" disabled={page === pages.length - 1} onClick={() => setPage(page + 1)}><ChevronRight /></Button>
          <Button size="icon" variant="ghost" className="size-8" aria-label="Add page" disabled={!canDraw} onClick={() => { setPages([...pages, []]); setRedo([...redo, []]); setPage(pages.length); }}><Plus /></Button>
        </div>
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden rounded-xl border bg-tile chalk-grid">
        <canvas ref={ref} width={W} height={H} className={`size-full touch-none object-contain ${canDraw ? "cursor-crosshair" : ""}`} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerLeave={up} aria-label="Shared whiteboard" role="img" />
        {!canDraw && <p className="absolute left-3 top-3 flex items-center gap-1.5 rounded-full bg-card/90 px-3 py-1 text-xs"><Lock className="size-3" />View only — the host can let you draw</p>}
      </div>
    </div>
  );
}
