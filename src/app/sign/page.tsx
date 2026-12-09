"use client";

import { useLanguage } from "@/context/LanguageContext";

import { SigningUsageNotice, useSigningUsage } from "@/components/SigningAllowanceNotice";

import Link from "next/link";
import { useRouter } from "next/navigation";
import PdfViewer from "@/components/PdfViewer";
import SignatureTools from "@/components/SignatureTools";
import DocumentInkLayer, { imageOfInk } from "@/components/DocumentInkLayer";
import { inkGroupId, repeatInkGroup, rotateInkGroup, setInkGroupWidth, type InkStroke } from "@/lib/documentInk";
import { PDFDocument } from "pdf-lib";
import { pagePlacement } from "@/lib/pdfPlacement";
import InkSelectionLayer from "@/components/InkSelectionLayer";
import { scaleText } from "@/lib/textLayout";
import { recordEdit, type EditHistory } from "@/lib/editHistory";
import type { DetectedField } from "@/lib/pdfFields";
import DocumentFillLayer, { type EditorTool, type TextElement } from "@/components/DocumentFillLayer";
import { useEffect, useRef, useState } from "react";
import { useSession } from "next-auth/react";
import { useUpload } from "@/context/UploadContext";
import Finalizer from "./Finalizer";

const INITIAL_SIGNATURE_SIZE = { width: 200, height: 80 };
const INITIAL_SIGNATURE_ROTATION = 0;
const INITIAL_SCALE = 1.2;
const MIN_SCALE = 0.25;
const MAX_SCALE = 3.0;
const SCALE_STEP = 0.1;
const ROTATION_STEP = 15;

type PdfSize = { width: number; height: number };
type Point = { x: number; y: number };

const TOOL_LABELS: Record<EditorTool, string> = {
  select: "Select / move",
  draw: "Draw on document",
  text: "Text",
  signature: "Signature",
  initials: "Initials",
  date: "Date",
  checkbox: "Checkbox",
};

