import assert from "node:assert/strict";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { createWorker, OEM, PSM } from "tesseract.js";
import { createServer } from "vite";

const sections = {
  20: [
    ["El chico calvo es guapo.", "Der glatzköpfige Junge ist gutaussehend."],
    ["Tienes razón, la música está fuerte.", "Du hast recht, die Musik ist laut."],
    ["¿Quieres bailar bachata conmigo?", "Willst du mit mir Bachata tanzen?"],
    ["La pista de baile es grande.", "Die Tanzfläche ist groß."],
    ["No entiendo por qué está saltando.", "Ich verstehe nicht, warum er gerade springt."]
  ],
  21: [
    ["¿Qué tiempo hace hoy?", "Wie ist das Wetter heute?"],
    ["¡Ahora está despejado!", "Jetzt ist es wolkenlos!"],
    ["¡Mira, el cielo está nublado!", "Schau, der Himmel ist bewölkt!"],
    ["¡Ya no está lloviendo!", "Es regnet gerade nicht mehr!"],
    ["¿Hace calor en Argentina?", "Ist es heiß in Argentinien?"]
  ],
  22: [
    ["¿Tienes la respuesta?", "Hast du die Antwort?"],
    ["Estoy un poco frustrada.", "Ich bin ein bisschen frustriert."],
    ["Necesito entregar este proyecto hoy.", "Ich muss dieses Projekt heute abgeben."],
    ["El señor Gómez necesita hablar conmigo.", "Herr Gómez muss mit mir sprechen."],
    ["Gracias, estoy aliviada.", "Danke, ich bin erleichtert."]
  ]
};

test("Spanish–German screenshot OCR", async (t) => {
  const vite = await createServer({
    configFile: false, optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, watch: null, hmr: false, ws: false }
  });
  t.after(() => vite.close());
  const { recognizeVocabularyCards } = await vite.ssrLoadModule("/src/lib/vocabularyCards.ts");
  const { parseScannedVocabulary } = await vite.ssrLoadModule("/src/lib/vocabularyScan.ts");

  // Tesseract expects both models in one directory. Use the same best_int files as the browser.
  const langPath = await mkdtemp(join(tmpdir(), "lexora-ocr-"));
  t.after(() => rm(langPath, { recursive: true, force: true }));
  for (const code of ["spa", "deu"]) {
    const file = code + ".traineddata.gz";
    const source = import.meta.resolve("@tesseract.js-data/" + code + "/4.0.0_best_int/" + file);
    await copyFile(new URL(source), join(langPath, file));
  }
  const worker = await createWorker("spa", OEM.LSTM_ONLY, { langPath, cacheMethod: "none" });
  t.after(() => worker.terminate());
  globalThis.document = { createElement: () => createCanvas(1, 1) };
  t.after(() => { delete globalThis.document; });

  for (const [section, expected] of Object.entries(sections)) {
    await t.test("section " + section, async () => {
      const image = await loadImage(new URL("./fixtures/phrases/section-" + section + ".jpg", import.meta.url));
      const context = createCanvas(image.width, image.height).getContext("2d");
      context.drawImage(image, 0, 0);
      const source = context.getImageData(0, 0, image.width, image.height);
      const scan = await recognizeVocabularyCards(source, true, async (sheet, index) => {
        await worker.reinitialize(index === 0 ? "spa" : "deu");
        await worker.setParameters({ preserve_interword_spaces: "1", tessedit_pageseg_mode: PSM.SINGLE_BLOCK });
        const result = await worker.recognize(sheet.toBuffer("image/png"), {}, { text: false, blocks: true });
        return result.data;
      });
      assert.equal(scan?.layout, "phrases");
      const rows = parseScannedVocabulary(scan, "paired", false, { targetLanguage: "es", baseLanguage: "de" });
      assert.deepEqual(rows, expected.map(([targetText, translations]) => ({ targetText, translations })));
    });
  }
});
