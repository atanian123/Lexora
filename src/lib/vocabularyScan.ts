import { createWorker, OEM, PSM, type Page, type Worker, type WorkerParams } from "tesseract.js";
import workerPath from "tesseract.js/dist/worker.min.js?url";

import type { LanguageCode, LearningSetup } from "../types";
import { findNotebookDashLayout, formatNotebookColumns, parseNotebookColumns, parseNotebookPairs, parsePastedNotebookColumns,
  readNotebookDashRows } from "./notebookScan";
import { cleanPassageImage, detectGridPaper, isolatePenInk } from "./scanImage";
import { slashParts, splitScannedVariants } from "./scannedVariants";
import { findDuplicateVocabularyRows, splitTranslations, type VocabularyIdentity } from "./vocabulary";
import { recognizeVocabularyCards } from "./vocabularyCards";
import { alignRecognizedVocabularyColumns, recognizeVocabularyColumns, type RecognizedPair } from "./vocabularyColumns";
import { extractBracketNotes, findBracketNotes } from "./vocabularyNotes";

const ocrLanguages: Record<LanguageCode, string> = {
  en: "eng",
  de: "deu",
  bg: "bul",
  fr: "fra",
  it: "ita",
  es: "spa",
  pt: "por",
  ru: "rus"
};

export type ScanMode = "targetOnly" | "passage" | "paired" | "handwritten";

export type ScanRotation = 0 | 90 | 180 | 270;

export interface NotebookReading {
  text: string;
  rotation: ScanRotation;
  confidence: number;
  columns?: boolean;
}

export interface NotebookScan extends NotebookReading {
  layout: "notebook";
  alternatives: NotebookReading[];
  untried: ScanRotation[];
}

interface NotebookRotationResult {
  angle: ScanRotation;
  score: number;
  confidence: number;
  pairs: number;
  text: string;
  alignedDashes?: boolean;
}

export interface ScannedWord {
  targetText: string;
  translations: string;
  notes?: string;
  targetClipped?: boolean;
  translationClipped?: boolean;
}

type RecognizedVocabulary = string | NotebookScan | {
  layout: "cards" | "phrases" | "columns";
  pairs: RecognizedPair[];
};

type PassageReading = Pick<Page, "text" | "confidence">;

export async function readPassageText(original: PassageReading, retry: () => Promise<PassageReading>) {
  const wordCount = original.text.match(/\p{L}+/gu)?.length ?? 0;
  if (original.confidence >= 60 && wordCount >= 5) return original.text;

  const cleaned = await retry();
  // A page of punctuation or halftone marks can have high confidence without containing any words.
  if (/\p{L}/u.test(cleaned.text) && (wordCount === 0 || cleaned.confidence > original.confidence)) return cleaned.text;
  return original.text;
}

export function selectPassageLookups<T extends ScannedWord>(rows: readonly T[], saved: readonly VocabularyIdentity[], cap = 50) {
  const duplicates = findDuplicateVocabularyRows(rows, saved);
  const pending = rows.filter((row, index) => row.targetText.trim() && !duplicates.has(index) && splitTranslations(row.translations).length === 0);
  const lookups = pending.slice(0, cap);
  return { lookups, deferred: pending.length > lookups.length };
}

export function notebookRotationOptions(width: number, height: number, rotation?: ScanRotation): ScanRotation[] {
  if (rotation !== undefined) return [rotation];
  return height > width ? [0, 270, 90] : [0, 180];
}

// Pasted text without separators can only be paired by splitting it into two equal columns.
export function isColumnPairedPaste(text: string, translationFirst: boolean) {
  return !parseNotebookPairs(text, translationFirst).length && parsePastedNotebookColumns(text, translationFirst).length > 0;
}

