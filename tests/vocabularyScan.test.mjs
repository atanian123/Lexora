import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createServer } from "vite";

const vite = await createServer({
  configFile: false,
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true, watch: null, hmr: false }
});
after(() => vite.close());

const { alignColumnPairs, alignColumns, alignRecognizedVocabularyColumns, estimateVocabularySkew, findColumnPairs, findColumns,
  findPrintedVocabularyPage, findVocabularyPage } =
  await vite.ssrLoadModule("/src/lib/vocabularyColumns.ts");
const { cleanPassageImage, detectGridPaper, isolatePenInk } = await vite.ssrLoadModule("/src/lib/scanImage.ts");
const { findVocabularyCards, recognizeVocabularyCards } = await vite.ssrLoadModule("/src/lib/vocabularyCards.ts");
const { chooseNotebookRotation, isColumnPairedPaste, nextNotebookRotation, notebookRotationOptions, parseScannedVocabulary, readPassageText, scoreNotebookReading, selectPassageLookups } =
  await vite.ssrLoadModule("/src/lib/vocabularyScan.ts");
const { findNotebookDashLayout, formatNotebookColumns, parsePastedNotebookColumns, readNotebookDashRows } = await vite.ssrLoadModule("/src/lib/notebookScan.ts");
const { existingWordDraft, findDuplicateVocabularyRows, groupMeanings, needsMeaningNote, practiceMeaning, reviseMeaning, scanEntryContent,
  vocabularyAdditions, vocabularyIdentitiesMatch, vocabularyIdentity, wordDeckIds } = await vite.ssrLoadModule("/src/lib/vocabulary.ts");
const { acceptedTranslationForms, evaluateAnswer } = await vite.ssrLoadModule("/src/lib/matching.ts");
const { closestAnswer, diffAnswer } = await vite.ssrLoadModule("/src/lib/answerDiff.ts");

test("separate meanings need distinct clues on both entries and keep separate accepted answers", () => {
  const bank = { targetText: "banco", translations: ["bank"], notes: "Money", deckId: "finance" };
  const bench = { targetText: " Banco ", translations: ["bench"], notes: "In a park", deckId: "outdoors" };
  assert.equal(needsMeaningNote("", []), false);
  for (const note of ["", "  ", " money! ", "..."]) assert.equal(needsMeaningNote(note, [bank]), true);
  assert.equal(needsMeaningNote(bench.notes, [{ ...bank, notes: "" }]), true);
  assert.equal(needsMeaningNote(bench.notes, [bank]), false);
  assert.equal(needsMeaningNote("", [bank], true), true);
  assert.equal(needsMeaningNote("Money", [bank], true), true);
  assert.equal(needsMeaningNote("Money", [{ ...bench, notes: "" }], true), false);
  const group = groupMeanings([bank, bench]).get("banco");
  assert.deepEqual(practiceMeaning(bank, [bank]), {});
  assert.equal(practiceMeaning(bank, group).clue, "Money");
  assert.equal(practiceMeaning(bench, group).clue, "In a park");
  assert.equal(practiceMeaning(bench, group).alternatives, undefined);
  assert.deepEqual(findDuplicateVocabularyRows([{ ...bank, notes: "money!" }, bench], [vocabularyIdentity(bank)]), new Set([0]));
});

test("old entries preserve inline clues and allow all answers for identical prompts", () => {
  const bank = { targetText: "banco", translations: ["bank"], notes: "" };
  const bench = { targetText: "banco", translations: ["bench"], notes: "" };
  assert.deepEqual(practiceMeaning(bank, [bank, bench]).alternatives, ["bank", "bench"]);
  const annotated = { ...bench, translations: ["bench (In a park)"] };
  assert.equal(practiceMeaning(annotated, [bank, annotated]).clue, "In a park");
});

test("changing a selected meaning retires generated clues but keeps learner edits", () => {
  const form = { targetText: "banco", translations: "Bank", notes: "Geld abheben", suggestedClue: true };
  assert.equal(reviseMeaning(form, { targetText: "carta" }).notes, "");
  assert.equal(reviseMeaning(form, { translations: "Sitzbank" }).notes, "");
  assert.equal(reviseMeaning(form, { translations: " Bank " }).notes, "Geld abheben");
  const manual = reviseMeaning(form, { notes: "Eine eigene Notiz" });
  assert.equal(reviseMeaning(manual, { translations: "Sitzbank" }).notes, manual.notes);
  assert.equal(form.notes, "Geld abheben");
});

test("existing-word drafts start with just the saved answers and no new deck", () => {
  const saved = { id: "seat", translations: ["Sitzbank"], deckId: "outdoors" };
  const draft = existingWordDraft(saved);
  assert.deepEqual(draft, { id: "seat", translations: "Sitzbank", deckId: "" });
  assert.equal(vocabularyAdditions(saved, draft.translations, draft.deckId), undefined);
});

test("extends a saved entry without replacing its answers, primary deck or earlier assignments", () => {
  const word = { deckId: "numbers", deckIds: ["basics", "numbers"], translations: ["fünf", "die Fünf"] };
  assert.deepEqual(vocabularyAdditions(word, " FÜNF ; die   fünf ; fünf Stück; FÜNF STÜCK ", "practice"), {
    deckIds: ["basics", "numbers", "practice"], translations: ["fünf", "die Fünf", "fünf Stück"]
  });
  assert.equal(vocabularyAdditions(word, "fünf", "basics"), undefined);
  assert.equal(vocabularyAdditions(word, " ; ", ""), undefined);
  assert.deepEqual(vocabularyAdditions(word, "fünf Stück", ""), {
    deckIds: ["basics", "numbers"], translations: ["fünf", "die Fünf", "fünf Stück"]
  });
  assert.deepEqual(word.translations, ["fünf", "die Fünf"]);
  assert.deepEqual(word.deckIds, ["basics", "numbers"]);
});

test("deck-only additions retain legacy primary assignments and all saved translations", () => {
  const word = { deckId: "numbers", translations: ["fünf"] };
  assert.deepEqual(wordDeckIds(word), ["numbers"]);
  assert.deepEqual(vocabularyAdditions(word, "", "basics"), { deckIds: ["numbers", "basics"], translations: ["fünf"] });
  assert.deepEqual(wordDeckIds({ ...word, deckIds: ["basics"] }), ["basics", "numbers"]);
});

test("exercise answers allow optional sentence punctuation in both directions", () => {
  assert.equal(evaluateAnswer("Qué tiempo hace hoy", ["¿Qué tiempo hace hoy?"]), "correct");
  assert.equal(evaluateAnswer("¡YA no está lloviendo!", ["Ya no está lloviendo"]), "correct");
  assert.equal(evaluateAnswer("  « Wie ist das Wetter heute ? » ", ["Anders.", "Wie ist das Wetter heute…"]), "correct");
  assert.equal(evaluateAnswer("Danke, ich bin erleichtert", ["Danke, ich bin erleichtert."]), "correct");
  assert.equal(evaluateAnswer("?!", ["¡a!", "…"]), "wrong");
  assert.equal(evaluateAnswer("Que tiempo hace hoy", ["¿Qué tiempo hace hoy?"]), "close");
  assert.equal(evaluateAnswer("Danke ich bin erleichtert", ["Danke, ich bin erleichtert."]), "close");
  assert.equal(evaluateAnswer("lami", ["l'ami."]), "close");
  assert.equal(evaluateAnswer("Hace frío", ["¿Hace calor?"]), "wrong");
  assert.equal(closestAnswer("hola", ["ola", "¡Hola!"]), "¡Hola!");
  assert.deepEqual(diffAnswer("ola", "¡Hola!").correct.filter((part) => part.differs), [{ text: "H", differs: true }]);
});
const languages = { targetLanguage: "es", baseLanguage: "bg" };

function lines(words, positions, x = 20) {
  return words.map((text, index) => ({ text, x, y: positions[index] }));
}

function parsedPairs(pairs, translationFirst = false, layout = "columns") {
  return parseScannedVocabulary({ layout, pairs }, "paired", translationFirst, languages);
}

function vocabularyScreenshot(light = false) {
  const width = 360;
  const height = 520;
  const data = new Uint8ClampedArray(width * height * 4);
  function block(left, top, right, bottom, color) {
    const pixel = [...color, 255];
    for (let y = top; y < bottom; y += 1) {
      for (let x = left; x < right; x += 1) data.set(pixel, (y * width + x) * 4);
    }
  }
  function divider(top) {
    block(16, top, 344, top + 2, light ? [228, 228, 228] : [61, 65, 69]);
  }
  function text(top, withTranslation = true, left = 76) {
    block(left, top, left + 84, top + 14, light ? [67, 67, 67] : [235, 240, 244]);
    if (withTranslation) block(left, top + 31, left + 57, top + 42, light ? [173, 173, 173] : [61, 65, 69]);
  }
  function icons(top) {
    block(32, top, 52, top + 20, [22, 160, 224]);
    block(317, top + 6, 327, top + 16, [217, 73, 75]);
  }
  block(0, 0, width, height, light ? [253, 253, 253] : [24, 24, 24]);
  return { width, height, data, block, divider, text, icons };
}

function phraseScreenshot() {
  const screenshot = vocabularyScreenshot(true);
  const { block } = screenshot;
  block(90, 10, 270, 24, [170, 170, 170]);
  function bubble(top, first, second) {
    const pale = [228, 228, 228];
    block(35, top - 15, 290, top - 13, pale);
    for (let i = 0; i < first + second; i += 1) {
      const y = top + i * 30;
      block(80, y, i % 2 ? 150 : 270, y + 14, i < first ? [69, 69, 69] : [175, 175, 175]);
      if (i < first) for (let x = 80; x < 260; x += 6) block(x, y + 18, x + 3, y + 20, pale);
    }
    const bottom = top + (first + second) * 30;
    block(35, bottom, 290, bottom + 2, pale);
  }
  bubble(60, 2, 2);
  bubble(220, 1, 2);
  bubble(350, 1, 1);
  return screenshot;
}

test("requires repeated speaker controls for light phrase bubbles", () => {
  const screenshot = phraseScreenshot();
  assert.equal(findVocabularyCards(screenshot), undefined);
  screenshot.block(48, 73, 70, 91, [22, 160, 224]);
  assert.equal(findVocabularyCards(screenshot), undefined);
});

