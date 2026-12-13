import { LoaderCircle, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { canSuggestClues, fetchMeaningClues } from "../lib/translation";
import { needsMeaningNote, splitTranslations } from "../lib/vocabulary";
import type { LearningSetup, WordEntry } from "../types";

interface ClueProps {
  setup: LearningSetup;
  term: string;
  translations: string;
  others: WordEntry[];
  onChoose: (clue: string) => void;
}

export function showCaptureNotes(form: { translations: string; notes: string }, required: boolean, opened: boolean, suggestionCount: number) {
  // A single selected sense can need a clue even before a second entry is saved.
  return required || opened || Boolean(form.notes) ||
    (canSuggestClues && suggestionCount > 1 && splitTranslations(form.translations).length === 1);
}

export function ClueSuggestion(props: ClueProps) {
  const { setup, term, translations } = props;
  if (!canSuggestClues || !term.trim() || !splitTranslations(translations).length) return null;
  // A new input immediately retires the old suggestion, including during debounce.
  return <Suggestion key={JSON.stringify([setup.id, term, translations])} {...props} />;
}

function Suggestion({ setup, term, translations, others, onChoose }: ClueProps) {
  const { t } = useTranslation();
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<string[]>();
  const { targetLanguage, baseLanguage } = setup;
  useEffect(() => {
    const request = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const clues = await fetchMeaningClues(term.trim(), splitTranslations(translations), targetLanguage, baseLanguage, request.signal);
        if (!request.signal.aborted) setResult(clues);
      } catch {
        if (!request.signal.aborted) setResult([]);
      }
    }, attempt ? 0 : 850);
    return () => {
      window.clearTimeout(timer);
      request.abort();
    };
  }, [term, translations, targetLanguage, baseLanguage, attempt]);

  if (result === undefined) return (
    <span role="status" className="app-muted flex items-center gap-2 text-sm">
      <LoaderCircle size={15} className="motion-safe:animate-spin" aria-hidden="true" />{t("library.suggestClue")}
    </span>
  );
  const clue = result.find((value) => !needsMeaningNote(value, others, true));
  return (
    <button className="suggestion-chip w-fit max-w-full text-left" type="button" onClick={() => {
      if (clue) onChoose(clue);
      else { setResult(undefined); setAttempt(attempt + 1); }
    }}>
      <Sparkles size={16} className="shrink-0" aria-hidden="true" />
      {clue ? <span lang={baseLanguage} className="wrap-anywhere">{clue}</span> : t("library.suggestClue")}
    </button>
  );
}