export function scoreNotebookReading(text: string, confidence: number, translationFirst: boolean) {
  if (!/\p{L}/u.test(text)) return -1;
  const tokens = text.trim().split(/\s+/u);
  const words = tokens.filter((token) => {
    const letters = token.replace(/^[\-–—,;.:?!()]+|[\-–—,;.:?!()]+$/gu, "").normalize("NFC").replace(/\p{M}/gu, "");
    return /^(?:\p{Script=Latin}{3,}|\p{Script=Cyrillic}{3,})$/u.test(letters) && !/^(.)\1+$/iu.test(letters);
  }).length;
  const visible = text.match(/\S/gu)?.length ?? 1;
  const symbols = text.match(/[^\p{L}\p{M}\s\-–—,;.:?!()]/gu)?.length ?? 0;
  const pairs = Math.min(parseNotebookPairs(text, translationFirst).length, 8);
  return pairs * 6 + 24 * words / tokens.length + 24 * (1 - symbols / visible) + confidence * 0.05;
}

export function chooseNotebookRotation<T extends NotebookRotationResult>(results: readonly T[]): T[] {
  const ranked = results.filter(({ score }) => score !== -1).sort((first, second) =>
    second.score - first.score || Number(second.pairs > 0) - Number(first.pairs > 0));
  if (ranked.length) {
    const withDashes = ranked.filter(({ alignedDashes }) => alignedDashes);
    const candidates = withDashes.length ? withDashes : ranked;
    const upright = candidates.find(({ angle }) => angle === 0);
    const preferred = upright && candidates[0].score - upright.score <= 2 ? upright : candidates[0];
    return [preferred, ...ranked.filter((result) => result !== preferred)];
  }
  const fallback = results.find(({ angle }) => angle === 0) ?? results[0];
  return fallback ? [fallback] : [];
}

export function nextNotebookRotation(notebook: NotebookScan, currentRotation: ScanRotation): ScanRotation {
  const ranked = [notebook, ...notebook.alternatives];
  const next = ranked[ranked.findIndex(({ rotation }) => rotation === currentRotation) + 1];
  return next?.rotation ?? notebook.untried[0] ?? notebook.rotation;
}

function rotatePhoto(photo: HTMLCanvasElement, rotation: ScanRotation) {
  const canvas = document.createElement("canvas");
  const sideways = rotation === 90 || rotation === 270;
  canvas.width = sideways ? photo.height : photo.width;
  canvas.height = sideways ? photo.width : photo.height;
  const painter = canvas.getContext("2d", { alpha: false });
  if (!painter) throw new Error("Could not rotate the photo.");
  painter.translate(canvas.width / 2, canvas.height / 2);
  painter.rotate(rotation * Math.PI / 180);
  painter.drawImage(photo, -photo.width / 2, -photo.height / 2);
  return canvas;
}