test("joins wrapped phrase lines by position and preserves commas even after a missing OCR line", async (t) => {
  const screenshot = phraseScreenshot();
  for (const y of [73, 220, 350]) screenshot.block(48, y, 70, y + 18, [22, 160, 224]);
  const layout = findVocabularyCards(screenshot);
  assert.equal(layout.kind, "phrases");
  assert.ok(layout.ink[120 * screenshot.width + 80] > 200);
  assert.equal(layout.ink[78 * screenshot.width + 80], 0);

  const context = {
    createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    putImageData() {}
  };
  const original = globalThis.document;
  t.after(() => {
    if (original === undefined) delete globalThis.document;
    else globalThis.document = original;
  });
  globalThis.document = { createElement: () => ({ getContext: () => context }) };
  const sheets = [
    ["Necesito entregar este", "proyecto hoy.", "Estoy aliviada.", "Gracias, estoy aliviada."],
    ["Ich muss dieses Projekt heute", "abgeben.", null, "erleichtert.", "Danke, ich bin erleichtert."]
  ];
  const scan = await recognizeVocabularyCards(screenshot, true, (_, index) => {
    const lines = sheets[index].flatMap((text, i) => {
      const y0 = 10 + i * 24;
      return text ? [{ text, bbox: { y0, y1: y0 + 14 } }] : [];
    });
    return { blocks: [{ paragraphs: [{ lines }] }] };
  });
  assert.deepEqual(parseScannedVocabulary(scan, "paired", false, { targetLanguage: "es", baseLanguage: "de" }), [
    { targetText: "Necesito entregar este proyecto hoy.", translations: "Ich muss dieses Projekt heute abgeben." },
    { targetText: "Estoy aliviada.", translations: "erleichtert." },
    { targetText: "Gracias, estoy aliviada.", translations: "Danke, ich bin erleichtert." }
  ]);
});

test("reads dark vocabulary cards between uneven toolbar and navigation dividers", () => {
  const screenshot = vocabularyScreenshot();
  for (const y of [19, 48, 97, 185, 273, 361, 410]) screenshot.divider(y);
  screenshot.text(58, false, 33);
  screenshot.text(432);
  for (const y of [117, 205, 293, 381]) {
    screenshot.text(y, y < 381);
    screenshot.icons(y + 6);
  }
  const layout = findVocabularyCards(screenshot);
  assert.equal(layout.cardHeight, 88);
  assert.deepEqual(layout.cards.map((lines) => lines.map(({ top, left }) => [top, left])), [
    [[117, 76], [148, 76]],
    [[205, 76], [236, 76]],
    [[293, 76], [324, 76]],
    [[381, 76]]
  ]);
  assert.ok(layout.ink[150 * screenshot.width + 77] > 0);
  assert.equal(layout.ink[124 * screenshot.width + 34], 0);
  assert.equal(layout.ink[130 * screenshot.width + 320], 0);
});

test("retains complete edge cards on a tightly cropped screenshot", () => {
  const screenshot = vocabularyScreenshot();
  for (const y of [90, 178, 266]) screenshot.divider(y);
  for (const y of [20, 110, 198, 286]) screenshot.text(y);
  const layout = findVocabularyCards(screenshot);
  assert.deepEqual(layout.cards.map((lines) => lines.map(({ top }) => top)), [[20, 51], [110, 141], [198, 229], [286, 317]]);
});

test("separates light screenshot terms from muted translations and colored controls", () => {
  const screenshot = vocabularyScreenshot(true);
  for (const y of [10, 98, 186, 274, 362, 450]) screenshot.divider(y);
  for (const y of [33, 121, 209, 297, 385]) {
    screenshot.text(y);
    screenshot.icons(y + 8);
  }
  const layout = findVocabularyCards(screenshot);
  assert.deepEqual(layout?.cards.map((lines) => lines.map(({ top, left }) => [top, left])), [
    [[33, 76], [64, 76]], [[121, 76], [152, 76]], [[209, 76], [240, 76]],
    [[297, 76], [328, 76]], [[385, 76], [416, 76]]
  ]);
  assert.ok(layout.ink[65 * screenshot.width + 77] > 0);
  assert.equal(layout.ink[43 * screenshot.width + 34], 0);
  assert.equal(layout.ink[51 * screenshot.width + 320], 0);
});

test("ignores colorful footer buttons and isolated controls on light screens", () => {
  const screenshot = vocabularyScreenshot(true);
  for (const y of [10, 98, 186, 274, 362, 450]) screenshot.divider(y);
  for (const y of [33, 121, 209, 297, 385]) screenshot.text(y);
  screenshot.icons(475);
  assert.equal(findVocabularyCards(screenshot)?.cards.length, undefined);
  screenshot.icons(129);
  assert.equal(findVocabularyCards(screenshot)?.cards.length, undefined);
});

test("keeps adjacent aligned cards across a taller row", () => {
  const screenshot = vocabularyScreenshot();
  for (const y of [30, 118, 206, 326, 414, 502]) screenshot.divider(y);
  for (const y of [50, 138, 226, 346, 434]) screenshot.text(y);
  assert.deepEqual(findVocabularyCards(screenshot).cards.map((lines) => lines[0].top), [50, 138, 226, 346, 434]);
});

test("skips toolbar bands that happen to have the same height as the cards", () => {
  const screenshot = vocabularyScreenshot();
  for (const y of [30, 118, 206, 294, 382, 470]) screenshot.divider(y);
  screenshot.text(50, false);
  for (const y of [138, 226, 314]) screenshot.text(y);
  screenshot.text(402, false);
  assert.deepEqual(findVocabularyCards(screenshot).cards.map((lines) => lines[0].top), [138, 226, 314]);
});

test("ignores a label beneath the last vocabulary card when there is room for a second line", () => {
  const screenshot = vocabularyScreenshot();
  for (const y of [97, 185, 273, 361]) screenshot.divider(y);
  for (const y of [117, 205, 293]) screenshot.text(y);
  screenshot.text(381, false);
  assert.deepEqual(findVocabularyCards(screenshot).cards.map((lines) => lines[0].top), [117, 205, 293]);
});

test("rejects ruled light pages, irregular dividers, and lists without aligned pairs", () => {
  const light = vocabularyScreenshot(true);
  for (const y of [97, 185, 273, 361]) light.divider(y);
  for (const y of [117, 205, 293]) light.text(y);
  assert.equal(findVocabularyCards(light), undefined);

  const irregular = vocabularyScreenshot();
  for (const y of [97, 160, 242, 352]) irregular.divider(y);
  for (const y of [117, 180, 262]) irregular.text(y);
  assert.equal(findVocabularyCards(irregular), undefined);

  const unpaired = vocabularyScreenshot();
  for (const y of [97, 185, 273, 361]) unpaired.divider(y);
  for (const y of [117, 205, 293]) unpaired.text(y, y !== 205);
  assert.equal(findVocabularyCards(unpaired), undefined);
});

test("keeps accent reconciliation local to repeated names in the same phrase pair", () => {
  const pairs = [
    { first: "El señor Gómez habla.", second: "Herr Gömez spricht." },
    { first: "Voy a París.", second: "Ich fahre nach Paris." },
    { first: "Ella habla.", second: "Frau Gömez spricht." }
  ];
  assert.deepEqual(parsedPairs(pairs, false, "phrases").map((row) => row.translations),
    ["Herr Gómez spricht.", "Ich fahre nach Paris.", "Frau Gömez spricht."]);
  assert.equal(parsedPairs(pairs, true, "phrases")[0].targetText, "Herr Gómez spricht.");
  assert.equal(parsedPairs(pairs, false, "cards")[0].translations, "Herr Gömez spricht.");
});

test("imports card words with existing translation and language-order rules", () => {
  const setup = { targetLanguage: "es", baseLanguage: "de" };
  const scan = { layout: "cards", pairs: [
    { first: "más tarde", second: "später" }, { first: "agradezco", second: "danke, ich danke" }, { first: "carrera", second: "" }
  ] };
  assert.deepEqual(parseScannedVocabulary(scan, "paired", false, setup), [
    { targetText: "más tarde", translations: "später" },
    { targetText: "agradezco", translations: "danke; ich danke" },
    { targetText: "carrera", translations: "" }
  ]);
  assert.deepEqual(parseScannedVocabulary(scan, "paired", true, { targetLanguage: "de", baseLanguage: "es" })[0],
    { targetText: "später", translations: "más tarde" });
  assert.deepEqual(parseScannedVocabulary(scan, "targetOnly", false, setup),
    scan.pairs.map(({ first }) => ({ targetText: first, translations: "" })));
});

test("treats every comma in an app word card as a separate answer, outside notes and decimals", () => {
  const setup = { targetLanguage: "es", baseLanguage: "de" };
  const cards = (second) => parseScannedVocabulary({ layout: "cards", pairs: [{ first: "palabra", second }] }, "paired", false, setup)[0];
  assert.equal(cards("Wort, Begriff, sprachlicher Ausdruck").translations, "Wort; Begriff; sprachlicher Ausdruck");
  assert.equal(cards("ja,bitte").translations, "ja; bitte");
  assert.deepEqual(cards("Rad (das, Räder), Fahrrad"), { targetText: "palabra", translations: "Rad; Fahrrad", notes: "das, Räder" });
  assert.equal(cards("1,5 Liter").translations, "1,5 Liter");
  // Printed columns keep commas for review, because a translation there can be a phrase.
  assert.equal(parseScannedVocabulary({ layout: "columns", pairs: [{ first: "palabra", second: "Wort, Begriff" }] }, "paired", false, setup)[0].translations,
    "Wort, Begriff");
});

test("ignores facing-page ink at the frame edge when locating the two vocabulary columns", () => {
  const width = 600;
  const height = 300;
  const ink = new Uint8Array(width * height);
  for (let y = 20; y < 260; y += 28) {
    for (let row = y; row < y + 9; row += 1) {
      ink.fill(255, row * width + 40, row * width + 190);
      ink.fill(255, row * width + 290, row * width + 450);
    }
  }
  for (let y = 10; y < 34; y += 1) ink.fill(255, y * width + 562, (y + 1) * width);
  assert.deepEqual(findColumns(ink, width, height), [{ left: 29, right: 201 }, { left: 279, right: 461 }]);
});

