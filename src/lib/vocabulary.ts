import type { ScannedWord } from "./vocabularyScan";
import type { WordEntry } from "../types";
import { extractBracketNotes } from "./vocabularyNotes";

export function splitTranslations(value: string): string[] {
  return value
    .split(";")
    .map((translation) => translation.trim())
    .filter(Boolean);
}

export function scanEntryContent({ targetText, translations, notes }: ScannedWord) {
  const lineBreaks = /[^\S\n]*\n\s*/g;
  return {
    targetText: targetText.replace(lineBreaks, " ").trim(),
    translations: splitTranslations(translations.replace(lineBreaks, " ")),
    notes: notes?.trim() ?? ""
  };
}

export function normalizeDuplicateText(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLocaleLowerCase();
}

export function wordDeckIds(word: WordEntry): string[] {
  return Array.from(new Set([...(word.deckIds ?? []), word.deckId].filter(Boolean)));
}

// A picked clue describes the exact word and translation selection. Once
// the learner edits the note it belongs to them, even if they revise the word.
export function reviseMeaning<T extends { targetText: string; translations: string; notes: string; suggestedClue?: boolean }>(
  form: T, changes: { targetText?: string; translations?: string; notes?: string }
): T {
  const next = { ...form, ...changes };
  if (changes.notes !== undefined) next.suggestedClue = false;
  if (next.suggestedClue && (normalizeDuplicateText(next.targetText) !== normalizeDuplicateText(form.targetText) ||
    normalizeDuplicateText(next.translations) !== normalizeDuplicateText(form.translations))) {
    next.notes = "";
    next.suggestedClue = false;
  }
  return next;
}

export function existingWordDraft(word: WordEntry) {
  return { id: word.id, translations: word.translations.join("; "), deckId: "" };
}

// Add words can extend an entry. Removing translations or decks belongs to Edit.
export function vocabularyAdditions(word: WordEntry, translations: string, extraDeck: string) {
  const deckIds = wordDeckIds(word);
  const addDeck = extraDeck && !deckIds.includes(extraDeck);
  const known = new Set(word.translations.map(normalizeDuplicateText));
  const additions = splitTranslations(translations).filter((value) => {
    const key = normalizeDuplicateText(value);
    if (known.has(key)) return false;
    known.add(key);
    return true;
  });
  if (!addDeck && !additions.length) return;
  return {
    deckIds: addDeck ? [...deckIds, extraDeck] : deckIds,
    translations: [...word.translations, ...additions]
  };
}

interface VocabularyIdentitySource {
  targetText: string;
  translations?: string | readonly string[];
  notes?: string;
}

export interface VocabularyIdentity {
  term: string;
  notes: string;
}

// Keep the original spelling of clues from older scans for the practice prompt.
function meaningParts(word: VocabularyIdentitySource) {
  if (word.notes?.trim()) return { term: word.targetText, notes: word.notes.trim() };
  const target = extractBracketNotes(word.targetText);
  const translations = typeof word.translations === "string" ? word.translations : word.translations?.join("; ") ?? "";
  const notes = [...target.notes, ...extractBracketNotes(translations).notes];
  return { term: target.text, notes: [...new Set(notes.map(({ text }) => text))].join("; ") };
}

export function meaningNote(word: VocabularyIdentitySource) {
  return meaningParts(word).notes;
}

export function groupMeanings(words: readonly WordEntry[]) {
  const groups = new Map<string, WordEntry[]>();
  for (const word of words) {
    const key = vocabularyIdentity(word).term;
    const group = groups.get(key);
    if (group) group.push(word);
    else groups.set(key, [word]);
  }
  return groups;
}

export function needsMeaningNote(notes: string, others: readonly WordEntry[], repairing = false) {
  if (!others.length) return false;
  const key = normalizeSegment(notes);
  if (!key) return true;
  const used = new Set<string>();
  for (const other of others) {
    const clue = normalizeSegment(meaningNote(other));
    if (clue === key || (!repairing && (!clue || used.has(clue)))) return true;
    used.add(clue);
  }
  return false;
}

export function practiceMeaning(word: WordEntry, group: readonly WordEntry[]) {
  if (group.length < 2) return {};
  const clue = meaningNote(word);
  const key = normalizeSegment(clue);
  // Old libraries may have imported indistinguishable prompts. Never mark
  // an equally valid answer wrong while the learner is fixing their notes.
  const same = group.filter((entry) => !key || normalizeSegment(meaningNote(entry)) === key);
  return {
    clue,
    alternatives: same.length > 1 ? [...new Set(same.flatMap((entry) => entry.translations))] : undefined
  };
}

export function vocabularyIdentity(word: VocabularyIdentitySource): VocabularyIdentity {
  const { term, notes } = meaningParts(word);
  return { term: normalizeDuplicateText(term), notes: normalizeSegment(notes) };
}

export function vocabularyIdentitiesMatch(first: VocabularyIdentity, second: VocabularyIdentity): boolean {
  return first.term !== "" && first.term === second.term && (!first.notes || !second.notes || first.notes === second.notes);
}

export function findDuplicateVocabularyRows(rows: readonly VocabularyIdentitySource[], saved: readonly VocabularyIdentity[]): Set<number> {
  const seenByTerm = new Map<string, VocabularyIdentity[]>();
  function remember(identity: VocabularyIdentity) {
    const seen = seenByTerm.get(identity.term);
    if (seen) seen.push(identity);
    else seenByTerm.set(identity.term, [identity]);
  }
  for (const identity of saved) remember(identity);

  const duplicates = new Set<number>();
  for (const [index, row] of rows.entries()) {
    const identity = vocabularyIdentity(row);
    if (!identity.term) continue;
    const seen = seenByTerm.get(identity.term);
    if (seen?.some((entry) => vocabularyIdentitiesMatch(identity, entry))) duplicates.add(index);
    else remember(identity);
  }
  return duplicates;
}

export function normalizeSegment(value: string): string {
  return normalizeDuplicateText(value.normalize("NFKC").replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, ""));
}
