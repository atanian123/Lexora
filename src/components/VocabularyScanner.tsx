import { liveQuery } from "dexie";
import { ArrowRight, Camera, ClipboardPaste, FileText, ImagePlus, Languages, LoaderCircle, NotebookPen, Plus, RotateCcw, X } from "lucide-react";
import { type ChangeEvent, type ReactNode, type SubmitEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { cardDirections, localizedLanguageName } from "../lib/constants";
import { createInitialCardState, db } from "../lib/db";
import { createId, nowIso } from "../lib/ids";
import { fetchScanTranslation, fetchTranslationSuggestions } from "../lib/translation";
import { findDuplicateVocabularyRows, normalizeDuplicateText, scanEntryContent, splitTranslations, vocabularyIdentitiesMatch, vocabularyIdentity, wordDeckIds } from "../lib/vocabulary";
import type { NotebookScan, ScanMode, ScanRotation, ScannedWord } from "../lib/vocabularyScan";
import type { Deck, LearningSetup, WordEntry } from "../types";
import { AppSelect } from "./AppSelect";
import { FlagIcon } from "./ui";

interface ReviewRow extends ScannedWord {
  id: string;
}

function createReviewRows(words: ScannedWord[]): ReviewRow[] {
  return words.map((word) => ({ ...word, id: createId("scan") }));
}

function ScanChoice({ name, value, selected, onSelect, children }: {
  name: string;
  value: string;
  selected: boolean;
  onSelect: () => void;
  children: ReactNode;
}) {
  return (
    <label className="scan-choice">
      <input className="sr-only" type="radio" name={name} value={value} checked={selected} onChange={onSelect} />
      <span className="scan-choice-tile">{children}</span>
    </label>
  );
}

/**
 * The Scan photo panel of the Add words dialog. The dialog keeps it mounted while it is open,
 * so the photo, reviewed rows, mode and deck survive switching to the Type tab and back.
 */
export function VocabularyScanner({ setup, decks, defaultDeckId, translationLimitReached, onEditSaved, onRefresh, onSavingChange, onImported }: {
  setup: LearningSetup;
  translationLimitReached: boolean;
  onEditSaved: (word: WordEntry) => void;
  decks: Deck[];
  defaultDeckId: string;
  onRefresh: () => Promise<void>;
  onSavingChange?: (saving: boolean) => void;
  onImported: (count: number, duplicates: number) => void;
}) {
  const { t, i18n } = useTranslation();
  const optionsId = useId();
  const photoInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const scan = useRef<AbortController | null>(null);
  const notebookReviewRows = useRef<ReviewRow[] | null>(null);
  const [mode, setMode] = useState<ScanMode>("targetOnly");
  const [translationFirst, setTranslationFirst] = useState(false);
  const [deckId, setDeckId] = useState(defaultDeckId);
  const [rows, setRows] = useState<ReviewRow[] | null>(null);
  const [notebook, setNotebook] = useState<NotebookScan & { translationFirst: boolean }>();
  const [notebookRotation, setNotebookRotation] = useState<ScanRotation>(0);
  const [transcript, setTranscript] = useState<string>();
  const [transcriptDraft, setTranscriptDraft] = useState<string>();
  const [photo, setPhoto] = useState<File>();
  const [preview, setPreview] = useState<string>();
  const [reading, setReading] = useState<number | null>(null);
  const [translating, setTranslating] = useState<{ current: number; total: number }>();
  const [rowLookup, setRowLookup] = useState<{ id: string; error?: string }>();
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [saved, setSaved] = useState<WordEntry[]>([]);
  const translatingRow = rowLookup && !rowLookup.error ? rowLookup.id : undefined;
  const busy = reading !== null || translating !== undefined || saving || translatingRow !== undefined;
  const paired = mode === "paired" || mode === "handwritten";
  const destination = decks.some((deck) => deck.id === deckId) ? deckId : defaultDeckId;
  const targetName = localizedLanguageName(setup.targetLanguage, i18n.language);
  const baseName = localizedLanguageName(setup.baseLanguage, i18n.language);
  const notebookReadings = notebook ? [notebook, ...notebook.alternatives] : [];
  const notebookReading = notebookReadings.find(({ rotation }) => rotation === notebookRotation);

  useEffect(() => () => scan.current?.abort(), []);

  const hasRows = rows !== null;
  useEffect(() => {
    if (!hasRows) return;
    const library = liveQuery(() => db.words.where("learningSetupId").equals(setup.id).toArray()).subscribe({
      next: setSaved,
      error: () => setSaved([])
    });
    return () => library.unsubscribe();
  }, [hasRows, setup.id]);

  // Rows that will be skipped: already saved, or repeating an earlier row in this list.
  const savedEntries = useMemo(() => saved.map((word) => ({ ...vocabularyIdentity(word), word })), [saved]);
  const skipped = useMemo(() => findDuplicateVocabularyRows(rows ?? [], savedEntries), [rows, savedEntries]);
  const importable = (rows?.length ?? 0) - skipped.size;
  // Skipped rows are never imported, so a missing translation there doesn't block the import.
  const incomplete = rows?.some(
    (row, index) => !skipped.has(index) && (!row.targetText.trim() || splitTranslations(row.translations).length === 0)
  );

  useEffect(() => {
    onSavingChange?.(saving);
  }, [saving]);

  useEffect(() => {
    if (!photo) return;
    const url = URL.createObjectURL(photo);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [photo]);

  function readPhoto(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) void scanPhoto(file);
  }

  async function scanPhoto(file: File, rotation?: ScanRotation) {
    if (scan.current || saving) return;

    const controller = new AbortController();
    scan.current = controller;
    const { signal } = controller;
    const scanMode = rotation === undefined ? mode : "handwritten";
    const scanOrder = rotation === undefined ? translationFirst : notebook?.translationFirst ?? translationFirst;
    const scanPaired = scanMode === "paired" || scanMode === "handwritten";
    setReading(0);
    setMessage("");
    let translationStarted = false;
    try {
      const { recognizeVocabulary, parseScannedVocabulary, selectPassageLookups } = await import("../lib/vocabularyScan");
      signal.throwIfAborted();
      const languages = scanPaired ? [setup.targetLanguage, setup.baseLanguage] : [setup.targetLanguage];
      const text = await recognizeVocabulary(file, languages, signal, setReading, scanOrder, scanMode, rotation);
      const recognized = createReviewRows(parseScannedVocabulary(text, scanMode, scanOrder, setup));
      if (typeof text !== "string" && text.layout === "notebook") {
        setPhoto(file);
        const { text: recognizedText, rotation: angle, confidence, columns } = text;
        setNotebook((current) => rotation === undefined || !current ? { ...text, translationFirst: scanOrder } : {
          ...current,
          alternatives: [...current.alternatives, { rotation: angle, text: recognizedText, confidence, columns }],
          untried: current.untried.filter((option) => option !== angle)
        });
        setNotebookRotation(angle);
        showNotebookReview(recognizedText, recognized);
        return;
      }
      if (recognized.length === 0) {
        setMessage(t("scan.noText"));
        return;
      }
      setPhoto(file);
      setNotebook(undefined);
      setTranscript(undefined);
      setTranscriptDraft(undefined);
      setRows(recognized);

      if (!scanPaired) {
        translationStarted = true;
        let lookups = recognized;
        let missing = false;
        if (scanMode === "passage") {
          // The live review query may still be loading when OCR first produces rows.
          const existing = await db.words.where("learningSetupId").equals(setup.id).toArray();
          signal.throwIfAborted();
          const plan = selectPassageLookups(recognized, existing.map(vocabularyIdentity));
          lookups = plan.lookups;
          missing = plan.deferred;
        }
        setReading(null);
        const suggestions = new Map<string, string>();
        let limitReached = false;
        for (const [index, row] of lookups.entries()) {
          signal.throwIfAborted();
          setTranslating({ current: index + 1, total: lookups.length });
          const key = normalizeDuplicateText(row.targetText);
          let translation = suggestions.get(key);
          if (translation === undefined) {
            translation = "";
            if (!limitReached) {
              try {
                const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
                translation = await fetchScanTranslation(row.targetText, setup.targetLanguage, setup.baseLanguage, requestSignal);
              } catch (error) {
                signal.throwIfAborted();
                limitReached = error instanceof Error && error.message === "daily-limit";
              }
            }
            suggestions.set(key, translation);
          }
          missing ||= !translation;
          updateRow(row.id, { translations: translation });
        }
        if (limitReached) setMessage(t("status.limitReached"));
        else if (missing) setMessage(t("scan.translationIncomplete"));
      }
    } catch {
      if (!signal.aborted) {
        setMessage(t(translationStarted ? "scan.translationIncomplete" : "scan.readFailed"));
      }
    } finally {
      scan.current = null;
      if (!signal.aborted) {
        setReading(null);
        setTranslating(undefined);
        if (translationStarted) void onRefresh();
      }
    }
  }

  function showNotebookReview(text: string, recognized: ReviewRow[], notice = "") {
    const review = recognized.length ? recognized : null;
    notebookReviewRows.current = review;
    setRows(review);
    setTranscript(text);
    setTranscriptDraft(review ? undefined : text);
    setMessage(review ? notice : t(text.trim() ? "scan.notebookNoPairs" : "scan.noText"));
  }

  function pasteNotebookText() {
    // Rows from another scan, or an edited transcript, would be lost without a prompt.
    const hasEdits = rows !== notebookReviewRows.current ||
      (transcriptDraft !== undefined && transcriptDraft !== (notebookReading?.text ?? ""));
    if (hasEdits && !window.confirm(t("scan.discardScanEdits"))) return;
    notebookReviewRows.current = null;
    setNotebook(undefined);
    setPhoto(undefined);
    setRows(null);
    setTranscript("");
    setTranscriptDraft("");
    setMessage("");
  }

  async function rotateNotebook() {
    if (!notebook || !notebookReading || !photo || busy) return;
    const hasEdits = rows !== notebookReviewRows.current || (transcriptDraft ?? transcript) !== notebookReading.text;
    if (hasEdits && !window.confirm(t("scan.replaceTranscript"))) return;
    const { nextNotebookRotation, parseScannedVocabulary } = await import("../lib/vocabularyScan");
    const rotation = nextNotebookRotation(notebook, notebookRotation);
    const reading = notebookReadings.find((result) => result.rotation === rotation);
    if (!reading) {
      await scanPhoto(photo, rotation);
      return;
    }
    setNotebookRotation(rotation);
    const parsed = parseScannedVocabulary({ ...notebook, ...reading, columns: reading.columns },
      "handwritten", notebook.translationFirst, setup);
    showNotebookReview(reading.text, createReviewRows(parsed));
  }

  async function reviewNotebook() {
    if (transcriptDraft === undefined || busy) return;
    if (notebook && rows && transcriptDraft === transcript) {
      setTranscriptDraft(undefined);
      setMessage("");
      return;
    }
    const { isColumnPairedPaste, parseScannedVocabulary } = await import("../lib/vocabularyScan");
    const input = notebook && notebookReading
      ? { ...notebook, ...notebookReading, columns: notebookReading.columns, text: transcriptDraft }
      : transcriptDraft;
    const order = notebook?.translationFirst ?? translationFirst;
    const parsed = parseScannedVocabulary(input, "handwritten", order, setup);
    if (!parsed.length) {
      setMessage(t("scan.notebookNoPairs"));
      return;
    }
    if (rows !== notebookReviewRows.current && !window.confirm(t("scan.replaceReview"))) return;
    // Only pasted text falls back to column pairing, so a scanned notebook never shows this notice.
    const columnPaired = typeof input === "string" && isColumnPairedPaste(input, order);
    showNotebookReview(transcriptDraft, createReviewRows(parsed), columnPaired ? t("scan.pastedColumnsCheck") : "");
  }

  function updateRow(id: string, changes: Partial<ScannedWord>) {
    if (rowLookup?.id === id) setRowLookup(undefined);
    setRows((current) => current?.map((row) => row.id === id ? { ...row, ...changes } : row) ?? null);
  }

  async function translateRow(row: ReviewRow) {
    const text = scanEntryContent(row).targetText;
    if (!text || busy || scan.current || translationLimitReached) return;
    const controller = new AbortController();
    scan.current = controller;
    setRowLookup({ id: row.id });
    let error: string | undefined;
    try {
      // Request the corrected text directly, even if the automatic scan lookup found no exact match.
      const [suggestion] = await fetchTranslationSuggestions(text, setup.targetLanguage, setup.baseLanguage, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)])
      });
      if (controller.signal.aborted) return;
      if (suggestion && splitTranslations(suggestion.text).length) {
        updateRow(row.id, { translations: suggestion.text, translationClipped: false });
        if (message === t("scan.translationIncomplete")) setMessage("");
      } else {
        error = t("status.noSuggestions");
      }
    } catch (reason) {
      error = t(reason instanceof Error && reason.message === "daily-limit" ? "status.limitReached" :
        reason instanceof Error && reason.message === "offline" ? "status.offline" : "scan.translationFailed");
    } finally {
      scan.current = null;
      if (!controller.signal.aborted) {
        setRowLookup(error ? { id: row.id, error } : undefined);
        void onRefresh();
      }
    }
  }

  async function importRows(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!rows?.length || incomplete || !destination || busy) return;

    setSaving(true);
    setMessage("");
    let result: { count: number | null; saved: WordEntry[] };
    try {
      result = await db.transaction("rw", db.decks, db.words, db.cards, async () => {
        const deck = await db.decks.get(destination);
        if (!deck || deck.learningSetupId !== setup.id) throw new Error("Destination deck is no longer available.");

        const existing = await db.words.where("learningSetupId").equals(setup.id).toArray();
        const duplicates = findDuplicateVocabularyRows(rows, existing.map(vocabularyIdentity));
        const timestamp = nowIso();
        const additions: WordEntry[] = [];
        for (const [index, row] of rows.entries()) {
          if (duplicates.has(index)) continue;
          const content = scanEntryContent(row);
          // A row can become importable after its saved duplicate is deleted elsewhere.
          if (!content.targetText || !content.translations.length) return { count: null, saved: existing };
          additions.push({
            id: createId("word"),
            profileId: setup.profileId,
            learningSetupId: setup.id,
            deckId: deck.id,
            deckIds: [deck.id],
            ...content,
            createdAt: timestamp,
            updatedAt: timestamp
          });
        }
        if (additions.length > 0) {
          await db.words.bulkAdd(additions);
          await db.cards.bulkAdd(additions.flatMap((word) => cardDirections.map((direction) => createInitialCardState(word, direction, timestamp))));
        }
        return { count: additions.length, saved: existing };
      });
    } catch {
      setMessage(t("scan.saveFailed"));
      setSaving(false);
      return;
    }
    if (result.count === null) {
      setSaved(result.saved);
      setMessage(t("scan.translationIncomplete"));
      setSaving(false);
      return;
    }
    onImported(result.count, rows.length - result.count);
    await onRefresh();
  }

  return (
    <>
      <div className="grid gap-3">
        <div className="scan-options">
          <fieldset className="scan-option-group" disabled={busy}>
            <legend className="app-label text-sm font-semibold">{t("scan.content")}</legend>
            <div className="scan-option-list">
              <ScanChoice name={`${optionsId}-mode`} value="targetOnly" selected={mode === "targetOnly"} onSelect={() => setMode("targetOnly")}>
                <FlagIcon code={setup.targetLanguage} />
                <span>{t("scan.targetOnly", { language: targetName })}</span>
              </ScanChoice>
              <ScanChoice name={`${optionsId}-mode`} value="passage" selected={mode === "passage"} onSelect={() => setMode("passage")}>
                <FileText size={19} className="shrink-0" aria-hidden="true" />
                <span>{t("scan.passage")}</span>
              </ScanChoice>
              <ScanChoice name={`${optionsId}-mode`} value="paired" selected={mode === "paired"} onSelect={() => setMode("paired")}>
                <Languages size={19} className="shrink-0" aria-hidden="true" />
                <span>{t("scan.paired")}</span>
              </ScanChoice>
              <ScanChoice name={`${optionsId}-mode`} value="handwritten" selected={mode === "handwritten"} onSelect={() => setMode("handwritten")}>
                <NotebookPen size={19} className="shrink-0" aria-hidden="true" />
                <span>{t("scan.handwritten")}</span>
              </ScanChoice>
            </div>
          </fieldset>
          {paired ? (
            <fieldset className="scan-option-group" disabled={busy}>
              <legend className="app-label text-sm font-semibold">{t("scan.order")}</legend>
              <div className="scan-option-list">
                <ScanChoice name={`${optionsId}-order`} value={setup.targetLanguage} selected={!translationFirst} onSelect={() => setTranslationFirst(false)}>
                  <FlagIcon code={setup.targetLanguage} />
                  <span>{t("scan.languageFirst", { language: targetName })}</span>
                </ScanChoice>
                <ScanChoice name={`${optionsId}-order`} value={setup.baseLanguage} selected={translationFirst} onSelect={() => setTranslationFirst(true)}>
                  <FlagIcon code={setup.baseLanguage} />
                  <span>{t("scan.languageFirst", { language: baseName })}</span>
                </ScanChoice>
              </div>
            </fieldset>
          ) : null}
        </div>
        <p className="app-muted text-sm">{t({
          targetOnly: "scan.targetHint", passage: "scan.passageHint", paired: "scan.pairedHint", handwritten: "scan.handwrittenHint"
        }[mode])}</p>
        <input ref={photoInput} type="file" accept="image/*" hidden onChange={readPhoto} />
        <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden onChange={readPhoto} />
        <div className="flex flex-wrap gap-2">
          <button className="app-button app-button-secondary" type="button" disabled={busy} onClick={() => photoInput.current?.click()}>
            <ImagePlus size={17} /> {t("scan.choosePhoto")}
          </button>
          <button className="app-button app-button-secondary [@media(pointer:fine)]:hidden" type="button" disabled={busy} onClick={() => cameraInput.current?.click()}>
            <Camera size={17} /> {t("scan.takePhoto")}
          </button>
          {mode === "handwritten" ? (
            <button className="app-button app-button-secondary" type="button" disabled={busy || (!photo && transcriptDraft !== undefined)}
              onClick={pasteNotebookText}>
              <ClipboardPaste size={17} aria-hidden="true" /> {t("scan.pasteText")}
            </button>
          ) : null}
        </div>
        {mode === "handwritten" ? <p className="app-muted text-sm">{t("scan.handwrittenPasteHint")}</p> : null}
        <div className="app-muted empty:hidden text-sm" role="status">
          {reading !== null ? t("scan.reading", { progress: reading }) : null}
          {translating ? t("scan.translating", translating) : null}
          {message ? <p>{message}</p> : null}
        </div>
        {photo && preview ? (
          <details className="app-subpanel p-3">
            <summary className="app-heading cursor-pointer text-sm font-semibold">{t("scan.sourcePhoto")}</summary>
            <img className="mt-2 max-h-80 max-w-full object-contain" src={preview} alt={t("scan.sourcePhoto")} />
          </details>
        ) : null}
        {transcript !== undefined ? (
          <div className="grid gap-2">
            {notebookReading && notebookReading.confidence < 65 ? <p className="app-warning-text text-sm">{t("scan.notebookUnclear")}</p> : null}
            {transcriptDraft !== undefined ? (
              <>
                <label className="app-label grid gap-1 text-sm font-semibold">
                  {t("scan.transcript")}
                  <textarea className="app-input font-normal" rows={6} value={transcriptDraft} disabled={busy}
                    onChange={(event) => setTranscriptDraft(event.target.value)} />
                </label>
                {notebookReading?.columns ? <p className="app-muted text-sm">{t("scan.notebookColumnSeparator")}</p> : null}
              </>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              {transcriptDraft === undefined ? (
                <button type="button" className="text-button" disabled={busy} onClick={() => setTranscriptDraft(transcript)}>
                  {t("scan.editTranscript")}
                </button>
              ) : (
                <>
                  <button type="button" className="app-button app-button-primary" disabled={busy || !transcriptDraft.trim()}
                    onClick={() => void reviewNotebook()}>{t("scan.reviewPairs")}</button>
                  {rows ? (
                    <button type="button" className="app-button app-button-secondary" disabled={busy} onClick={() => {
                      setTranscriptDraft(undefined);
                      setMessage("");
                    }}>{t("common.cancel")}</button>
                  ) : null}
                </>
              )}
              {notebook && (notebook.alternatives.length > 0 || notebook.untried.length > 0) ? (
                <button className="app-button app-button-secondary" type="button" disabled={busy} onClick={() => void rotateNotebook()}>
                  <RotateCcw size={16} aria-hidden="true" /> {t("scan.rotatePhoto")}
                </button>
              ) : null}
            </div>
          </div>
        ) : null}
        {rows && transcriptDraft === undefined ? (
          <form className="scan-review" onSubmit={importRows} noValidate>
            <div className="scan-review-head">
              <h3 className="app-heading font-semibold">{t("scan.review")}</h3>
              <span className="scan-review-count">{rows.length}</span>
            </div>
            <p className="app-muted text-sm">{t("scan.reviewHint")}</p>
            <ol className="scan-list">
              {rows.map((row, index) => {
                const isSkipped = skipped.has(index);
                const identity = isSkipped ? vocabularyIdentity(row) : undefined;
                const matches = identity ? savedEntries.filter((entry) => vocabularyIdentitiesMatch(identity, entry)) : [];
                const missingTarget = !isSkipped && !row.targetText.trim();
                const missing = !isSkipped && splitTranslations(row.translations).length === 0;
                const targetClipped = !isSkipped && row.targetClipped;
                const translationClipped = !isSkipped && row.translationClipped;
                const cropNoteId = `${row.id}-crop`;
                const translateLabel = t("scan.translateRow", { number: index + 1 });
                return (
                  <li key={row.id} className={`scan-row ${isSkipped ? "scan-row-skipped" : ""}`}>
                    <span className="scan-row-number" aria-hidden="true">{index + 1}</span>
                    <div className="scan-row-fields">
                      <textarea
                        className={`scan-row-input scan-row-target ${missingTarget || targetClipped ? "scan-row-input-missing" : ""}`}
                        value={row.targetText}
                        rows={2}
                        disabled={busy}
                        lang={setup.targetLanguage}
                        placeholder={targetName}
                        aria-label={`${targetName} ${index + 1}`}
                        aria-invalid={missingTarget}
                        aria-describedby={targetClipped ? cropNoteId : undefined}
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        onChange={(event) => updateRow(row.id, { targetText: event.target.value, targetClipped: false })}
                      />
                      <div className="scan-row-translation">
                        <ArrowRight size={14} aria-hidden="true" />
                        <textarea
                          className={`scan-row-input ${missing || translationClipped ? "scan-row-input-missing" : ""}`}
                          value={row.translations}
                          rows={2}
                          disabled={busy}
                          lang={setup.baseLanguage}
                          placeholder={t("scan.needsTranslation")}
                          aria-label={`${baseName} ${index + 1}`}
                          aria-invalid={missing}
                          aria-describedby={translationClipped ? cropNoteId : undefined}
                          autoCapitalize="none"
                          autoCorrect="off"
                          spellCheck={false}
                          onChange={(event) => updateRow(row.id, { translations: event.target.value, translationClipped: false })}
                        />
                        <button
                          type="button"
                          className="scan-row-translate"
                          title={translationLimitReached ? t("status.limitReached") : translateLabel}
                          aria-label={translateLabel}
                          aria-busy={translatingRow === row.id}
                          disabled={busy || !row.targetText.trim() || translationLimitReached}
                          onClick={() => void translateRow(row)}
                        >
                          {translatingRow === row.id
                            ? <LoaderCircle size={16} className="motion-safe:animate-spin" aria-hidden="true" />
                            : <Languages size={16} aria-hidden="true" />}
                        </button>
                      </div>
                      {rowLookup?.id === row.id && rowLookup.error ? (
                        <span className="scan-row-note" role="status">{rowLookup.error}</span>
                      ) : null}
                      {targetClipped || translationClipped ? (
                        <span id={cropNoteId} className="scan-row-note">{t("scan.croppedText")}</span>
                      ) : null}
                      {row.notes !== undefined ? (
                        <label className="scan-row-annotation">
                          <span>{t("common.notes")}</span>
                          <textarea
                            className="scan-row-input"
                            rows={2}
                            value={row.notes}
                            disabled={busy}
                            aria-label={`${t("common.notes")} ${index + 1}`}
                            onChange={(event) => updateRow(row.id, { notes: event.target.value })}
                          />
                        </label>
                      ) : null}
                      {isSkipped ? <span className="scan-row-note">{t("scan.alreadySaved")}</span> : null}
                      {matches.map(({ word }) => (
                        <div key={word.id} className="app-subpanel grid min-w-0 gap-1 break-words p-2 text-sm">
                          <span lang={setup.baseLanguage}>{word.translations.join("; ")}</span>
                          {word.notes ? <span className="app-muted">{word.notes}</span> : null}
                          <span className="app-muted">{t("nav.decks")} · {decks.filter((deck) => wordDeckIds(word).includes(deck.id)).map((deck) => deck.name).join(", ")}</span>
                          <button type="button" className="text-button w-fit" disabled={busy} onClick={() => onEditSaved(word)}>
                            {t("library.updateExisting")}
                          </button>
                        </div>
                      ))}
                    </div>
                    <button
                      className="scan-row-remove"
                      type="button"
                      disabled={busy}
                      aria-label={t("scan.removeRow", { number: index + 1 })}
                      onClick={() => setRows((current) => current?.filter((item) => item.id !== row.id) ?? null)}
                    >
                      <X size={18} />
                    </button>
                  </li>
                );
              })}
            </ol>
            <button className="text-button w-fit" type="button" disabled={busy} onClick={() => setRows((current) => [...(current ?? []), { id: createId("scan"), targetText: "", translations: "" }])}>
              <Plus size={16} /> {t("scan.addRow")}
            </button>
            <div className="scan-import-bar">
              {incomplete && !busy ? (
                <p className="scan-import-warning text-sm" role="status">{t("scan.completeRows")}</p>
              ) : null}
              <AppSelect
                ariaLabel={t("common.deck")}
                value={destination}
                disabled={busy}
                options={decks.map((deck) => ({ value: deck.id, label: deck.name }))}
                onChange={setDeckId}
                placement="above"
                wrap
              />
              <button className="app-button app-button-primary scan-import-button" type="submit" disabled={busy || importable === 0 || incomplete || !destination}>
                {t(saving ? "scan.saving" : "scan.importWords")}
                {!saving ? <span className="scan-import-count">{importable}</span> : null}
              </button>
            </div>
          </form>
        ) : null}
      </div>
    </>
  );
}