test("recovers two columns above textured background and keeps a lower group of vocabulary", () => {
  const width = 600;
  const height = 800;
  const ink = new Uint8Array(width * height);
  function addVocabulary(top) {
    for (let y = top; y < top + 100; y += 22) {
      for (let row = y; row < y + 8; row += 1) {
        ink.fill(255, row * width + 40, row * width + 190);
        ink.fill(255, row * width + 290, row * width + 450);
      }
    }
  }
  addVocabulary(50);
  addVocabulary(400);
  addVocabulary(600);
  assert.equal(findVocabularyPage(ink, width, height).bottom, height);

  ink.fill(0, 600 * width);
  for (let y = 670; y < height; y += 1) {
    for (let x = (y * 13) % 31; x < width; x += 31) ink[y * width + x] = 255;
  }
  assert.deepEqual(findVocabularyPage(ink, width, height), {
    columns: [{ left: 29, right: 201 }, { left: 279, right: 461 }], bottom: 670
  });
});

const tableBands = [[30, 160], [220, 473], [505, 640], [697, 935]];
const firstTable = [{ left: 12, right: 178 }, { left: 202, right: 491 }];
const secondTable = [{ left: 487, right: 658 }, { left: 679, right: 953 }];

function tableInk(bands, width = 1000, height = 300, textBottom = height - 20) {
  const ink = new Uint8Array(width * height);
  for (let top = 20; top < textBottom; top += 26) {
    for (let y = top; y < top + 8; y += 1) {
      for (const [left, right] of bands) ink.fill(255, y * width + left, y * width + right);
    }
  }
  return ink;
}

test("finds two table pairs and clamps their crops at the intervening rule", () => {
  const ink = tableInk(tableBands);
  for (let y = 10; y < 275; y += 1) ink[y * 1000 + 489] = 255;
  ink.fill(255, 10 * 1000, 11 * 1000);
  const original = ink.slice();
  assert.deepEqual(findColumnPairs(ink, 1000, 300), [
    [firstTable[0], { left: 202, right: 489 }], [{ left: 490, right: 658 }, secondTable[1]]
  ]);
  assert.deepEqual(ink, original);
});

test("finds two adjacent table pairs without a separating rule", () => {
  const ink = tableInk(tableBands);
  assert.deepEqual(findColumnPairs(ink, 1000, 300), [firstTable, secondTable]);
  assert.equal(findColumns(ink, 1000, 300), undefined);
  assert.equal(findVocabularyPage(ink, 1000, 300, true), undefined);
});

const speckBands = [[60, 230], [290, 460], [540, 710], [770, 940]];
const speckPairs = [
  [{ left: 42, right: 248 }, { left: 272, right: 478 }],
  [{ left: 522, right: 728 }, { left: 752, right: 958 }]
];
const speckCropPairs = [
  [{ left: 42, right: 280 }, { left: 272, right: 530 }],
  [{ left: 522, right: 760 }, { left: 752, right: 1000 }]
];

test("ignores an intermittent one-pixel band in either table's gutter", () => {
  const ink = tableInk(speckBands, 1000, 400);
  for (let top = 20; top < 380; top += 52) {
    for (let row = top; row < top + 8; row += 1) {
      ink[row * 1000 + 260] = 255;
      ink[row * 1000 + 740] = 255;
    }
  }
  assert.deepEqual(findColumnPairs(ink, 1000, 400), speckPairs);
  assert.deepEqual(findPrintedVocabularyPage(ink, 1000, 400), {
    columns: speckCropPairs[0], pairs: speckCropPairs, top: 20, bottom: 380
  });
});

test("keeps persistent narrow rules and wide bands as barriers within a table", () => {
  const ink = tableInk(speckBands);
  for (let row = 20; row < 280; row += 1) ink[row * 1000 + 260] = 255;
  assert.equal(findPrintedVocabularyPage(ink, 1000, 300), undefined);
  assert.equal(findColumnPairs(ink, 1000, 300), undefined);

  const broad = tableInk(speckBands);
  for (let top = 20; top < 280; top += 52) {
    for (let row = top; row < top + 8; row += 1) broad.fill(255, row * 1000 + 255, row * 1000 + 265);
  }
  assert.equal(findPrintedVocabularyPage(broad, 1000, 300), undefined);
});

test("rejects pages with an odd number of text bands or a rule inside one pair", () => {
  assert.equal(findColumnPairs(tableInk(tableBands.slice(0, 3)), 1000, 300), undefined);
  const ink = tableInk(tableBands);
  for (let y = 10; y < 275; y += 1) ink[y * 1000 + 192] = 255;
  assert.equal(findColumnPairs(ink, 1000, 300), undefined);
});

test("keeps the existing bounds for a single table and returns up to three pairs", () => {
  const width = 600;
  const height = 300;
  const ink = tableInk([[40, 190], [290, 450]], width, height);
  const expected = [{ left: 29, right: 201 }, { left: 279, right: 461 }];
  assert.deepEqual(findColumnPairs(ink, width, height), [expected]);
  assert.deepEqual(findColumns(ink, width, height), expected);

  const bands = Array.from({ length: 6 }, (_, index) => [20 + index * 160, 105 + index * 160]);
  assert.equal(findColumnPairs(tableInk(bands), 1000, 300)?.length, 3);
  const tooMany = Array.from({ length: 8 }, (_, index) => [15 + index * 125, 90 + index * 125]);
  assert.equal(findColumnPairs(tableInk(tooMany), 1000, 300), undefined);
});

test("ignores a facing-page sliver alongside two complete tables", () => {
  const bands = [...tableBands.slice(0, 3), [697, 850]];
  const ink = tableInk(bands);
  for (let y = 20; y < 32; y += 1) ink.fill(255, y * 1000 + 920, (y + 1) * 1000);
  assert.deepEqual(findColumnPairs(ink, 1000, 300), [firstTable, [secondTable[0], { left: 679, right: 868 }]]);
});

test("recovers two tables above a textured strip at the bottom of a photo", () => {
  const width = 1000;
  const height = 640;
  const bottom = 490;
  const ink = tableInk(tableBands, width, height, 390);
  for (let y = bottom; y < height; y += 1) {
    for (let x = (y * 13) % 31; x < width; x += 31) ink[y * width + x] = 255;
  }
  assert.deepEqual(findVocabularyPage(ink, width, height), { columns: firstTable, pairs: [firstTable, secondTable], bottom });
});

const printedWidth = 1000;
const printedHeight = 1000;
const printedBounds = [
  [{ left: 62, right: 320 }, { left: 312, right: 547 }],
  [{ left: 539, right: 775 }, { left: 767, right: 1000 }]
];

function printedTablesOnCloth() {
  const width = printedWidth;
  const height = printedHeight;
  const ink = tableInk([[80, 270], [330, 487], [557, 730], [785, 948]], width, height, 690);
  ink.fill(0, 0, 150 * width);
  for (let y = 110; y < 140; y += 1) ink.fill(255, y * width + 65, y * width + 960);
  for (let y = 140; y < 148; y += 1) ink.fill(255, y * width + 89, y * width + 200);
  for (let y = 0; y < height; y += 1) {
    if (y >= height * 0.08 && y < height * 0.75) continue;
    for (let x = 0; x < width; x += 1) {
      if ((x * 31 + y * 17) % 13 < 5) ink[y * width + x] = 255;
    }
  }
  return ink;
}

function shearPrintedInk(ink, angle) {
  const adjusted = new Uint8Array(ink.length);
  for (let y = 0; y < printedHeight; y += 1) {
    const shift = Math.round(y * Math.tan(angle * Math.PI / 180));
    for (let x = Math.max(0, -shift); x < printedWidth - Math.max(0, shift); x += 1) {
      adjusted[y * printedWidth + x + shift] = ink[y * printedWidth + x];
    }
  }
  return adjusted;
}

test("finds two printed tables between top and bottom cloth and below the header band", () => {
  const ink = printedTablesOnCloth();
  assert.equal(estimateVocabularySkew(ink, printedWidth, printedHeight), 0);
  assert.deepEqual(findPrintedVocabularyPage(ink, printedWidth, printedHeight), {
    columns: printedBounds[0], pairs: printedBounds, top: 150, bottom: 700
  });
});

function printedTablesOnSparseCloth(header) {
  const ink = tableInk(speckBands, 1000, 1000, 780);
  ink.fill(0, 0, 150 * 1000);
  for (let y = 0; y < 1000; y += 10) {
    if (y >= 80 && y < 800) continue;
    const band = Math.floor(y / 50);
    for (let x = 0; x < 1000; x += 1) {
      if ((x + band * 3) % 10 < 5) ink[y * 1000 + x] = 255;
    }
  }
  if (header) {
    for (let y = 104; y < 140; y += 1) ink.fill(255, y * 1000 + 60, y * 1000 + 940);
    // Remaining ink from the title after horizontal-rule removal.
    for (let y = 140; y < 148; y += 1) ink.fill(255, y * 1000 + 80, y * 1000 + 190);
  }
  return ink;
}

test("excludes sparse cloth above and below both tables even if it passes the strip density check", () => {
  assert.deepEqual(findPrintedVocabularyPage(printedTablesOnSparseCloth(false), 1000, 1000), {
    columns: speckCropPairs[0], pairs: speckCropPairs, top: 150, bottom: 800
  });
});

test("excludes the header band and its remaining title ink above a page with sparse cloth", () => {
  assert.deepEqual(findPrintedVocabularyPage(printedTablesOnSparseCloth(true), 1000, 1000), {
    columns: speckCropPairs[0], pairs: speckCropPairs, top: 150, bottom: 800
  });
});

test("detects a three-degree column tilt and recovers both pairs after straightening", () => {
  const tilted = shearPrintedInk(printedTablesOnCloth(), 3);
  const angle = estimateVocabularySkew(tilted, printedWidth, printedHeight);
  assert.ok(Math.abs(angle - 3) <= 0.5, `detected ${angle}°`);
  const straightened = shearPrintedInk(tilted, -angle);
  assert.deepEqual(findPrintedVocabularyPage(straightened, printedWidth, printedHeight)?.pairs, printedBounds);
});