export async function recognizeVocabulary(
  file: File,
  languages: LanguageCode[],
  signal: AbortSignal,
  onProgress: (progress: number) => void,
  translationFirst = false,
  mode: ScanMode = languages.length > 1 ? "paired" : "targetOnly",
  rotation?: ScanRotation
): Promise<RecognizedVocabulary> {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  try {
    const scale = Math.min(1, 3000 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("Could not prepare the photo.");
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  } finally {
    bitmap.close();
  }

  signal.throwIfAborted();
  let worker: Worker | undefined;
  let finished = false;
  let timeout: number | undefined;
  let fail: (error: unknown) => void;
  const interrupted = new Promise<never>((_, reject) => { fail = reject; });
  const abort = () => fail(signal.reason);
  signal.addEventListener("abort", abort, { once: true });

  async function recognize(): Promise<RecognizedVocabulary> {
    const models = languages.map((language) => ocrLanguages[language]);
    const combinedModel = [...new Set(models)].join("+");
    const orderedModels = translationFirst ? [...models].reverse() : models;
    let activeModel: string | undefined;
    let pass = 0;
    let totalPasses = 1;
    let reportedProgress = 0;
    const parameters: Partial<WorkerParams> = { preserve_interword_spaces: "1" };

    async function recognizeWithModel(image: HTMLCanvasElement, model: string, blocks = false, mode = PSM.SINGLE_BLOCK, text = !blocks) {
      signal.throwIfAborted();
      timeout = window.setTimeout(() => fail(new Error("Text recognition timed out.")), 120_000);
      try {
        if (!worker) {
          const engine = await createWorker(model, OEM.LSTM_ONLY, {
            workerPath,
            workerBlobURL: false,
            logger: ({ status, progress }) => {
              if (finished || status !== "recognizing text") return;
              const percent = Math.min(99, Math.round((pass + progress) * 100 / totalPasses));
              if (percent > reportedProgress) {
                reportedProgress = percent;
                onProgress(percent);
              }
            },
            errorHandler: (error) => fail(error)
          });
          if (finished) {
            await engine.terminate();
            throw signal.reason ?? new Error("Text recognition stopped.");
          }
          worker = engine;
        } else if (model !== activeModel) {
          await worker.reinitialize(model);
        }
        activeModel = model;
        signal.throwIfAborted();
        await worker.setParameters({ ...parameters, tessedit_pageseg_mode: mode });
        const { data } = await worker.recognize(image, {}, { text, blocks });
        return data;
      } finally {
        window.clearTimeout(timeout);
      }
    }

    if (mode === "passage") {
      totalPasses = 2;
      const original = await recognizeWithModel(canvas, combinedModel, false, PSM.AUTO);
      return readPassageText(original, async () => {
        const context = canvas.getContext("2d");
        if (!context) return original;
        const { width, height, data } = cleanPassageImage(context.getImageData(0, 0, canvas.width, canvas.height));
        context.putImageData(new ImageData(data, width, height), 0, 0);
        pass = 1;
        return recognizeWithModel(canvas, combinedModel, false, PSM.AUTO);
      });
    }

    if (mode === "handwritten") {
      const source = canvas.getContext("2d");
      let gridSpacing = 0;
      if (source) {
        const image = source.getImageData(0, 0, canvas.width, canvas.height);
        const grid = detectGridPaper(image);
        if (grid) {
          gridSpacing = Math.min(grid.spacingX, grid.spacingY);
          const { data, width, height } = isolatePenInk(image);
          source.putImageData(new ImageData(data, width, height), 0, 0);
        }
      }
      const angles = notebookRotationOptions(canvas.width, canvas.height, rotation);
      const model = [...new Set(orderedModels)].join("+");
      const results: (NotebookRotationResult & { reading: NotebookReading })[] = [];
      totalPasses = angles.length;
      for (const [index, angle] of angles.entries()) {
        pass = index;
        const page = angle === 0 ? canvas : rotatePhoto(canvas, angle);
        try {
          const { text, confidence, blocks } = await recognizeWithModel(page, model, true, PSM.SINGLE_BLOCK, true);
          const pairs = parseNotebookPairs(text, translationFirst).length;
          const score = scoreNotebookReading(text, confidence, translationFirst);
          const tryColumns = score >= 0 && !pairs && orderedModels.length > 1;
          const context = (gridSpacing > 0 || tryColumns) && page.getContext("2d");
          const image = context ? context.getImageData(0, 0, page.width, page.height) : undefined;
          const dashes = gridSpacing && image ? findNotebookDashLayout(image, gridSpacing) : undefined;
          const dashRows = dashes ? readNotebookDashRows(dashes, blocks) : undefined;
          const columns = dashRows && dashRows.length >= pairs && dashRows.some(({ first, second }) => first || second)
            ? dashRows : tryColumns && image ? alignRecognizedVocabularyColumns(image, blocks) : undefined;
          const reading = { rotation: angle, confidence, text: columns ? formatNotebookColumns(columns) : text.trim(),
            ...(columns ? { columns: true } : {}) };
          results.push({ angle, score, confidence, pairs, text, reading, alignedDashes: Boolean(dashes) });
        } finally {
          if (page !== canvas) page.width = page.height = 0;
        }
      }
      const [best, ...alternatives] = chooseNotebookRotation(results);
      // Landscape scans skip both sideways angles. Offer those after cycling through the cached readings.
      const untried = angles.length === 2 ? [270, 90].map((step) => ((best.angle + step) % 360) as ScanRotation) : [];
      return { layout: "notebook", ...best.reading, alternatives: alternatives.map(({ reading }) => reading), untried };
    }

    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not read the photo.");
    const image = context.getImageData(0, 0, canvas.width, canvas.height);
    const paired = orderedModels.length > 1;
    const cards = await recognizeVocabularyCards(image, paired, (sheet, index) => {
      pass = index;
      totalPasses = paired ? 2 : 1;
      return recognizeWithModel(sheet, orderedModels[index], true);
    });
    if (cards) return cards;
    if (paired) {
      const isCyrillic = (model: string) => model === "bul" || model === "rus";
      const mixedColumn = isCyrillic(orderedModels[0]) === isCyrillic(orderedModels[1])
        ? undefined : isCyrillic(orderedModels[0]) ? 0 : 1;
      const columns = await recognizeVocabularyColumns(image, (sheet, role, columnPass, columnCount) => {
        pass = columnPass;
        totalPasses = columnCount;
        return recognizeWithModel(sheet, orderedModels[role], true);
      }, (sheet, role, mixed) => {
        const model = mixed ? `${orderedModels[role]}+${orderedModels[1 - role]}` : orderedModels[role];
        return recognizeWithModel(sheet, model, false, PSM.SINGLE_LINE);
      }, mixedColumn, translationFirst);
      if (columns) return { layout: "columns", pairs: columns };
    }
    pass = 0;
    totalPasses = 1;
    const data = await recognizeWithModel(canvas, combinedModel);
    return data.text;
  }

  try {
    const result = await Promise.race([recognize(), interrupted]);
    onProgress(100);
    return result;
  } finally {
    finished = true;
    window.clearTimeout(timeout);
    signal.removeEventListener("abort", abort);
    await worker?.terminate();
    canvas.width = canvas.height = 0;
  }
}

function joinWrappedNotes(text: string) {
  return findBracketNotes(text).reverse().reduce((joined, { start, end }) => {
    const lines = text.slice(start, end).split(/\r?\n/);
    // An OCR error can leave a bracket open until a numbered entry several lines later.
    if (lines.length !== 2 || /^\s*\d+[.)]/u.test(lines[1])) return joined;
    const note = `${lines[0].trimEnd()} ${lines[1].trimStart()}`;
    return joined.slice(0, start) + note + joined.slice(end);
  }, text);
}

