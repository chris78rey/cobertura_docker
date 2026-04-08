const fs = require("fs");
const path = require("path");
const { generatePdfFromResult } = require("./generate_pdf");

const DELAY_MS = 1000;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function getArg(name, fallback = "") {
  const prefix = `--${name}=`;
  const raw = process.argv.slice(2).find((item) => item.startsWith(prefix));
  return raw ? raw.slice(prefix.length) : fallback;
}

function findJsonFiles(inputDir) {
  if (!fs.existsSync(inputDir)) {
    return [];
  }

  return fs
    .readdirSync(inputDir)
    .filter((file) => file.startsWith("json_") && file.endsWith(".json"))
    .map((file) => path.join(inputDir, file))
    .sort();
}

async function main() {
  const inputDir =
    getArg("input-dir") ||
    process.env.COBERTURA_OUTPUT_DIR ||
    "output";
  const outputDir =
    getArg("output-dir") ||
    process.env.COBERTURA_OUTPUT_DIR ||
    "output";
  const limit = Number(getArg("limit", "50"));

  console.log(
    `FASE 2: Render PDF (input=${inputDir}, output=${outputDir}, limit=${limit})`
  );

  const jsonFiles = findJsonFiles(inputDir);

  if (jsonFiles.length === 0) {
    console.log("No se encontraron archivos json_*.json en el directorio.");
    console.log(`Buscar en: ${inputDir}`);
    return;
  }

  console.log(`JSONs encontrados: ${jsonFiles.length}`);
  const toProcess = jsonFiles.slice(0, limit);
  console.log(`A procesar: ${toProcess.length}`);

  let success = 0;
  let fail = 0;

  for (let i = 0; i < toProcess.length; i += 1) {
    const jsonPath = toProcess[i];
    const fileName = path.basename(jsonPath);

    process.stdout.write(`[${i + 1}/${toProcess.length}] ${fileName}... `);

    try {
      const raw = fs.readFileSync(jsonPath, "utf8");
      const record = JSON.parse(raw);

      const { cedula, fecha, result } = record;

      if (!cedula || !fecha || !result) {
        throw new Error("JSON inválido: falta cedula, fecha o result");
      }

      const artifacts = await generatePdfFromResult({
        result,
        cedula,
        fecha,
        outputDir,
      });

      success += 1;
      console.log(`OK -> ${artifacts.pdfPath}`);
    } catch (error) {
      fail += 1;
      console.log(`Error: ${String(error.message || error).slice(0, 120)}`);
    }

    if (i < toProcess.length - 1) {
      await delay(DELAY_MS);
    }
  }

  console.log("--- Resumen ---");
  console.log(`Exitosos: ${success}`);
  console.log(`Fallidos: ${fail}`);
  console.log(`Total procesados: ${toProcess.length}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});