test("drops dense facing-page slivers from both edges before pairing printed columns", () => {
  const ink = tableInk([[0, 105], [180, 420], [520, 780], [910, 1000]]);
  const expected = [{ left: 162, right: 438 }, { left: 502, right: 798 }];
  assert.equal(estimateVocabularySkew(ink, 1000, 300), 0);
  assert.deepEqual(findPrintedVocabularyPage(ink, 1000, 300)?.pairs, [[{ left: 162, right: 510 }, { left: 502, right: 900 }]]);
  assert.deepEqual(findColumnPairs(ink, 1000, 300), [expected]);
  assert.deepEqual(findVocabularyPage(ink, 1000, 300)?.columns, expected);
});

test("retains a shorter vocabulary column when its width matches the same role in the other table", () => {
  const ink = tableInk([[60, 150], [260, 435], [510, 605], [700, 885]]);
  assert.deepEqual(findPrintedVocabularyPage(ink, 1000, 300)?.pairs, [
    [{ left: 42, right: 250 }, { left: 242, right: 500 }],
    [{ left: 492, right: 690 }, { left: 682, right: 1000 }]
  ]);
});

test("includes rare long ends without reading into the next column or the table rule", () => {
  const width = 1000;
  const height = 600;
  const bands = [[70, 185], [300, 415], [550, 660], [785, 890]];
  const longEnds = [288, 515, 773, 979];
  const ink = tableInk(bands, width, height);
  for (let y = 10; y < 580; y += 1) ink[y * width + 528] = 255;
  for (const start of [176, 332]) {
    for (let y = start; y < start + 8; y += 1) {
      for (const [index, [left]] of bands.entries()) ink.fill(255, y * width + left, y * width + longEnds[index]);
    }
  }
  const page = findPrintedVocabularyPage(ink, width, height);
  assert.deepEqual(page?.pairs, [
    [{ left: 52, right: 290 }, { left: 282, right: 518 }],
    [{ left: 532, right: 775 }, { left: 767, right: 1000 }]
  ]);
  assert.ok(page.pairs.flat().every(({ right }, index) => right >= longEnds[index]));
});

test("recovers the first and last two lines from strips that also contain header or cloth", () => {
  const width = 1000;
  const height = 1000;
  const ink = new Uint8Array(width * height);
  const line = (start) => {
    for (let y = start; y < start + 5; y += 1) {
      for (const [left, right] of speckBands) ink.fill(255, y * width + left, y * width + right);
    }
  };
  for (let y = 150; y < 800; y += 15) line(y);
  for (const y of [130, 140, 804, 816]) line(y);
  for (let y = 104; y < 115; y += 1) ink.fill(255, y * width + 20, y * width + 980);
  for (let x = 0; x < width; x += 2) ink[122 * width + x] = 255;
  for (let y = 126; y < 825; y += 1) ink[y * width + 500] = 255;
  for (let y = 826; y < 900; y += 5) {
    for (let x = y % 2; x < width; x += 2) ink[y * width + x] = 255;
  }
  const page = findPrintedVocabularyPage(ink, width, height);
  assert.deepEqual({ top: page?.top, bottom: page?.bottom }, { top: 130, bottom: 825 });
  assert.deepEqual(page.pairs, [
    [speckCropPairs[0][0], { left: 272, right: 490 }],
    speckCropPairs[1]
  ]);
});

const trimBands = [[60, 185], [310, 450], [540, 660], [785, 925]];
const trimLongBands = [[60, 256], trimBands[1], [540, 731], trimBands[3]];
const trimPairs = [
  [{ left: 42, right: 300 }, { left: 292, right: 530 }],
  [{ left: 522, right: 775 }, { left: 767, right: 1000 }]
];

function drawTrimLine(ink, top, bands = trimBands) {
  for (let y = top; y < top + 4; y += 1) {
    for (const [left, right] of bands) ink.fill(255, y * printedWidth + left, y * printedWidth + right);
  }
}

function trimTestPage() {
  const ink = new Uint8Array(printedWidth * printedHeight);
  for (let top = 150; top < 750; top += 15) drawTrimLine(ink, top);
  return ink;
}

test("keeps the final three long lines while excluding sparse cloth below both tables", () => {
  const ink = trimTestPage();
  // The longer lines reach 60% into the voted gutters, which start at x=203 and x=678.
  for (const top of [754, 769, 784]) drawTrimLine(ink, top, trimLongBands);
  for (let y = 810; y < printedHeight; y += 10) {
    for (let x = 0; x < printedWidth; x += 2) ink[y * printedWidth + x] = 255;
  }
  assert.deepEqual(findPrintedVocabularyPage(ink, printedWidth, printedHeight), {
    columns: trimPairs[0], pairs: trimPairs, top: 150, bottom: 800
  });
});

test("keeps first rows and their translation-only continuations below a dense header", () => {
  const ink = trimTestPage();
  for (let y = 104; y < 120; y += 1) ink.fill(255, y * printedWidth + 50, y * printedWidth + 950);
  drawTrimLine(ink, 128);
  drawTrimLine(ink, 140, [[328, 441]]);
  drawTrimLine(ink, 145, [[803, 916]]);
  const expected = { columns: trimPairs[0], pairs: trimPairs, top: 125, bottom: 750 };
  assert.deepEqual(findPrintedVocabularyPage(ink, printedWidth, printedHeight), expected);

  // The remaining header texture occupies each gutter core in the same coarse strip as the first lines.
  for (let x = 0; x < printedWidth; x += 2) ink[121 * printedWidth + x] = 255;
  assert.deepEqual(findPrintedVocabularyPage(ink, printedWidth, printedHeight), expected);
});

test("keeps a single text area when a source line reaches into the gutter mid-page", () => {
  const ink = trimTestPage();
  drawTrimLine(ink, 450, [trimLongBands[0]]);
  assert.deepEqual(findPrintedVocabularyPage(ink, printedWidth, printedHeight), {
    columns: trimPairs[0], pairs: trimPairs, top: 150, bottom: 750
  });
});

test("aligns each table independently in reading order and keeps tables that succeeded", () => {
  const positions = [20, 50, 80];
  const first = { left: lines(["el país", "el paisaje", "la costa"], positions),
    right: lines(["страна, държава", "пейзаж", "крайбрежие"], positions), separation: 200 };
  const second = { left: lines(["la etapa", "la familia", "la amistad"], positions),
    right: lines(["етап", "семейство", "приятелство"], positions), separation: 200 };
  const unreadable = { left: first.left, right: [], separation: 200 };
  assert.deepEqual(alignColumnPairs([first, second]), [
    { first: "el país", second: "страна, държава" },
    { first: "el paisaje", second: "пейзаж" },
    { first: "la costa", second: "крайбрежие" },
    { first: "la etapa", second: "етап" },
    { first: "la familia", second: "семейство" },
    { first: "la amistad", second: "приятелство" }
  ]);
  assert.deepEqual(alignColumnPairs([unreadable, second]), [
    ...unreadable.left.map(({ text }) => ({ first: text, second: "" })),
    ...alignColumns(second.left, second.right, second.separation)
  ]);
  const translationFirst = { left: [], right: first.left, separation: 200 };
  assert.deepEqual(alignColumnPairs([second, translationFirst], true), [
    ...alignColumns(second.left, second.right, second.separation),
    ...translationFirst.right.map(({ text }) => ({ first: "", second: text }))
  ]);
  assert.deepEqual(alignColumnPairs([unreadable, second, { ...unreadable, left: [] }]).at(-1), { first: "", second: "" });
  assert.equal(alignColumnPairs([unreadable]), undefined);
});

test("clears halftone dots from a passage while preserving dark strokes", () => {
  for (const [width, pitch, dotSize] of [[120, 3, 1], [1600, 4, 2]]) {
    const height = 84;
    const data = new Uint8ClampedArray(width * height * 4).fill(255);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const ink = (x >= 58 && x < 61) || (x >= 90 && x < 92);
        const dot = x % pitch < dotSize && y % pitch < dotSize;
        const offset = (y * width + x) * 4;
        data.fill(ink ? 24 : dot ? 72 : 184, offset, offset + 3);
      }
    }
    const cleaned = cleanPassageImage({ width, height, data });
    const pixel = (x, y) => cleaned.data[(y * width + x) * 4];
    for (let y = 24; y < 36; y += 1) {
      for (let x = 24; x < 36; x += 1) assert.equal(pixel(x, y), 255);
      assert.ok(pixel(59, y) < 80);
      assert.ok(pixel(90, y) < 165);
    }
    assert.equal(data[(24 * width + 24) * 4], 72);
  }
});

test("retries passage OCR only for low confidence or scant text and ignores confidence without words", async () => {
  const phrase = "Leemos cada palabra con calma.";
  const alternative = "Escribimos una frase en clase.";
  let retries = 0;
  const retry = (text, confidence) => async () => {
    retries += 1;
    return { text, confidence };
  };
  assert.equal(await readPassageText({ text: phrase, confidence: 60 }, retry(alternative, 90)), phrase);
  assert.equal(retries, 0);

  assert.equal(await readPassageText({ text: phrase, confidence: 59 }, retry(alternative, 80)), alternative);
  assert.equal(await readPassageText({ text: "... --- |", confidence: 95 }, retry(alternative, 80)), alternative);
  assert.equal(await readPassageText({ text: "cada palabra", confidence: 70 }, retry(alternative, 65)), "cada palabra");
  assert.equal(await readPassageText({ text: phrase, confidence: 50 }, retry("... --- |", 95)), phrase);
  assert.equal(retries, 4);
});

test("skips an isolated chapter title and retains a numeric entry with a translation", () => {
  const left = lines(["1 Viaje al español", "difícil", "1 euro", "el arroz"], [20, 85, 116, 148]);
  const right = lines(["труден", "1 евро", "ориз"], [86, 117, 149]);
  assert.deepEqual(alignColumns(left, right, 200), [
    { first: "difícil", second: "труден" }, { first: "1 euro", second: "1 евро" }, { first: "el arroz", second: "ориз" }
  ]);
});