type ScanLanguages = Pick<LearningSetup, "targetLanguage" | "baseLanguage">;

function scopedNotes(value: string, count: number) {
  const parts = slashParts(value);
  if (count < 2 || parts.length !== count || !parts.every((part) => /^[¿¡]?\p{L}/u.test(part))) return;
  return parts.map((part) => extractBracketNotes(part).notes);
}

// A translation model can substitute a local accent in a repeated name.
// Only reconcile matching, already accented names within the same pair.
function alignPhraseNames(first: string, second: string) {
  const accentKey = (word: string) => word.normalize("NFD").replace(/\p{M}/gu, "*");
  const names = new Map<string, string>();
  for (const match of first.matchAll(/(?<!\p{L})\p{Lu}\p{Ll}{2,}(?!\p{L})/gu)) {
    if (!/\p{L}/u.test(first.slice(0, match.index))) continue;
    const key = accentKey(match[0]);
    if (key.includes("*")) names.set(key, match[0]);
  }
  return second.replace(/\p{L}+/gu, (word) => names.get(accentKey(word)) ?? word);
}

export function parseScannedVocabulary(text: RecognizedVocabulary, mode: ScanMode, translationFirst: boolean, languages: ScanLanguages): ScannedWord[] {
  function buildWords(raw: ScannedWord, compactTranslations = false) {
    const first = extractBracketNotes(raw.targetText);
    const second = extractBracketNotes(raw.translations);
    const row = { ...raw, targetText: first.text, translations: second.text };
    if (compactTranslations) {
      // App word lists separate alternative translations with commas, so each one is its own answer.
      // Bracketed notes were removed above, and a comma before a digit is a decimal separator.
      const choices = second.text.split(/,(?!\d)/).map((choice) => choice.trim()).filter(Boolean);
      if (choices.length > 1) row.translations = choices.join("; ");
    }
    const variants = splitScannedVariants(row, languages.targetLanguage, languages.baseLanguage);
    const targetNotes = scopedNotes(raw.targetText, variants.length);
    const translationsSplit = variants.some(({ translations }) => translations !== row.translations);
    const translationNotes = translationsSplit ? scopedNotes(raw.translations, variants.length) : undefined;
    return variants.map((variant, index) => {
      const notes = [...new Set([...(targetNotes?.[index] ?? first.notes), ...(translationNotes?.[index] ?? second.notes)].map(({ text }) => text))];
      return notes.length ? { ...variant, notes: notes.join("; ") } : variant;
    });
  }

  if (mode === "handwritten") {
    const transcript = typeof text === "string" ? text : text.layout === "notebook" ? text.text : "";
    const parseNotebook = typeof text !== "string" && text.layout === "notebook" && text.columns ? parseNotebookColumns : parseNotebookPairs;
    const rows = parseNotebook(transcript, translationFirst);
    const pairs = rows.length || typeof text !== "string" ? rows : parsePastedNotebookColumns(transcript, translationFirst);
    return pairs.flatMap((row) => buildWords(row));
  }

  if (mode === "passage") {
    const passage = typeof text === "string" ? text : text.layout === "notebook" ? text.text : text.pairs.map(({ first }) => first).join("\n");
    const words = new Map<string, ScannedWord>();
    for (const [targetText] of passage.matchAll(/\p{L}[\p{L}\p{M}]*(?:['’\u2010\u2011-]\p{L}[\p{L}\p{M}]*)*/gu)) {
      const key = targetText.normalize("NFC").replace(/’/g, "'").replace(/[\u2010\u2011]/g, "-").toLocaleLowerCase(languages.targetLanguage);
      if (!words.has(key)) words.set(key, { targetText, translations: "" });
    }
    return [...words.values()];
  }

  if (typeof text !== "string") {
    if (text.layout === "notebook") return [];
    return text.pairs.flatMap(({ first, second, firstClipped, secondClipped }) => {
      if (mode === "targetOnly") return buildWords({ targetText: first, translations: "" });
      if (text.layout === "phrases") second = alignPhraseNames(first, second);
      const row: ScannedWord = translationFirst ? { targetText: second, translations: first } : { targetText: first, translations: second };
      if (translationFirst ? secondClipped : firstClipped) row.targetClipped = true;
      if (translationFirst ? firstClipped : secondClipped) row.translationClipped = true;
      return buildWords(row, text.layout === "cards");
    });
  }

  // OCR can introduce a line break inside a note, even when there is no bilingual layout to follow.
  const logicalText = mode === "targetOnly" ? joinWrappedNotes(text) : text;
  return logicalText.split(/\r?\n/).flatMap((rawLine) => {
    const line = rawLine.trim().replace(/^(?:[•●◦▪*-]|\d+[.)])\s+/, "");
    if (!/\p{L}/u.test(line)) return [];

    // Punctuation inside a workbook note does not separate the word from its translation.
    const searchLine = findBracketNotes(line).reduce((masked, { start, end }) =>
      masked.slice(0, start) + "_".repeat(end - start) + masked.slice(end), line);
    if (mode === "targetOnly") {
      let start = 0;
      const terms = [...searchLine.matchAll(/\t+| {3,}/g)].map((match) => {
        const term = line.slice(start, match.index);
        start = match.index + match[0].length;
        return term;
      });
      terms.push(line.slice(start));
      return terms.filter((term) => /\p{L}/u.test(term)).flatMap((term) => buildWords({ targetText: term.trim(), translations: "" }));
    }

    const separator = /\s*[:：=|—–]\s*|\s+-\s+/.exec(searchLine) ?? /\t+| {3,}/.exec(searchLine) ?? /;/.exec(searchLine);
    if (!separator) return buildWords({ targetText: line, translations: "" });

    const left = line.slice(0, separator.index).trim();
    const right = line.slice(separator.index + separator[0].length).trim();
    return buildWords(translationFirst ? { targetText: right, translations: left } : { targetText: left, translations: right });
  });
}