function normalizeRotation(value: number): number {
  return ((value % 360) + 360) % 360;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

function todayValue(locale: string) {
  return new Intl.DateTimeFormat(locale, { year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

export default function SignPage() {
  const { t } = useLanguage();
  const { ready, file } = useUpload();
  if (!ready) return <p className="mx-auto max-w-5xl p-6">{t("Opening document…")}</p>;
  return <SigningEditor key={file ? `${file.name}-${file.size}-${file.lastModified}` : "empty"} />;
}

function SigningEditor() {
  const router = useRouter();
  const { t, locale } = useLanguage();
  const { file, draft, preserveDraft } = useUpload();
  const allowanceState = useSigningUsage();
  const { status } = useSession();
  const [pdfSize, setPdfSize] = useState<PdfSize | null>(null);
  const [pdfPageSizes, setPdfPageSizes] = useState<Record<number, PdfSize>>(draft?.pdfPageSizes ?? {});
  const [activeTool, setActiveTool] = useState<EditorTool>("select");
  const [sigDataUrl, setSigDataUrl] = useState<string | null>(draft?.sigDataUrl ?? null);
  const [signaturePixelWidth, setSignaturePixelWidth] = useState(0);
  const [signaturePage, setSignaturePage] = useState(draft?.signaturePage ?? 1);
  const [signaturePlaced, setSignaturePlaced] = useState(draft?.signaturePlaced ?? false);
  const [pos, setPos] = useState<Point>(draft?.pos ?? { x: 20, y: 20 });
  const [signatureSize, setSignatureSize] = useState(draft?.signatureSize ?? INITIAL_SIGNATURE_SIZE);
  const [signatureRotation, setSignatureRotation] = useState(draft?.signatureRotation ?? INITIAL_SIGNATURE_ROTATION);
  const [page, setPage] = useState(draft?.page ?? 1);
  const [numPages, setNumPages] = useState(1);
  const [scale, setScale] = useState(draft?.scale ?? INITIAL_SCALE);
  const [inkStrokes, setInkStrokes] = useState<InkStroke[]>(draft?.inkStrokes ?? []);
  const panRef = useRef<{ id: number; x: number; y: number; left: number; top: number } | null>(null);
  const [redoInk, setRedoInk] = useState<InkStroke[]>([]);
  const [inkColor, setInkColor] = useState("#111111");
  const [inkWidth, setInkWidth] = useState(2);
  const [drawing, setDrawing] = useState(false);
  const [pdfReady, setPdfReady] = useState(false);
  const [saveInkMessage, setSaveInkMessage] = useState<string | null>(null);
  const [savingInk, setSavingInk] = useState(false);
  const [signatureLibraryVersion, setSignatureLibraryVersion] = useState(0);
  const [signatureLibraryOpen, setSignatureLibraryOpen] = useState(false);
  const viewerContainerRef = useRef<HTMLDivElement | null>(null);
  const autoFitDone = useRef(Boolean(draft));
  const toolsRef = useRef<HTMLDetailsElement | null>(null);
  const editorRef = useRef<HTMLDivElement | null>(null);
  const controlsRef = useRef<HTMLDivElement | null>(null);
  const footerRef = useRef<HTMLDivElement | null>(null);
  const [panelMaxHeight, setPanelMaxHeight] = useState(48);
  useEffect(() => {
    const node = editorRef.current;
    if (!node) return;
    const measure = () => {
      if (controlsRef.current && footerRef.current) {
        setPanelMaxHeight(Math.max(48, footerRef.current.getBoundingClientRect().top - controlsRef.current.getBoundingClientRect().bottom - 8));
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    if (controlsRef.current) observer.observe(controlsRef.current);
    if (footerRef.current) observer.observe(footerRef.current);
    return () => observer.disconnect();
  }, [file]);
  const zoomScrollRef = useRef<{ left: number; top: number } | null>(null);
  const [textElements, setTextElements] = useState<TextElement[]>(draft?.textElements ?? []);
  const [detectedFields, setDetectedFields] = useState<DetectedField[]>([]);
  const [selectedInk, setSelectedInk] = useState<string | null>(null);
  const [placingInitials, setPlacingInitials] = useState(false);
  const [repeatUndo, setRepeatUndo] = useState<{ before: InkStroke[]; after: InkStroke[] } | null>(null);
  const inkGroupRef = useRef<string | null>(null);
  // History stores coordinates at the scale at which each edit was made.
  const snapshot = { textElements, inkStrokes, sigDataUrl, signaturePlaced, signaturePage, pos, signatureSize, signatureRotation, signaturePixelWidth, scale, page };
  type Snapshot = typeof snapshot;
  const [history, setHistory] = useState<EditHistory<Snapshot>>({ past: [], future: [] });
  const previous = useRef(snapshot);
  const restoring = useRef(false);
  const gesture = useRef<number | null>(null);
  const sequence = useRef(0);
  useEffect(() => {
    const start = () => { gesture.current = ++sequence.current; };
    const end = () => { gesture.current = null; };
    window.addEventListener("pointerdown", start, true);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    return () => { window.removeEventListener("pointerdown", start, true); window.removeEventListener("pointerup", end); window.removeEventListener("pointercancel", end); };
  }, []);
  useEffect(() => {
    const before = previous.current;
    previous.current = snapshot;
    if (restoring.current) { restoring.current = false; return; }
    // Zoom and navigation are not document edits.
    if (before.scale !== scale) return;
    if (before.textElements === textElements && before.inkStrokes === inkStrokes &&
        before.sigDataUrl === sigDataUrl && before.signaturePlaced === signaturePlaced &&
        before.signaturePage === signaturePage && before.pos === pos &&
        before.signatureSize === signatureSize && before.signatureRotation === signatureRotation) return;
    const group = gesture.current;
    setHistory((current) => recordEdit(current, before, group));
  });
  const restoreEdit = (entry: Snapshot) => {
    restoring.current = true;
    const ratio = scale / entry.scale;
    setTextElements(entry.textElements.map((item) => scaleText(item, ratio)));
    setInkStrokes(entry.inkStrokes);
    setSigDataUrl(entry.sigDataUrl);
    setSignaturePlaced(entry.signaturePlaced);
    setSignaturePage(entry.signaturePage);
    setPos({ x: entry.pos.x * ratio, y: entry.pos.y * ratio });
    setSignatureSize({ width: entry.signatureSize.width * ratio, height: entry.signatureSize.height * ratio });
    setSignatureRotation(entry.signatureRotation);
    setSignaturePixelWidth(entry.signaturePixelWidth);
    setSelectedInk(null);
    setRepeatUndo(null);
    setRedoInk([]);
    setSaveInkMessage(null);
    if (entry.page !== page) { setPdfReady(false); setPage(entry.page); }
  };
  const undoEdit = () => {
    const entry = history.past.at(-1);
    if (!entry || drawing || placingInitials || !pdfReady) return;
    restoreEdit(entry.value);
    setHistory({ past: history.past.slice(0, -1), future: [...history.future, snapshot] });
  };
  const redoEdit = () => {
    const entry = history.future.at(-1);
    if (!entry || drawing || placingInitials || !pdfReady) return;
    restoreEdit(entry);
    setHistory({ past: [...history.past, { value: snapshot, group: null }], future: history.future.slice(0, -1) });
  };
  const pageInkGroups = [...new Set(inkStrokes.filter((stroke) => stroke.page === page).map(inkGroupId))];
  const editableInkGroup = selectedInk && pageInkGroups.includes(selectedInk)
    ? selectedInk : null;
  const selectedInkWidth = inkStrokes.find((stroke) => stroke.page === page && inkGroupId(stroke) === editableInkGroup)?.width ?? inkWidth;
  const changeCompletedInkWidth = (width: number) => {
    if (!editableInkGroup) return;
    setInkStrokes((current) => setInkGroupWidth(current, editableInkGroup, page, width));
    setRedoInk([]);
  };
  const placeInitialsOnAllPages = async () => {
    if (!editableInkGroup || !file || placingInitials) return;
    const before = inkStrokes;
    setPlacingInitials(true);
    setSaveInkMessage(null);
    try {
      const pdf = await PDFDocument.load(await file.arrayBuffer());
      const pages = pdf.getPages().map((pdfPage) => {
        const { width, height } = pagePlacement(pdfPage);
        return { width, height };
      });
      const after = repeatInkGroup(before, editableInkGroup, page, pages);
      setInkStrokes((current) => current === before ? after : current);
      setRepeatUndo({ before, after });
      setRedoInk([]);
    } catch (error) {
      setSaveInkMessage(error instanceof Error ? error.message : "Could not place initials on all pages. Please try again.");
    } finally { setPlacingInitials(false); }
  };
  const deleteDrawnSignature = () => {
    if (!editableInkGroup) return;
    setInkStrokes((current) => current.filter((stroke) => stroke.page !== page || inkGroupId(stroke) !== editableInkGroup));
    setRedoInk([]);
    setSelectedInk(null);
    setSaveInkMessage(null);
  };
  const rotateDrawnSignature = (angle: number) => {
    if (!editableInkGroup || !pdfSize) return;
    const next = rotateInkGroup(inkStrokes, editableInkGroup, page, angle, { width: pdfSize.width / scale, height: pdfSize.height / scale });
    if (next === inkStrokes) { setSaveInkMessage("Make this signature smaller before rotating it so it fits on the page."); return; }
    setInkStrokes(next);
    setRedoInk([]);
    setSaveInkMessage(null);
  };
  const preserveForSignIn = async () => {
    if (!file) throw new Error("No document to preserve.");
    await preserveDraft({ sigDataUrl, signaturePage, signaturePlaced, pos, signatureSize, signatureRotation, page, scale, inkStrokes, textElements, pdfPageSizes });
  };
  const toggleSigning = () => {
    if (activeTool === "draw") { setActiveTool("select"); setSelectedInk(inkGroupRef.current); }
    else { inkGroupRef.current = crypto.randomUUID(); setSelectedInk(null); setActiveTool("draw"); }
    if (toolsRef.current) toolsRef.current.open = false;
    setSignatureLibraryOpen(false);
  };
  const placeDetectedField = (field: DetectedField) => {
    setTextElements((current) => [...current, { id: `field-${page}-${field.id}`, page, x: field.x, y: field.y, width: field.width, height: field.height, fontSize: field.fontSize ?? Math.min(11 * scale, field.height * 0.6), preferredFontSize: field.fontSize ?? 11 * scale, fontName: field.fontName ?? "Helvetica", autoFit: true, padding: 2 * scale, baseline: field.baseline, detectedFieldId: field.id, text: field.value ?? "", fieldName: field.fieldName }]);
    // Keep text placement available for the next field.
  };
  const isSignedIn = status === "authenticated";

  const handlePdfSize = (size: PdfSize) => {
    if (!autoFitDone.current && viewerContainerRef.current) {
      autoFitDone.current = true;
      const fitted = clamp((viewerContainerRef.current.clientWidth - 26) * scale / size.width, MIN_SCALE, INITIAL_SCALE);
      if (Math.abs(fitted - scale) > 0.01) { setScale(fitted); return; }
    }
    if (zoomScrollRef.current && viewerContainerRef.current) {
      viewerContainerRef.current.scrollLeft = zoomScrollRef.current.left;
      viewerContainerRef.current.scrollTop = zoomScrollRef.current.top;
      zoomScrollRef.current = null;
    }
    setPdfReady(true);
    setPdfSize(size);
    setPdfPageSizes((current) => ({ ...current, [page]: size }));
  };

  const changeScale = (value: number) => {
    const next = clamp(value, MIN_SCALE, MAX_SCALE);
    if (Math.abs(next - scale) < 0.001) return;
    setPdfReady(false);
    const ratio = next / scale;
    const viewer = viewerContainerRef.current;
    if (viewer) zoomScrollRef.current = { left: (viewer.scrollLeft + viewer.clientWidth / 2) * ratio - viewer.clientWidth / 2, top: (viewer.scrollTop + viewer.clientHeight / 2) * ratio - viewer.clientHeight / 2 };
    setPos((current) => ({ x: current.x * ratio, y: current.y * ratio }));
    setSignatureSize((current) => ({ width: current.width * ratio, height: current.height * ratio }));
    setTextElements((current) => current.map((item) => scaleText(item, ratio)));
    setPdfPageSizes((current) => Object.fromEntries(Object.entries(current).map(([key, size]) => [key, { width: size.width * ratio, height: size.height * ratio }])));
    setScale(next);
  };

  const handleScaleChange = (direction: "increase" | "decrease") => changeScale(scale + (direction === "increase" ? SCALE_STEP : -SCALE_STEP));
  const fitWidth = () => {
    if (pdfSize && viewerContainerRef.current) changeScale((viewerContainerRef.current.clientWidth - 26) * scale / pdfSize.width);
  };

  const undoInk = () => {
    const index = inkStrokes.findLastIndex((stroke) => stroke.page === page);
    if (index < 0) return;
    setRedoInk((current) => [...current, inkStrokes[index]!]);
    setInkStrokes((current) => current.filter((_, i) => i !== index));
  };
  const redoLastInk = () => {
    const index = redoInk.findLastIndex((stroke) => stroke.page === page);
    if (index < 0) return;
    setInkStrokes((current) => [...current, redoInk[index]!]);
    setRedoInk((current) => current.filter((_, i) => i !== index));
  };
  const saveDocumentInk = async () => {
    if (!editableInkGroup) return;
    setSavingInk(true); setSaveInkMessage(null);
    try {
      if (!isSignedIn) {
        await preserveForSignIn();
        router.push("/login?next=/sign");
        return;
      }
      const dataUrl = imageOfInk(inkStrokes.filter((stroke) => stroke.page === page && inkGroupId(stroke) === editableInkGroup));
      if (!dataUrl) throw new Error("Draw a signature on this page first.");
      const response = await fetch("/api/signatures", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ dataUrl, name: "Document signature", saveForFuture: true }) });
      if (response.status === 409) throw new Error("Your saved signatures are full. Remove one from Saved signatures and try again.");
      if (!response.ok) throw new Error("Could not save for next time. Your signature is still on this document.");
      setSaveInkMessage("Saved for next time.");
      setSignatureLibraryVersion((value) => value + 1);
    } catch (err) { setSaveInkMessage(err instanceof Error ? err.message : "Could not save signature."); }
    finally { setSavingInk(false); }
  };

  const handlePageChange = (direction: "next" | "prev") => {
    setActiveTool((tool) => tool === "text" ? "text" : "select");
    setPdfReady(false);
    setPage((currentPage) => {
      if (direction === "next") return Math.min(numPages, currentPage + 1);
      return Math.max(1, currentPage - 1);
    });
  };

  const addTextElement = (point: Point, tool: EditorTool) => {
    if (!pdfSize) return;

    const nearestField = [...detectedFields].sort((a, b) => Math.hypot(a.x - point.x, a.y - point.y) - Math.hypot(b.x - point.x, b.y - point.y))[0];
    const defaults = {
      text: "",
      width: Math.min(220, Math.max(80, pdfSize.width - 60)),
      height: 36,
      fontSize: nearestField?.fontSize ? nearestField.fontSize / scale : 11,
    };

    const config =
      tool === "date"
        ? { text: todayValue(locale), width: 130, height: 34, fontSize: 14 }
        : tool === "checkbox"
          ? { text: "X", width: 32, height: 32, fontSize: 18 }
          : tool === "initials"
            ? { text: "", width: 80, height: 34, fontSize: 16 }
            : defaults;

    const x = clamp(point.x - config.width * scale / 2, 0, Math.max(0, pdfSize.width - config.width * scale));
    const y = clamp(point.y - config.height * scale / 2, 0, Math.max(0, pdfSize.height - config.height * scale));

    setTextElements((current) => [
      ...current,
      {
        id: `${tool}-${Date.now()}`,
        page,
        x,
        y,
            width: config.width * scale,
            height: config.height * scale,
        text: config.text,
        fontSize: config.fontSize * scale,
        preferredFontSize: config.fontSize * scale,
        autoFit: tool !== "text",
        multiline: tool === "text",
        fontName: nearestField?.fontName ?? "Helvetica",
        padding: 2 * scale,
      },
    ]);
    if (tool === "initials") setActiveTool("text");
    else if (tool !== "text") setActiveTool("select");
  };

  const handleToolPlaced = (point: Point) => {
    if (!pdfSize) return;

    if (activeTool === "signature") {
      if (!sigDataUrl) return;
      setPos({
        x: clamp(point.x - signatureSize.width / 2, 0, pdfSize.width - signatureSize.width),
        y: clamp(point.y - signatureSize.height / 2, 0, pdfSize.height - signatureSize.height),
      });
      setSignaturePage(page);
      setSignaturePlaced(true);
      setActiveTool("select");
      return;
    }

    if (["text", "initials", "date", "checkbox"].includes(activeTool)) {
      addTextElement(point, activeTool);
    }
  };

  const handleSignature = (dataUrl: string) => {
    setSignatureLibraryOpen(false);
    if (toolsRef.current) toolsRef.current.open = false;
    setSigDataUrl(dataUrl);
    setSignaturePlaced(false);
    const image = new window.Image();
    image.onload = () => {
      setSignaturePixelWidth(image.naturalWidth);
      const ratio = image.naturalHeight / image.naturalWidth;
      const width = Math.min(200, 120 / ratio);
      setSignatureSize({ width, height: width * ratio });
    };
    image.src = dataUrl;
    setSignatureSize(INITIAL_SIGNATURE_SIZE);
    setSignatureRotation(INITIAL_SIGNATURE_ROTATION);
    setActiveTool("signature");
  };

  const clearSignature = () => {
    setSigDataUrl(null);
    setSignaturePixelWidth(0);
    setSignaturePlaced(false);
    setPos({ x: 20, y: 20 });
    setSignatureSize(INITIAL_SIGNATURE_SIZE);
    setSignatureRotation(INITIAL_SIGNATURE_ROTATION);
    setActiveTool("select");
  };

  const rotateSignature = (amount: number) => {
    setSignatureRotation((current) => normalizeRotation(current + amount));
  };

  const toolButtonClass = (tool: EditorTool) =>
    `rounded-md border px-3 py-1.5 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
      activeTool === tool
        ? "border-[color:var(--color-accent)] bg-[color:var(--color-accent)] text-white"
        : "border-foreground/20 hover:bg-foreground/5"
    }`;

  if (!file) {
    return (
      <div className="mx-auto max-w-3xl px-6 py-12">
        <div className="rounded-lg border border-foreground/15 p-6">
          <h1 className="text-2xl font-semibold">{t("No PDF selected")}</h1>
          <p className="mt-2 text-foreground/70">{t("Upload a PDF first. After selection, NovaQuill will open the editor immediately.")}</p>
          <Link
            href="/upload"
            className="mt-5 inline-flex items-center rounded-md bg-[color:var(--color-accent)] px-5 py-3 text-white transition hover:opacity-90"
          >{t("Upload PDF")}</Link>
        </div>
      </div>
    );
  }

  return (
    <div ref={editorRef} data-pdf-editor className="relative z-40 flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      <div className="mx-auto flex h-full min-h-0 w-full max-w-5xl flex-col px-3 py-3 sm:px-6">
      <div ref={controlsRef} className="relative z-40 shrink-0">
      <div className="mb-2 flex shrink-0 items-center justify-between gap-3">
        <h1 className="whitespace-nowrap text-base font-semibold">{t("Sign your PDF")}</h1>
        <SigningUsageNotice state={allowanceState} compact />
      </div>
      <div className="mb-2 rounded-lg border border-foreground/15 bg-background p-2 shadow-sm">
        <div role="toolbar" aria-label={t("Document tools")} className="flex flex-wrap items-center gap-2">
          <button type="button" disabled={drawing || !pdfReady} aria-pressed={activeTool === "draw"}
            onClick={toggleSigning}
            className={`${toolButtonClass("draw")} min-w-28`}>
            {activeTool === "draw" ? t("Done signing") : t("Sign")}
          </button>
          <button type="button" disabled={drawing || !pdfReady} aria-pressed={activeTool === "text"} className={toolButtonClass("text")} onClick={() => { setActiveTool("text"); setSignatureLibraryOpen(false); if (toolsRef.current) toolsRef.current.open = false; }}>{t("Type")}</button>
          <button type="button" disabled={drawing} aria-pressed={activeTool === "select"} className={toolButtonClass("select")} onClick={() => { setActiveTool("select"); setSignatureLibraryOpen(false); if (toolsRef.current) toolsRef.current.open = false; }}>{t("Scroll")}</button>
          <button type="button" onClick={undoEdit} disabled={drawing || placingInitials || !pdfReady || history.past.length === 0}
            aria-label={t("Undo")} className="rounded-md border px-3 py-2 text-sm disabled:opacity-40">{t("Undo")}</button>
          <button type="button" onClick={redoEdit} disabled={drawing || placingInitials || !pdfReady || history.future.length === 0} aria-label={t("Redo")} className="rounded-md border px-3 py-2 text-sm disabled:opacity-40">{t("Redo")}</button>
          {activeTool !== "draw" && <button type="button" onClick={() => { setSignatureLibraryOpen((open) => !open); if (toolsRef.current) toolsRef.current.open = false; }} disabled={drawing}
            aria-expanded={signatureLibraryOpen} aria-controls="signature-library" className="rounded-md border px-3 py-2 text-sm">{t("Saved signatures")}</button>}
          {activeTool === "draw" && inkStrokes.some((stroke) => stroke.page === page) && <button type="button" onClick={undoInk} disabled={drawing} className="px-2 py-2 text-sm underline">{t("Undo")}</button>}
      <details ref={toolsRef} onToggle={(event) => { if (event.currentTarget.open) setSignatureLibraryOpen(false); }}>
        <summary className="list-none cursor-pointer rounded-md border px-3 py-2 text-sm [&::-webkit-details-marker]:hidden">{t("More tools")}</summary>
        <div className="absolute inset-x-0 top-full z-50 mt-1 space-y-3 overflow-auto rounded-lg border border-foreground/15 bg-background p-3 shadow-lg" style={{ maxHeight: panelMaxHeight }}>
          <div className="flex flex-wrap gap-2">{(["select", "text", "initials", "date", "checkbox"] as EditorTool[]).map((tool) => <button key={tool} type="button" className={toolButtonClass(tool)} disabled={drawing} onClick={() => { setActiveTool(tool); if (toolsRef.current) toolsRef.current.open = false; }}>{tool === "select" ? t("Navigate") : t(TOOL_LABELS[tool])}</button>)}</div>
          <button type="button" className="rounded border px-3 py-2 text-sm" onClick={() => { setSignatureLibraryOpen(true); if (toolsRef.current) toolsRef.current.open = false; }}>{t("Saved, typed or uploaded signature")}</button>
          <details><summary className="cursor-pointer text-sm">{t("Pen options")}</summary><div className="mt-3 flex flex-wrap gap-4 text-sm">
            <label className="flex items-center gap-2">{t("Colour")}{" "}<input type="color" aria-label={t("Drawing colour")} value={inkColor} disabled={drawing} onChange={(e) => setInkColor(e.target.value)} /></label>
            <label className="flex items-center gap-2">{t("Pen width")}{" "}<input type="range" min="1" max="6" step="0.5" value={inkWidth} disabled={drawing} aria-label={t("Drawing pen width")} onChange={(e) => setInkWidth(Number(e.target.value))} /></label>
          </div></details>
          {inkStrokes.some((stroke) => stroke.page === page) && <div className="flex flex-wrap gap-2">
            <button type="button" onClick={undoInk} disabled={drawing} className="rounded border px-3 py-2 text-sm">{t("Undo stroke")}</button>
            <button type="button" onClick={() => { setInkStrokes((current) => current.filter((stroke) => stroke.page !== page)); setRedoInk([]); }} disabled={drawing} className="rounded border px-3 py-2 text-sm">{t("Delete all drawn signatures on this page")}</button>
          </div>}
          {redoInk.some((stroke) => stroke.page === page) && <button type="button" onClick={redoLastInk} disabled={drawing} className="rounded border px-3 py-2 text-sm">{t("Redo stroke")}</button>}
          {saveInkMessage && <p role="status" className="text-sm">{t(saveInkMessage)}</p>}
          {sigDataUrl && !signaturePlaced && <p className="text-sm">{t("Tap the document to place your chosen signature.")}</p>}
          {sigDataUrl && signaturePlaced && <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => rotateSignature(-ROTATION_STEP)} className="rounded border px-3 py-2 text-sm">{t("Rotate left")}</button>
            <button type="button" onClick={() => rotateSignature(ROTATION_STEP)} className="rounded border px-3 py-2 text-sm">{t("Rotate right")}</button>
            <button type="button" onClick={() => setActiveTool("signature")} className="rounded border px-3 py-2 text-sm">{t("Move signature")}</button>
            <button type="button" onClick={clearSignature} className="rounded border border-red-700 px-3 py-2 text-sm text-red-700 dark:text-red-400">{t("Delete signature")}</button>
          </div>}
          {sigDataUrl && signaturePixelWidth > 0 && signaturePixelWidth < signatureSize.width / scale * 2 && <p role="status" className="text-sm">{t("This image may look pixelated. Use a smaller size or a higher-resolution image.")}</p>}
          <Link href="/upload" className="inline-block text-sm underline">{t("Choose another PDF")}</Link>
        </div>
      </details>
          <div className="ml-auto flex items-center gap-1">
            <button type="button" onClick={() => handleScaleChange("decrease")} disabled={drawing} aria-label={t("Zoom out")} className="rounded border px-3 py-2">−</button>
            <button type="button" onClick={fitWidth} disabled={drawing || !pdfReady} aria-label={t("Fit page width")} title={t("Fit page width")} className="min-w-12 px-1 py-2 text-xs">{Math.round(scale * 100)}%</button>
            <button type="button" onClick={() => handleScaleChange("increase")} disabled={drawing} aria-label={t("Zoom in")} className="rounded border px-3 py-2">+</button>
          </div>
        </div>
        {activeTool === "select" && editableInkGroup && <div className="mt-2 flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-sm">{t("Line weight")}
            <input type="range" min="0.25" max={Math.max(6, selectedInkWidth)} step="0.25" value={selectedInkWidth}
              disabled={drawing || !pdfReady || placingInitials} aria-label={t("Completed signature line weight")}
              onChange={(event) => changeCompletedInkWidth(Number(event.target.value))} className="w-28" />
            <span className="min-w-12 tabular-nums">{Number(selectedInkWidth.toFixed(2))} pt</span>
          </label>
          <button type="button" onClick={() => void placeInitialsOnAllPages()} disabled={drawing || !pdfReady || placingInitials || numPages < 2}
            className="min-h-10 rounded-md border border-foreground/30 px-3 py-2 text-sm disabled:opacity-50">{placingInitials ? t("Placing initials…") : t("Place initials on all pages")}</button>
          <button type="button" onClick={() => rotateDrawnSignature(-ROTATION_STEP)} disabled={!editableInkGroup || drawing || !pdfReady}
            aria-label={t("Rotate signature left 15 degrees")} className="min-h-10 rounded-md border border-foreground/30 px-3 py-2 text-sm disabled:opacity-50">{t("↶ Rotate left")}</button>
          <button type="button" onClick={() => rotateDrawnSignature(ROTATION_STEP)} disabled={!editableInkGroup || drawing || !pdfReady}
            aria-label={t("Rotate signature right 15 degrees")} className="min-h-10 rounded-md border border-foreground/30 px-3 py-2 text-sm disabled:opacity-50">{t("↷ Rotate right")}</button>
          <button type="button" onClick={deleteDrawnSignature} disabled={!editableInkGroup || drawing}
            className="min-h-10 rounded-md border border-red-700 bg-background px-3 py-2 text-sm text-red-700 disabled:opacity-50 dark:text-red-400">{t("Delete signature")}</button>
          <button type="button" onClick={() => void saveDocumentInk()} disabled={savingInk || drawing || !editableInkGroup || status === "loading"}
            className="min-h-10 rounded-md border border-foreground/30 px-3 py-2 text-sm disabled:opacity-50">{savingInk ? t("Saving…") : isSignedIn ? t("Save signature for next time") : t("Sign in to save signature")}</button>
          {saveInkMessage && <span role="status" className="text-xs text-foreground/70">{t(saveInkMessage)}</span>}
        </div>}
        {repeatUndo && inkStrokes === repeatUndo.after && <div className="mt-2 flex flex-wrap items-center gap-2 text-sm" role="status">
          <span>{t("Initials placed on all pages.")}</span>
          <button type="button" onClick={() => { setInkStrokes(repeatUndo.before); setRepeatUndo(null); setRedoInk([]); }} className="underline">{t("Undo placement on all pages")}</button>
        </div>}
        <p data-editor-help className="mt-2 text-xs text-foreground/60" role="status">{activeTool === "draw" ? t("Draw your signature. ShapeAssist is automatic. Tap Done signing, then move, resize or freely rotate your signature.") : activeTool === "select" ? t("Scroll or pinch to navigate. Choose Type to fill a field or add text.") : activeTool === "text" ? t("Tap a highlighted field to fill it, or tap anywhere to add text.") : t("Tap the document to add {tool}.", { tool: t(TOOL_LABELS[activeTool]).toLowerCase() })}</p>
      <section hidden={!signatureLibraryOpen} id="signature-library" aria-label={t("Saved signatures")} className="absolute inset-x-0 top-full z-50 mt-1 overflow-auto rounded-lg border border-foreground/15 bg-background p-3 shadow-lg" style={{ maxHeight: panelMaxHeight }}>
        <p className="mb-3 text-sm text-foreground/70">{isSignedIn ? t("Saved signatures stay in your account for your next visit. Tap one, then tap the document to place it.") : t("Sign in to access your saved signatures. You can still type or upload a signature below.")}</p>
        {!isSignedIn && <button type="button" disabled={savingInk || status === "loading"} className="mb-3 rounded border px-3 py-2 text-sm" onClick={() => {
          setSavingInk(true);
          void preserveForSignIn().then(() => router.push("/login?next=/sign")).catch(() => setSaveInkMessage("Could not keep your document ready for sign-in. Please try again.")).finally(() => setSavingInk(false));
        }}>{t("Log in")}</button>}
        {saveInkMessage && <p role="status" className="mb-3 text-sm">{t(saveInkMessage)}</p>}
        <SignatureTools key={signatureLibraryVersion} onSignature={handleSignature} drawingEnabled={false} />
      </section>
      </div>
      <div aria-label={t("Document pages")} className="mb-2 flex shrink-0 items-center justify-center gap-4 text-sm">
        <button type="button" onClick={() => handlePageChange("prev")} disabled={drawing || page <= 1} aria-label={t("Previous page")} className="rounded border px-3 py-1 disabled:opacity-30">‹</button>
        <span>{t("Page")}{" "}{page}{" "}{t("of")}{" "}{numPages}</span>
        <button type="button" onClick={() => handlePageChange("next")} disabled={drawing || page >= numPages} aria-label={t("Next page")} className="rounded border px-3 py-1 disabled:opacity-30">›</button>
      </div>
      </div>
      <div ref={viewerContainerRef} aria-label={t("Scrollable PDF document")} className={`relative isolate z-0 min-h-0 flex-1 overflow-auto overscroll-contain rounded-md border p-3 ${activeTool === "select" ? "cursor-grab" : ""}`}
        style={{ touchAction: activeTool === "draw" ? "none" : "pan-x pan-y pinch-zoom" }}
        onClick={(event) => {
          if (activeTool === "select" && (event.target === event.currentTarget ||
            (event.target instanceof HTMLElement && event.target.dataset.navigationSurface === "true"))) setSelectedInk(null);
        }}
        onPointerDown={(event) => {
          if (activeTool !== "select" || event.pointerType !== "mouse" || event.button !== 0 || !(event.target instanceof HTMLElement) || event.target.dataset.navigationSurface !== "true") return;
          if (event.target.closest("[data-text-item]")) return;
          const node = event.currentTarget;
          panRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY, left: node.scrollLeft, top: node.scrollTop };
          node.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => { const pan = panRef.current; if (pan?.id !== event.pointerId) return; event.currentTarget.scrollLeft = pan.left - event.clientX + pan.x; event.currentTarget.scrollTop = pan.top - event.clientY + pan.y; }}
        onPointerUp={(event) => { if (panRef.current?.id === event.pointerId) { panRef.current = null; if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); } }}
        onPointerCancel={() => { panRef.current = null; }}>
        <div className="relative inline-block min-w-fit">
          <PdfViewer onFields={setDetectedFields} onSize={handlePdfSize} onMeta={({ numPages }) => setNumPages(numPages)} page={page} scale={scale} />
          {pdfSize && pdfReady && <DocumentFillLayer scale={scale} pdfSize={pdfSize} page={page} activeTool={activeTool === "draw" ? "select" : activeTool} signingActive={activeTool === "draw"}
            sigDataUrl={sigDataUrl} signaturePlaced={signaturePlaced && signaturePage === page} signaturePosition={pos} signatureSize={signatureSize} signatureRotation={signatureRotation}
            detectedFields={detectedFields} onFieldPlaced={placeDetectedField} textElements={textElements} onToolPlaced={handleToolPlaced} onSignaturePositionChange={setPos} onSignatureSizeChange={setSignatureSize} onSignatureRotationChange={setSignatureRotation} onTextElementsChange={setTextElements} onClearSignature={clearSignature} />}
          {pdfSize && pdfReady && <DocumentInkLayer size={pdfSize} scale={scale} page={page} enabled={activeTool === "draw"} strokes={inkStrokes} color={inkColor} penWidth={inkWidth}
            onStroke={(stroke) => { setInkStrokes((current) => [...current, { ...stroke, groupId: inkGroupRef.current ?? undefined }]); setRedoInk([]); setSaveInkMessage(null); }} onDrawingChange={setDrawing} />}
          {pdfSize && pdfReady && activeTool === "select" && <InkSelectionLayer strokes={inkStrokes} page={page} scale={scale} size={pdfSize} selected={selectedInk} onSelect={setSelectedInk} onChange={(next) => { setInkStrokes(next); setRedoInk([]); }} />}
        </div>
      </div>
      <div ref={footerRef} className="relative z-40 mt-2 shrink-0 border-t border-foreground/10 bg-background pt-3 pb-[env(safe-area-inset-bottom)]"><div className="mx-auto max-w-5xl">
        <Finalizer onBeforeSignIn={preserveForSignIn} resumePreview={Boolean(draft)} sigDataUrl={signaturePlaced ? sigDataUrl : null} page={signaturePage} x={pos.x} y={pos.y} width={signatureSize.width} height={signatureSize.height} rotation={signatureRotation}
          textElements={textElements} inkStrokes={inkStrokes} drawing={drawing || !pdfReady} pdfViewportSize={pdfPageSizes[signaturePage]} pdfViewportSizes={pdfPageSizes} />
      </div></div>
      </div>
    </div>
  );
}