test("keeps separate vocabulary rows across a blank section break", () => {
  const first = ["el aceite", "el alcohol", "el arroz", "el chocolate", "el concierto", "el día"];
  const second = ["зехтин", "алкохол", "ориз", "шоколад", "концерт", "ден"];
  const positions = [20, 50, 80, 155, 185, 215];
  assert.deepEqual(alignColumns(lines(first, positions), lines(second, positions), 200),
    first.map((term, index) => ({ first: term, second: second[index] })));
});

test("keeps vocabulary rows separate across a section break that follows a question", () => {
  const first = ["el aceite", "el alcohol", "¿Qué tal?", "el chocolate", "el concierto", "el día"];
  const second = ["зехтин", "алкохол", "Как си?", "шоколад", "концерт", "ден"];
  const positions = [20, 50, 80, 155, 185, 215];
  assert.deepEqual(alignColumns(lines(first, positions), lines(second, positions), 200),
    first.map((term, index) => ({ first: term, second: second[index] })));
});

test("keeps all vocabulary rows across two section breaks that follow complete phrases", () => {
  const first = ["el aceite", "el alcohol", "¿Qué tal?", "el chocolate", "el concierto", "¡Hola!", "el día", "la tarde", "la noche"];
  const second = ["зехтин", "алкохол", "Как си?", "шоколад", "концерт", "Здравей!", "ден", "следобед", "нощ"];
  const positions = [20, 50, 80, 155, 185, 215, 290, 320, 350];
  assert.deepEqual(alignColumns(lines(first, positions), lines(second, positions), 200),
    first.map((term, index) => ({ first: term, second: second[index] })));
});

test("joins a sentence in a mixed scan while leaving the other blocks as separate entries", () => {
  const first = ["Viajamos juntos", "a una ciudad nueva", "durante las vacaciones.", "el chocolate", "el concierto", "¡Hola!", "el día", "la tarde", "la noche"];
  const second = ["Пътуваме заедно", "до един нов град", "през ваканцията.", "шоколад", "концерт", "Здравей!", "ден", "следобед", "нощ"];
  const positions = [20, 50, 80, 155, 185, 215, 290, 320, 350];
  assert.deepEqual(alignColumns(lines(first, positions), lines(second, positions), 200), [
    { first: first.slice(0, 3).join(" "), second: second.slice(0, 3).join(" ") },
    ...first.slice(3).map((term, index) => ({ first: term, second: second[index + 3] }))
  ]);
});

test("retains an unmatched numeric entry and skips a numbered heading between bilingual sections", () => {
  const left = lines(["10 euros", "caro", "barato", "2 Primeros contactos", "¡Qué rico!", "¿Cómo estás?"], [5, 65, 96, 170, 239, 270]);
  const right = lines(["скъп", "евтин", "Колко вкусно!", "Как си?"], [66, 97, 240, 271]);
  assert.deepEqual(alignColumns(left, right, 200), [
    { first: "10 euros", second: "" }, { first: "caro", second: "скъп" }, { first: "barato", second: "евтин" },
    { first: "¡Qué rico!", second: "Колко вкусно!" }, { first: "¿Cómo estás?", second: "Как си?" }
  ]);
});

test("keeps an indented entry separate after a completed row in both columns", () => {
  const positions = [20, 51, 82, 113, 144, 175];
  const names = ["Madrid.", "Barcelona", "Valencia", "Bilbao", "Sevilla", "Granada"];
  const translated = ["Мадрид.", "Барселона", "Валенсия", "Билбао", "Севиля", "Гранада"];
  const left = lines(names, positions);
  const right = lines(translated, positions);
  left[1].x = right[1].x = 34;
  assert.deepEqual(alignColumns(left, right, 200), names.map((first, index) => ({ first, second: translated[index] })));
});

test("recognizes a scan containing a single wrapped bilingual entry", () => {
  const left = lines(["Viajamos juntos", "durante las vacaciones."], [20, 50]);
  const right = lines(["Пътуваме заедно", "през ваканцията."], [21, 51]);
  left[1].x = right[1].x = 36;
  const expected = [{ first: "Viajamos juntos durante las vacaciones.", second: "Пътуваме заедно през ваканцията." }];
  assert.deepEqual(alignColumns(left, right, 200), expected);
  assert.deepEqual(alignColumns(left, lines([expected[0].second], [21]), 200), expected);
});

test("joins flush-left continuation lines in both columns for a short scan", () => {
  const left = ["Viajamos juntos", "a una ciudad nueva", "durante las vacaciones.", "Mañana voy a comprar", "un cuaderno nuevo", "en la librería."];
  const right = ["Пътуваме заедно", "до един нов град", "през ваканцията.", "Утре ще си купя", "нова тетрадка", "от книжарницата."];
  const positions = [20, 50, 80, 145, 175, 205];
  assert.deepEqual(alignColumns(lines(left, positions), lines(right, positions), 200), [
    { first: left.slice(0, 3).join(" "), second: right.slice(0, 3).join(" ") },
    { first: left.slice(3).join(" "), second: right.slice(3).join(" ") }
  ]);
});

test("joins equally spaced translation lines on either physical side of the photo", () => {
  const source = ["Frase corta.", "Otra frase.", "Última frase."];
  const translation = ["Това е част", "от един доста", "дълъг превод.", "Това е друг", "пример за", "дълъг превод.", "А това е", "последният", "дълъг превод."];
  const single = lines(source, [20, 110, 200]);
  const wrapped = lines(translation, [23, 53, 83, 113, 143, 173, 203, 233, 263]);
  const expected = source.map((targetText, index) => ({ targetText, translations: translation.slice(index * 3, index * 3 + 3).join(" ") }));
  assert.deepEqual(parsedPairs(alignColumns(single, wrapped, 200)), expected);
  assert.deepEqual(parsedPairs(alignColumns(wrapped, single, 200), true), expected);
});

test("pairs the uneven question section and keeps two indented translation continuations", () => {
  const positions = [20, 44, 68, 92, 116, 140, 164, 650, 674, 698, 722, 746, 770, 794];
  const anchors = positions.map((y, i) => ({ y, x: 20, text: `el saludo ${i + 1}`, translation: `поздрав ${i + 1}` }));
  const questionY = [260, 305, 392, 435, 478, 566];
  const earlier = [8, 10, 7, 9, 10, 6];
  const examples = [
    ["¡Qué rico!", "Колко вкусно!"],
    ["¿Cómo está usted? (estar)", "Как сте? (Вие, учтива", "форма)"],
    ["¿Cómo estás? (estar)", "Как си?"],
    ["¿Cómo se escribe? (escribir)", "Как се пише?"],
    ["¿Cuál es tu / su teléfono?", "Какъв ти / ви е телефонният", "номер?"],
    ["¿De dónde eres?", "Откъде си?"]
  ];
  const left = [
    ...anchors.slice(0, 7),
    { x: 20, y: 215, text: "2 Primeros contactos" },
    ...lines(examples.map(([first]) => first), questionY),
    ...anchors.slice(7)
  ];
  const right = [
    ...anchors.slice(0, 7).map(({ y, x, translation }) => ({ x, y, text: translation })),
    ...examples.flatMap(([, text, continuation], index) => {
      const y = questionY[index] - earlier[index];
      return [{ x: 20, y, text }, ...(continuation ? [{ x: 44, y: y + 29, text: continuation }] : [])];
    }),
    ...anchors.slice(7).map(({ y, x, translation }) => ({ x, y, text: translation }))
  ];
  const anchorPairs = anchors.map(({ text, translation }) => ({ first: text, second: translation }));
  const expected = [
    ...anchorPairs.slice(0, 7),
    ...examples.map(([first, second, continuation]) => ({ first, second: continuation ? `${second} ${continuation}` : second })),
    ...anchorPairs.slice(7)
  ];
  assert.ok(alignColumns(left, right, 200, 3, false).some(({ first, second }) => !first || !second));
  assert.deepEqual(alignColumns(left, right, 200), expected);
  assert.deepEqual(alignColumns(right, left, 200), expected.map(({ first, second }) => ({ first: second, second: first })));
});

test("pairs adjacent half-rows only when neither has a closer unmatched neighbour", () => {
  const anchors = [20, 50, 80, 110, 140, 170, 350, 380, 410, 440, 470, 500];
  const left = [...lines(["otro nombre", "el mejor nombre"], [230, 260]), ...lines(anchors.map(() => "el nombre"), anchors)]
    .sort((a, b) => a.y - b.y);
  const right = [...lines(["най-доброто име"], [247]), ...lines(anchors.map(() => "име"), anchors)]
    .sort((a, b) => a.y - b.y);
  assert.deepEqual(alignColumns(left, right, 200).slice(6, 8), [
    { first: "otro nombre", second: "" }, { first: "el mejor nombre", second: "най-доброто име" }
  ]);
});

test("joins a photographed note that continues below its translation", () => {
  const left = lines(["la Panamericana", "la Patagonia", "la pizarra"], [20, 144, 178]);
  const right = [
    { text: "Панамерикана", x: 20, y: 21 },
    ...lines(["(Панамериканската", "магистрала, най-дългият", "автомобилен път)"], [51, 82, 113], 36),
    ...lines(["Патагония", "дъска за писане"], [145, 179])
  ];
  assert.deepEqual(parsedPairs(alignColumns(left, right, 200))[0], {
    targetText: "la Panamericana", translations: "Панамерикана", notes: "Панамериканската магистрала, най-дългият автомобилен път"
  });
});

test("keeps the photo-edge warning on a joined translation and reverses it with the columns", () => {
  const left = lines(["la identidad de tus", "compañeros/-as", "la información", "la lección"], [20, 50, 83, 115]);
  left[1].x = 36;
  const right = lines(["идентичност на твоите.", "съученици, колеги", "информация", "урок"], [18, 48, 81, 113]);
  right[0].clipped = true;
  right[1].x = 36;
  const expected = ["compañeros", "compañeras"].map((word) => ({
    targetText: `la identidad de tus ${word}`,
    translations: "идентичност на твоите. съученици, колеги",
    translationClipped: true
  }));
  assert.deepEqual(parsedPairs(alignColumns(left, right, 200)).slice(0, 2), expected);
  assert.deepEqual(parsedPairs(alignColumns(right, left, 200), true).slice(0, 2), expected);
});

test("keeps notes with the corresponding slash variants", () => {
  assert.deepEqual(parsedPairs([{
    first: "él (masculino) / ella (femenino)", second: "той [мъжки род] / тя [женски род]"
  }]), [
    { targetText: "él", translations: "той", notes: "masculino; мъжки род" },
    { targetText: "ella", translations: "тя", notes: "femenino; женски род" }
  ]);
  assert.deepEqual(parsedPairs([{ first: "el / la amigo/-a", second: "приятел (близък човек)" }]), [
    { targetText: "el amigo", translations: "приятел", notes: "близък човек" },
    { targetText: "la amiga", translations: "приятел", notes: "близък човек" }
  ]);
});

test("imports homographs with different notes and still detects repeated entries on rescan", () => {
  const rows = parsedPairs([
    { first: "el banco (asiento)", second: "пейка" },
    { first: "el banco (dinero)", second: "банка" }
  ]);
  assert.deepEqual(rows.map(scanEntryContent), [
    { targetText: "el banco", translations: ["пейка"], notes: "asiento" },
    { targetText: "el banco", translations: ["банка"], notes: "dinero" }
  ]);
  assert.deepEqual(findDuplicateVocabularyRows(rows, []), new Set());
  const saved = rows.map(scanEntryContent).map(vocabularyIdentity);
  assert.deepEqual(findDuplicateVocabularyRows(rows, saved), new Set([0, 1]));
  const reformatted = { targetText: " El   BANCO ", notes: " ASIENTO " };
  assert.ok(vocabularyIdentitiesMatch(vocabularyIdentity(reformatted), saved[0]));
});

test("treats missing notes as a match without letting a skipped row hide a different sense", () => {
  const unannotated = vocabularyIdentity({ targetText: "la casa", notes: "" });
  const annotated = vocabularyIdentity({ targetText: "la casa", notes: "f" });
  assert.ok(vocabularyIdentitiesMatch(unannotated, annotated));
  assert.ok(vocabularyIdentitiesMatch(annotated, unannotated));
  assert.deepEqual(findDuplicateVocabularyRows([
    { targetText: "el banco", notes: "asiento" },
    { targetText: "el banco", notes: "" },
    { targetText: "el banco", notes: "dinero" }
  ], []), new Set([1]));
});

test("recognizes entries saved with inline notes before OCR moved them into Notes", () => {
  const saved = [
    { targetText: "el banco (asiento)", translations: ["пейка"], notes: "" },
    { targetText: "¿Cómo está usted? (estar)", translations: ["Как сте? (Вие, учтива форма)"], notes: "" }
  ].map(vocabularyIdentity);
  const rows = parsedPairs([
    { first: "el banco (asiento)", second: "пейка" },
    { first: "el banco (dinero)", second: "банка" },
    { first: "¿Cómo está usted? (estar)", second: "Как сте? (Вие, учтива форма)" }
  ]);
  assert.deepEqual(findDuplicateVocabularyRows(rows, saved), new Set([0, 2]));
  assert.ok(!vocabularyIdentitiesMatch(vocabularyIdentity({ targetText: "(sich) freuen" }), vocabularyIdentity({ targetText: "freuen" })));
});

test("keeps a leading bracket group with the term and extracts a trailing note", () => {
  const german = { targetLanguage: "de", baseLanguage: "bg" };
  const english = { targetLanguage: "en", baseLanguage: "bg" };
  assert.deepEqual(parseScannedVocabulary({ layout: "columns", pairs: [
    { first: "(sich) freuen", second: "радвам се" },
    { first: "(sich) beeilen (reflexiv)", second: "бързам" }
  ] }, "paired", false, german), [
    { targetText: "(sich) freuen", translations: "радвам се" },
    { targetText: "(sich) beeilen", translations: "бързам", notes: "reflexiv" }
  ]);
  assert.deepEqual(parseScannedVocabulary({ layout: "columns", pairs: [{ first: "(to) run", second: "тичам" }] }, "paired", false, english), [
    { targetText: "(to) run", translations: "тичам" }
  ]);
});

test("ignores fallback separators inside notes and leaves attached endings and broken brackets editable", () => {
  assert.deepEqual(parseScannedVocabulary("la palabra (usada   en el aula)   el libro", "targetOnly", false, languages), [
    { targetText: "la palabra", translations: "", notes: "usada   en el aula" },
    { targetText: "el libro", translations: "" }
  ]);
  assert.deepEqual(parseScannedVocabulary("la palabra (uso: formal) — дума [пример (рядко); книжовно]", "paired", false, languages), [
    { targetText: "la palabra", translations: "дума", notes: "uso: formal; пример (рядко); книжовно" }
  ]);
  assert.deepEqual(parsedPairs([{ first: "Schüler(in)", second: "ученик (незатворено" }]), [
    { targetText: "Schüler(in)", translations: "ученик (незатворено" }
  ]);
});

test("keeps a wrapped note out of the translation requests in words-only mode", () => {
  assert.deepEqual(parseScannedVocabulary("la Panamericana (carretera que recorre\r\n varios países de América)\r\nla paella", "targetOnly", false, languages), [
    { targetText: "la Panamericana", translations: "", notes: "carretera que recorre varios países de América" },
    { targetText: "la paella", translations: "" }
  ]);
});

test("a stray bracket cannot swallow several entries or cross a numbered line", () => {
  assert.deepEqual(parseScannedVocabulary("la mesa (f\nel libro\nla casa\n2) el perro", "targetOnly", false, languages), [
    { targetText: "la mesa (f", translations: "" }, { targetText: "el libro", translations: "" },
    { targetText: "la casa", translations: "" }, { targetText: "el perro", translations: "" }
  ]);
  assert.deepEqual(parseScannedVocabulary("la mesa (f\n2) el perro", "targetOnly", false, languages), [
    { targetText: "la mesa (f", translations: "" }, { targetText: "el perro", translations: "" }
  ]);
  assert.equal(parseScannedVocabulary("la mesa (f\nel libro\nla casa)\nel perro", "targetOnly", false, languages).length, 4);
});

test("keeps a slash within one question and splits complete alternative questions", () => {
  assert.deepEqual(parsedPairs([{ first: "¿Cuál es tu / su teléfono?", second: "Какъв ти / ви е телефонният номер?" }]), [
    { targetText: "¿Cuál es tu / su teléfono?", translations: "Какъв ти / ви е телефонният номер?" }
  ]);
  assert.deepEqual(parsedPairs([{ first: "¿Dónde vives? / ¿Dónde vive usted?", second: "Къде живееш? / Къде живеете?" }]), [
    { targetText: "¿Dónde vives?", translations: "Къде живееш?" },
    { targetText: "¿Dónde vive usted?", translations: "Къде живеете?" }
  ]);
});

test("keeps a translation list separate from an edited multi-line note on import", () => {
  assert.deepEqual(scanEntryContent({
    targetText: " la identidad de tus\n compañeros ", translations: "идентичност на твоите\nсъученици; колеги",
    notes: "  учебен пример\nот първи урок  ", translationClipped: true
  }), {
    targetText: "la identidad de tus compañeros", translations: ["идентичност на твоите съученици", "колеги"],
    notes: "учебен пример\nот първи урок"
  });
});

test("accepts a translation with or without a leading abbreviated label", () => {
  const rows = parsedPairs([{ first: "el tío", second: "(разг.) пич" }]);
  assert.equal(rows[0].translations, "(разг.) пич");
  const accepted = acceptedTranslationForms(rows[0].translations);
  assert.equal(evaluateAnswer("пич", accepted), "correct");
  assert.equal(evaluateAnswer("(разг.) пич", accepted), "correct");
  assert.deepEqual(acceptedTranslationForms("(sich) freuen"), ["(sich) freuen"]);
});

test("extracts individual words from prose in reading order and skips repeated forms and numbers", () => {
  const passage = "Aujourd’hui, aujourd'hui, le porte‑monnaie. Le PORTE-MONNAIE coûte 25 €.\nCafé et cafe\u0301.";
  const rows = parseScannedVocabulary(passage, "passage", false, { targetLanguage: "fr", baseLanguage: "bg" });
  assert.deepEqual(rows, ["Aujourd’hui", "le", "porte‑monnaie", "coûte", "Café", "et"].map((targetText) => ({ targetText, translations: "" })));
});

test("skips saved passage words and limits automatic lookups to 50 from one scan", () => {
  const passage = Array.from({ length: 400 }, (_, i) => `lex${String.fromCharCode(97 + Math.floor(i / 26), 97 + i % 26)}`).join(" ");
  const rows = parseScannedVocabulary(passage, "passage", false, languages);
  assert.equal(rows.length, 400);
  const saved = [vocabularyIdentity(rows[0])];
  const plan = selectPassageLookups(rows, saved);
  assert.deepEqual(plan.lookups, rows.slice(1, 51));
  assert.equal(plan.deferred, true);
  assert.equal(rows[51].translations, "");
  assert.deepEqual(selectPassageLookups(rows.slice(0, 1), saved), { lookups: [], deferred: false });
  assert.deepEqual(selectPassageLookups(rows.slice(0, 4), saved, 2), { lookups: rows.slice(1, 3), deferred: true });
});

test("starts notebook OCR at the photo orientation unless a rotation was explicitly selected", () => {
  assert.deepEqual(notebookRotationOptions(721, 1280), [0, 270, 90]);
  assert.deepEqual(notebookRotationOptions(1280, 721), [0, 180]);
  assert.deepEqual(notebookRotationOptions(721, 1280, 270), [270]);
  assert.deepEqual(notebookRotationOptions(721, 1280, 0), [0]);
});

const pasteLanguages = { targetLanguage: "ru", baseLanguage: "bg" };
const pastedNotebookPairs = [
  { targetText: "прихожая", translations: "антре" },
  { targetText: "вешалка", translations: "закачалка" },
  { targetText: "коридор", translations: "коридор" }
];
const reversePastedPairs = pastedNotebookPairs.map(({ targetText, translations }) => ({ targetText: translations, translations: targetText }));

test("parses a pasted list with different dashes and respects the selected language order", () => {
  const text = "прихожая – антре\nвешалка - закачалка\nкоридор — коридор";
  assert.deepEqual(parseScannedVocabulary(text, "handwritten", false, pasteLanguages), pastedNotebookPairs);
  assert.deepEqual(parseScannedVocabulary(text, "handwritten", true, pasteLanguages), reversePastedPairs);
});

test("pairs a column-by-column paste in order and ignores blank lines", () => {
  const text = "прихожая\r\nвешалка\r\nкоридор\r\n\r\nантре\r\nзакачалка\r\nкоридор";
  assert.deepEqual(parseScannedVocabulary(text, "handwritten", false, pasteLanguages), pastedNotebookPairs);
  assert.deepEqual(parseScannedVocabulary(text, "handwritten", true, pasteLanguages), reversePastedPairs);
});

test("skips guessing pasted columns for uneven, short, or separated lists", () => {
  assert.deepEqual(parsePastedNotebookColumns("прихожая\nвешалка\nкоридор\nантре\nзакачалка", false), []);
  assert.deepEqual(parsePastedNotebookColumns("прихожая\nантре", false), []);
  for (const separator of [" - ", " — ", ", ", "; ", "\t", " | ", ": "]) {
    const text = ["прихожая", `вешалка${separator}закачалка`, "антре", "коридор"].join("\n");
    assert.deepEqual(parsePastedNotebookColumns(text, false), []);
  }
  assert.deepEqual(parseScannedVocabulary("12\n34\n56\n78", "handwritten", false, pasteLanguages), []);
});

test("flags only pasted text that had to be paired column by column", () => {
  // Source words alone still split into two halves, so the review must ask the user to check them.
  assert.equal(isColumnPairedPaste("прихожая\nвешалка\nкоридор\nкомната", false), true);
  assert.equal(isColumnPairedPaste("прихожая\nвешалка\nантре\nзакачалка", true), true);
  assert.equal(isColumnPairedPaste("прихожая – антре\nвешалка - закачалка", false), false);
  assert.equal(isColumnPairedPaste("прихожая\nвешалка\nкоридор", false), false);
  assert.equal(isColumnPairedPaste("", false), false);
});

test("keeps notes with column-by-column pasted words and accepts internal hyphens", () => {
  const text = "кто-то (мест.)\nкоридор\nнякой (разг., общ.)\nкоридор";
  assert.deepEqual(parseScannedVocabulary(text, "handwritten", false, pasteLanguages), [
    { targetText: "кто-то", translations: "някой", notes: "мест.; разг., общ." },
    pastedNotebookPairs[2]
  ]);
});

function graphPaper({ vertical = true, rgb = [34, 63, 171], paper = 250, line = 170, crossing = line, spacing = 40 } = {}) {
  const width = 1000;
  const height = 1080;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  function paint(x, y, color) {
    data.set(color, (y * width + x) * 4);
  }
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const onColumn = x % spacing === 18 && vertical;
      const onRow = y % spacing === 23;
      const shade = onColumn && onRow ? crossing : onColumn || onRow ? line : paper;
      const offset = (y * width + x) * 4;
      data.fill(shade, offset, offset + 3);
    }
  }
  for (let letter = 0; letter < 18; letter += 1) {
    for (let y = 141; y < 146; y += 1) {
      for (let x = 177 + letter * 8; x < 181 + letter * 8; x += 1) paint(x, y, rgb);
    }
  }
  return { width, height, data };
}

function rgbAt({ width, data }, x, y) {
  const offset = (y * width + x) * 4;
  return [...data.subarray(offset, offset + 4)];
}

test("detects a 40-pixel graph-paper grid and produces hard black strokes from colored pen", () => {
  for (const rgb of [[34, 63, 171], [170, 35, 39], [34, 107, 62], [220, 218, 244]]) {
    const image = graphPaper({ rgb });
    assert.deepEqual(detectGridPaper(image), { spacingX: 40, spacingY: 40 });
    const cleaned = isolatePenInk(image);
    assert.deepEqual([cleaned.width, cleaned.height], [image.width, image.height]);
    assert.deepEqual(rgbAt(cleaned, 178, 143), [0, 0, 0, 255]);
    assert.deepEqual(rgbAt(cleaned, 179, 142), [0, 0, 0, 255]);
    assert.deepEqual(rgbAt(cleaned, 178, 110), [255, 255, 255, 255]);
    assert.deepEqual(rgbAt(cleaned, 180, 103), [255, 255, 255, 255]);
    assert.deepEqual(rgbAt(cleaned, 120, 110), [255, 255, 255, 255]);
    assert.deepEqual(rgbAt(image, 178, 143), [...rgb, 255]);
    assert.deepEqual(rgbAt(image, 178, 110), [170, 170, 170, 255]);
  }
});

for (const { name, grid, pen } of [
  { name: "grey grid and blue pen", grid: [175, 175, 175], pen: [35, 45, 150] },
  { name: "light-blue grid and blue pen", grid: [160, 195, 235], pen: [35, 45, 150] },
  { name: "light-blue grid and black pen", grid: [160, 195, 235], pen: [40, 40, 45] }
]) {
  test(`detects and removes the ${name} probe without losing pen strokes`, () => {
    const width = 1200;
    const height = 1600;
    const data = new Uint8ClampedArray(width * height * 4).fill(255);
    const marks = [];
    const rules = [];
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const offset = (y * width + x) * 4;
        const penHere = (y >= 198 && y <= 202 && x >= 158 && x <= 160) ||
          (y >= 424 && y <= 426 && x >= 109 && x <= 118);
        const ruleHere = x % 40 === 0 || y % 40 === 0;
        if (penHere) marks.push(offset);
        else if (ruleHere) rules.push(offset);
        data.set(penHere ? pen : ruleHere ? grid : [245, 245, 240], offset);
      }
    }
    const image = { width, height, data };
    assert.deepEqual(detectGridPaper(image), { spacingX: 40, spacingY: 40 });
    const clean = isolatePenInk(image);
    assert.equal(rules.filter((offset) => clean.data[offset] !== 255).length, 0);
    assert.equal(marks.filter((offset) => clean.data[offset] === 0).length, marks.length);
  });
}

test("removes long graph-paper rules around black and grey pen strokes including at crossings", () => {
  for (const [shade, line, crossing] of [[20, 170, 170], [118, 170, 170], [20, 130, 125], [20, 170, 135]]) {
    const image = graphPaper({ rgb: [shade, shade, shade], line, crossing });
    assert.deepEqual(detectGridPaper(image), { spacingX: 40, spacingY: 40 });
    const cleaned = isolatePenInk(image);
    assert.deepEqual(rgbAt(cleaned, 178, 143), [0, 0, 0, 255]);
    assert.deepEqual(rgbAt(cleaned, 179, 142), [0, 0, 0, 255]);
    assert.deepEqual(rgbAt(cleaned, 178, 110), [255, 255, 255, 255]);
    assert.deepEqual(rgbAt(cleaned, 180, 103), [255, 255, 255, 255]);
    assert.deepEqual(rgbAt(cleaned, 178, 103), [255, 255, 255, 255]);
  }
});

test("restores weak pen colour near a stroke while leaving distant marks out of the mask", () => {
  const image = graphPaper();
  const blend = [190, 191, 203];
  image.data.set(blend, (142 * image.width + 181) * 4);
  image.data.set(blend, (153 * image.width + 181) * 4);
  const cleaned = isolatePenInk(image);
  assert.deepEqual(rgbAt(cleaned, 181, 142), [0, 0, 0, 255]);
  assert.deepEqual(rgbAt(cleaned, 181, 153), [255, 255, 255, 255]);
});

test("requires regular grid peaks in both directions and skips ruled notebook paper", () => {
  assert.equal(detectGridPaper(graphPaper({ vertical: false })), undefined);
});

test("recognizes a close crop of nearly square graph paper just above the normal spacing range", () => {
  assert.deepEqual(detectGridPaper(graphPaper({ spacing: 44 })), { spacingX: 44, spacingY: 44 });
  assert.equal(detectGridPaper(graphPaper({ spacing: 48 })), undefined);
});

test("skips a plain page with regularly spaced black printed lines and antialiased letter edges", () => {
  const width = 1000;
  const height = 1080;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let row = 0; row < 19; row += 1) {
    const top = 81 + row * 40;
    for (let letter = 0; letter < 35; letter += 1) {
      const x = 120 + letter * 21 + ((row * 7 + letter * 3) % 11);
      for (let y = top; y < top + 15; y += 1) {
        for (let dx = 0; dx < 5; dx += 1) {
          const offset = (y * width + x + dx) * 4;
          data.fill(dx === 0 || dx === 4 || y === top ? 170 : 25, offset, offset + 3);
        }
      }
    }
  }
  assert.equal(detectGridPaper({ width, height, data }), undefined);
});

function rotationResults(scores) {
  return [0, 270, 90].map((angle, index) => ({
    angle, score: scores[index], confidence: Math.max(0, scores[index]), pairs: 0, text: scores[index] < 0 ? "" : "слово"
  }));
}

const reviewNotebookReadings = [
  [
    [0, 37, "приосожсое - бынтре Бе колк ое, — дрхололео коридор - коридор комно®"],
    [270, 48, "а 5 -9. 5 а = < 3 „5 © 5 © а2 сос За Бе 5 пом с а 5 ха ВЕ об йе об об"],
    [90, 54, "чо ож от ыы Е рекою © © п © „а т 605 © с ГУ >| х « о > Х = о Яо ® 5 е:"]
  ],
  [
    [0, 45, "5) ю “ е (Е —® С > ы с Ее Я © ЗН ЗЧ ОЕ # со $ | Е ло @ © ; ВЕ Эс | ; в"],
    [270, 37, "дд со © гох ее КЕ ДУ аа оо [оо улет +}: В© пой Е ЕЕ ато 4 ин е Зи Теса"],
    [90, 32, "—"]
  ]
];

test("scores useful words and pairs ahead of the graph-paper and cursive noise from the review", () => {
  const scores = reviewNotebookReadings.map((readings) =>
    readings.map(([, confidence, text]) => scoreNotebookReading(text, confidence, false)));
  assert.ok(scores[0][0] > Math.max(...scores[0].slice(1)));
  assert.ok(scores[1][1] > scores[1][0] + 2);
  assert.equal(scores[1][2], -1);
});

test("ranks low-confidence notebook photos sideways when another angle wins by more than two points", () => {
  assert.equal(chooseNotebookRotation(rotationResults([40, 43, 32]))[0].angle, 270);
  assert.equal(chooseNotebookRotation(rotationResults([28, 36, 28]))[0].angle, 270);
  assert.equal(chooseNotebookRotation(rotationResults([40, 41, 30]))[0].angle, 0);
  assert.equal(chooseNotebookRotation(rotationResults([40, 42, 30]))[0].angle, 0);
});

test("prefers a graph-paper orientation with aligned dash marks over higher-scored OCR noise", () => {
  const upright = { ...rotationResults([36, 51, 49])[0], alignedDashes: true };
  const alternatives = rotationResults([36, 51, 49]).slice(1);
  assert.deepEqual(chooseNotebookRotation([upright, ...alternatives]).map(({ angle }) => angle), [0, 270, 90]);
  assert.equal(chooseNotebookRotation([upright, ...alternatives].map(({ alignedDashes, ...result }) => result))[0].angle, 270);
});

test("keeps notebook pair boundaries when an aligned dash is missing from the OCR transcript", () => {
  const width = 320;
  const height = 250;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  const midlines = [28, 74, 120, 166, 212];
  const paint = (x0, y0, w, h) => {
    for (let y = y0; y < y0 + h; y += 1) {
      for (let x = x0; x < x0 + w; x += 1) {
        data.fill(0, (y * width + x) * 4, (y * width + x) * 4 + 3);
      }
    }
  };
  for (const [index, y] of midlines.entries()) {
    paint(38, y - 8, 9, 19);
    paint(65, y - 10, 11, 21);
    if (index === 0) paint(154, y - 2, 6, 5);
    else if (index === 1) paint(150, y - 6, 27, 13);
    else paint(150 + (index % 2) * 3, y - 1, 19, 3);
    paint(211, y - 8, 8, 19);
    paint(261, y - 10, 9, 22);
  }
  const layout = findNotebookDashLayout({ width, height, data }, 40);
  assert.deepEqual(layout, { left: 150, right: 176, rows: midlines, spacing: 40 });

  const first = ["дом", "школа", "стол", "книга", "письмо"];
  const second = ["къща", "училище", "маса", "", "писмо"];
  const words = midlines.map((y, index) => ({
    words: [
      { text: first[index], bbox: { x0: 38, x1: 77, y0: y - 8, y1: y + 10 } },
      ...(index > 0 ? [{ text: "-", bbox: { x0: 150, x1: 170, y0: y - 1, y1: y + 1 } }] : []),
      ...(second[index] ? [{ text: second[index], bbox: { x0: 208, x1: 272, y0: y - 9, y1: y + 11 } }] : [])
    ]
  }));
  assert.deepEqual(readNotebookDashRows(layout, [{ paragraphs: [{ lines: words }] }]),
    first.map((value, index) => ({ first: value, second: second[index] })));

  const rotated = new Uint8ClampedArray(data.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4;
      rotated.set(data.subarray(offset, offset + 4), (x * height + height - 1 - y) * 4);
    }
  }
  assert.equal(findNotebookDashLayout({ width: height, height: width, data: rotated }, 40), undefined);
});

test("keeps either missing field on its own notebook review row", () => {
  const pairs = [{ first: "сад", second: "градина" }, { first: "книга", second: "" }, { first: "", second: "маса" }];
  const scan = { layout: "notebook", columns: true, text: formatNotebookColumns(pairs) };
  const setup = { targetLanguage: "ru", baseLanguage: "bg" };
  assert.deepEqual(parseScannedVocabulary(scan, "handwritten", false, setup), [
    { targetText: "сад", translations: "градина" },
    { targetText: "книга", translations: "" },
    { targetText: "", translations: "маса" }
  ]);
  assert.deepEqual(parseScannedVocabulary(scan, "handwritten", true, setup)[1],
    { targetText: "", translations: "книга" });
});

test("omits unreadable angles and uses vocabulary pairs only to break ties", () => {
  assert.deepEqual(chooseNotebookRotation(rotationResults([-1, -1, -1])).map(({ angle }) => angle), [0]);
  const results = rotationResults([-1, 36, 36]);
  results[2].pairs = 1;
  assert.deepEqual(chooseNotebookRotation(results).map(({ angle }) => angle), [90, 270]);
  assert.equal(chooseNotebookRotation([results[1]])[0].angle, 270);
});

test("cycles through cached notebook readings before trying a missing landscape angle", () => {
  const [first, ...alternatives] = chooseNotebookRotation(rotationResults([40, 43, 32]))
    .map(({ angle, text, confidence }) => ({ rotation: angle, text, confidence }));
  const portrait = { layout: "notebook", ...first, alternatives, untried: [] };
  assert.equal(first.rotation, 270);
  assert.equal(nextNotebookRotation(portrait, 270), 0);
  assert.equal(nextNotebookRotation(portrait, 0), 90);
  assert.equal(nextNotebookRotation(portrait, 90), 270);
  const landscape = { layout: "notebook", ...alternatives[0], alternatives: [{ ...first, rotation: 180 }], untried: [270, 90] };
  assert.equal(nextNotebookRotation(landscape, 0), 180);
  assert.equal(nextNotebookRotation(landscape, 180), 270);
});

test("uses the OCR word positions to align notebook columns and keep a missing translation on its own row", () => {
  const width = 480;
  const height = 260;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  const original = [
    ["прихожая", "антре"], ["кто-то", "някой (разг., общ.)"], ["почта", ""],
    ["коридор", "коридор"], ["раковина", "мивка"]
  ];
  const rows = original.map((pair, index) => {
    const y0 = 24 + index * 42;
    const words = pair.flatMap((text, column) => {
      if (!text) return [];
      const x0 = column === 0 ? 30 : 245;
      const x1 = x0 + 105;
      for (let x = x0; x < x1; x += 7) {
        for (let y = y0; y < y0 + 15; y += 1) {
          const offset = (y * width + x) * 4;
          data.fill(20, offset, offset + 3);
        }
      }
      return [{ text, bbox: { x0, x1, y0, y1: y0 + 15 } }];
    });
    return { bbox: { y0 }, words };
  });
  const blocks = [{ paragraphs: [{ lines: rows }] }];
  const pairs = alignRecognizedVocabularyColumns({ width, height, data }, blocks);
  assert.deepEqual(pairs?.map(({ first, second }) => [first, second]), original);
  const shortPage = { width, height: 100, data: data.slice(0, width * 100 * 4) };
  const shortPairs = alignRecognizedVocabularyColumns(shortPage, [{ paragraphs: [{ lines: rows.slice(0, 2) }] }]);
  assert.deepEqual(shortPairs?.map(({ first, second }) => [first, second]), original.slice(0, 2));
  const notebook = { layout: "notebook", text: formatNotebookColumns(pairs), columns: true, rotation: 0,
    confidence: 75, alternatives: [], untried: [] };
  const languages = { targetLanguage: "ru", baseLanguage: "bg" };
  const expected = [
    { targetText: "прихожая", translations: "антре" }, { targetText: "кто-то", translations: "някой", notes: "разг., общ." },
    { targetText: "почта", translations: "" }, { targetText: "коридор", translations: "коридор" },
    { targetText: "раковина", translations: "мивка" }
  ];
  assert.deepEqual(parseScannedVocabulary(notebook, "handwritten", false, languages), expected);
  assert.deepEqual(parseScannedVocabulary(notebook, "handwritten", true, { targetLanguage: "bg", baseLanguage: "ru" }),
    expected.map((row) => ({ ...row, targetText: row.translations, translations: row.targetText })));
});

test("reads Russian–Bulgarian notebook pairs separated by mixed punctuation in one line", () => {
  const notebook = "Мой дом, мои гаджеты\n26.03.2025\nприхожая – антре; вешалка - закачалка, коридор-коридор; ванна - баня, тоалетна\nкто-то - някой (разг., общ.); холодильник; гостиная, спальня";
  assert.deepEqual(parseScannedVocabulary({ layout: "notebook", text: notebook, rotation: 270, confidence: 80 }, "handwritten", false,
    { targetLanguage: "ru", baseLanguage: "bg" }), [
    { targetText: "прихожая", translations: "антре" }, { targetText: "вешалка", translations: "закачалка" },
    { targetText: "коридор", translations: "коридор" }, { targetText: "ванна", translations: "баня, тоалетна" },
    { targetText: "кто-то", translations: "някой", notes: "разг., общ." }
  ]);
});

test("handles notebook verb forms, translation-first layouts, and consistent comma pairs", () => {
  const languages = { targetLanguage: "ru", baseLanguage: "bg" };
  assert.deepEqual(parseScannedVocabulary("говорил - говорить - говоря; катался - кататься - яздя", "handwritten", false, languages), [
    { targetText: "говорил", translations: "говоря" }, { targetText: "говорить", translations: "говоря" },
    { targetText: "катался", translations: "яздя" }, { targetText: "кататься", translations: "яздя" }
  ]);
  assert.deepEqual(parseScannedVocabulary("антре, прихожая; закачалка, вешалка", "handwritten", true, languages), [
    { targetText: "прихожая", translations: "антре" }, { targetText: "вешалка", translations: "закачалка" }
  ]);
});

test("keeps bare hyphens in notebook words and comma-separated translations", () => {
  const notebookLanguages = { targetLanguage: "ru", baseLanguage: "bg" };
  for (const text of ["по-русски", "холодильник; по-русски; гостиная", "кто-то-някой", "еле-еле"]) {
    assert.deepEqual(parseScannedVocabulary(text, "handwritten", false, notebookLanguages), [], text);
  }
  assert.deepEqual(parseScannedVocabulary("почта - имейл, e-mail", "handwritten", false, notebookLanguages), [
    { targetText: "почта", translations: "имейл, e-mail" }
  ]);
});
