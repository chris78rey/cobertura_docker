const fs = require("fs");
const path = require("path");
const PDFDocument = require("pdfkit");
const SVGtoPDF = require("svg-to-pdfkit");

const PAGE_WIDTH = 842;
const PAGE_HEIGHT = 595;
const REPORT_FORCE_BOLD = false;

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i += 1) {
    const key = argv[i];
    const value = argv[i + 1];
    if (key.startsWith("--")) {
      args[key.slice(2)] = value;
      i += 1;
    }
  }
  return args;
}

function safeFilename(name) {
  return String(name || "")
    .replace(/[^a-z0-9_\-\s]/gi, "_")
    .replace(/\s+/g, "_")
    .slice(0, 200);
}

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function formatCoverageDate(fechaIso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(fechaIso || ""))) {
    return fechaIso || "";
  }
  const date = new Date(`${fechaIso}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) {
    return fechaIso;
  }
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    day: "2-digit",
    month: "long",
    year: "numeric",
  }).format(date);
}

function resolveBaseName(cedula, fecha, outputName = "") {
  if (outputName) {
    return safeFilename(outputName);
  }
  return `cobertura_${safeFilename(cedula)}_${safeFilename(fecha)}`;
}

function parsePrivados(data) {
  const source =
    data && data.coberturaPrivada && data.coberturaPrivada.RegistrosAsegurados
      ? data.coberturaPrivada.RegistrosAsegurados.RegistroAsegurado
      : [];

  if (!source) {
    return [];
  }
  if (Array.isArray(source)) {
    return source;
  }
  return [source];
}

function escapeXml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function svgAssetHref(outDir, fileName) {
  const absoluteAssetPath = path.resolve("assets", fileName);
  if (!fs.existsSync(absoluteAssetPath)) {
    return "";
  }
  return path.relative(outDir, absoluteAssetPath).replace(/\\/g, "/");
}

function wrapText(text, width, fontSize) {
  const raw = String(text || "-");
  const parts = raw.split(/\n/);
  const maxChars = Math.max(8, Math.floor(width / Math.max(1, fontSize * 0.55)));
  const lines = [];
  for (const part of parts) {
    const words = part.split(/\s+/).filter(Boolean);
    if (!words.length) {
      lines.push("");
      continue;
    }
    let current = words[0];
    for (let index = 1; index < words.length; index += 1) {
      const candidate = `${current} ${words[index]}`;
      if (candidate.length <= maxChars) {
        current = candidate;
      } else {
        lines.push(current);
        current = words[index];
      }
    }
    lines.push(current);
  }
  return lines;
}

function svgText({
  text,
  x,
  y,
  size = 10,
  bold = false,
  anchor = "start",
  width = 0,
  lineHeight = 1.2,
  fill = "#000000",
}) {
  const effectiveBold = bold || REPORT_FORCE_BOLD;
  const lines = width > 0 ? wrapText(text, width, size) : String(text || "").split(/\n/);
  const tspans = lines
    .map((line, index) => {
      const dy = index === 0 ? 0 : size * lineHeight;
      return `<tspan x="${x}" dy="${dy}">${escapeXml(line)}</tspan>`;
    })
    .join("");
  return `<text x="${x}" y="${y}" font-family="Helvetica" font-size="${size}" font-weight="${
    effectiveBold ? "700" : "400"
  }" text-anchor="${anchor}" fill="${fill}">${tspans}</text>`;
}

function estimateRowHeight(row, widths, fontSize, lineHeight) {
  let maxLines = 1;
  for (let i = 0; i < row.length; i += 1) {
    const cellLines = wrapText(String(row[i] || "-"), widths[i], fontSize).length;
    if (cellLines > maxLines) maxLines = cellLines;
  }
  return maxLines * fontSize * lineHeight + 6;
}

function paginateRows(rows, rowHeights, maxContentHeight, headerHeight) {
  const pages = [];
  let cursor = 0;
  while (cursor < rows.length) {
    let used = headerHeight;
    const pageRows = [];
    const pageHeights = [];
    while (cursor < rows.length) {
      const nextHeight = rowHeights[cursor];
      if (pageRows.length > 0 && used + nextHeight > maxContentHeight) {
        break;
      }
      pageRows.push(rows[cursor]);
      pageHeights.push(nextHeight);
      used += nextHeight;
      cursor += 1;
      if (pageRows.length === 1 && used > maxContentHeight) {
        break;
      }
    }
    pages.push({ rows: pageRows, rowHeights: pageHeights });
  }
  if (!pages.length) {
    pages.push({ rows: [], rowHeights: [] });
  }
  return pages;
}

function loadSvgLayout() {
  return {
    mspLogo: { x: 30, y: 22, width: 76, height: 28 },
    rpISLogo: { x: 740, y: 22, width: 76, height: 28 },
    escudo: { x: 390, y: 18, width: 62, height: 36 },
    headerLineY: 58,
    contentStartY: 70,
    contentEndY: 500,
    tableStartY: 90,
  };
}

function buildFooterImages(outDir) {
  const footerLogos = ["logomsp.jpg", "mininterior.jpg", "mindefensa.jpg", "iess.jpg", "issfa.jpg", "isspol.jpg"];
  const footerSizes = [
    [76, 22],
    [76, 22],
    [76, 22],
    [46, 22],
    [46, 22],
    [46, 22],
  ];

  let footerX = PAGE_WIDTH / 2 - 205;
  const footerImages = [];
  for (let index = 0; index < footerLogos.length; index += 1) {
    const href = svgAssetHref(outDir, footerLogos[index]);
    const [width, height] = footerSizes[index];
    if (href) {
      footerImages.push(`<image href="${escapeXml(href)}" x="${footerX}" y="${PAGE_HEIGHT - 99}" width="${width}" height="${height}"/>`);
    } else {
      footerImages.push(`<rect x="${footerX}" y="${PAGE_HEIGHT - 99}" width="${width}" height="${height}" fill="none" stroke="#000" stroke-width="0.8"/>`);
    }
    footerX += width + 16;
  }
  return footerImages;
}

function buildSvgPage({
  body,
  pageNumber,
  totalPages,
  layout,
  outDir,
}) {
  const mspHref = svgAssetHref(outDir, "logomsp.jpg");
  const rpisHref = svgAssetHref(outDir, "logorpis.jpg");
  const escudoHref =
    svgAssetHref(outDir, "escudo_ec.png") || svgAssetHref(outDir, "escudo_ec.jpg") || svgAssetHref(outDir, "escudo_ec.jpeg");
  const footerImages = buildFooterImages(outDir);

  const escudoScale = 0.84;
  const escudoWidth = layout.escudo.width * escudoScale;
  const escudoHeight = layout.escudo.height * escudoScale;
  const escudoX = layout.escudo.x + (layout.escudo.width - escudoWidth) / 2;
  const escudoY = layout.escudo.y + (layout.escudo.height - escudoHeight) / 2;

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${PAGE_WIDTH}" height="${PAGE_HEIGHT}" viewBox="0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}">
  <line x1="20" y1="${layout.headerLineY}" x2="${PAGE_WIDTH - 20}" y2="${layout.headerLineY}" stroke="#000" stroke-width="1.1"/>
  ${mspHref ? `<image href="${escapeXml(mspHref)}" x="${layout.mspLogo.x}" y="${layout.mspLogo.y}" width="${layout.mspLogo.width}" height="${layout.mspLogo.height}"/>` : ""}
  ${rpisHref ? `<image href="${escapeXml(rpisHref)}" x="${layout.rpISLogo.x}" y="${layout.rpISLogo.y}" width="${layout.rpISLogo.width}" height="${layout.rpISLogo.height}"/>` : ""}
  ${escudoHref ? `<image href="${escapeXml(escudoHref)}" x="${escudoX}" y="${escudoY}" width="${escudoWidth}" height="${escudoHeight}" opacity="0.62"/>` : `<rect x="${layout.escudo.x}" y="${layout.escudo.y}" width="${layout.escudo.width}" height="${layout.escudo.height}" fill="none" stroke="#000" stroke-width="1"/>${svgText({ text: "EC", x: layout.escudo.x + layout.escudo.width / 2, y: layout.escudo.y + layout.escudo.height / 2 + 5, size: 13, bold: true, anchor: "middle" })}`}

  ${body}

  <line x1="20" y1="${PAGE_HEIGHT - 108}" x2="${PAGE_WIDTH - 20}" y2="${PAGE_HEIGHT - 108}" stroke="#000" stroke-width="1.1"/>
  ${footerImages.join("\n")}
  <line x1="20" y1="${PAGE_HEIGHT - 76}" x2="${PAGE_WIDTH - 20}" y2="${PAGE_HEIGHT - 76}" stroke="#000" stroke-width="1.1"/>
  ${svgText({ text: `${pageNumber} / ${totalPages}`, x: PAGE_WIDTH / 2, y: PAGE_HEIGHT - 61, size: 7.2, anchor: "middle" })}
  ${svgText({ text: "Plataforma Gubernamental de Desarrollo Social", x: PAGE_WIDTH - 34, y: PAGE_HEIGHT - 69, size: 6.8, anchor: "end" })}
  ${svgText({ text: "Av. Quitumbe Nan y Amaru Nan", x: PAGE_WIDTH - 34, y: PAGE_HEIGHT - 57, size: 6.8, anchor: "end" })}
  ${svgText({ text: "Telf: 593 (2) 3814400  |  www.msp.gob.ec", x: PAGE_WIDTH - 34, y: PAGE_HEIGHT - 45, size: 6.8, anchor: "end" })}
</svg>`;
}

function generateSvgFromResult({ result, cedula, fecha, outputName = "", outputDir = "output" }) {
  const data = result.response.data;
  const seguros =
    data && data.coberturaSalud && data.coberturaSalud.CoberturaSeguros
      ? data.coberturaSalud.CoberturaSeguros.aseguradora || []
      : [];
  const privados = parsePrivados(data);

  const outDir = path.resolve(outputDir);
  ensureDir(outDir);
  const baseName = resolveBaseName(cedula, fecha, outputName);
  const layout = loadSvgLayout();

  const nombre = seguros.find((item) => item.Nombre)?.Nombre || "";

  const mspHref = svgAssetHref(outDir, "logomsp.jpg");
  const rpisHref = svgAssetHref(outDir, "logorpis.jpg");
  const escudoHref =
    svgAssetHref(outDir, "escudo_ec.png") || svgAssetHref(outDir, "escudo_ec.jpg") || svgAssetHref(outDir, "escudo_ec.jpeg");

  const privadosConFinanciador = privados.filter((item) => String(item && item.NombreFinanciador ? item.NombreFinanciador : "").trim());
  const showPrivateTable = privadosConFinanciador.length > 0;
  const privateRows = showPrivateTable
    ? privadosConFinanciador.map((item) => [
        item.RucEmpresa || "",
        item.NombreFinanciador || "",
        item.IdentificacionBeneficiario || "",
        item.NombreBeneficiario || "",
        item.ApellidosBeneficiario || "",
      ])
    : [];

  const segurosRows = (seguros.length ? seguros : [{
    NombreInstitucion: "-",
    TipoSeguro: "Servicio no disponible",
    MensajeServicioExterno: "Servicio no disponible",
    EstadoCobertura: "Servicio no disponible",
  }]).map((item) => [
    item.NombreInstitucion || "",
    item.TipoSeguro || "Servicio no disponible",
    item.MensajeServicioExterno || "Servicio no disponible",
    item.EstadoCobertura || "Servicio no disponible",
  ]);

  const segurosWidths = [92, 188, 255, 195];
  const segurosHeaderHeight = 26;
  const segurosBodyFont = 7.1;
  const segurosLineWidth = 0.55;
  const segurosRowHeights = segurosRows.map((row) => estimateRowHeight(row, segurosWidths, segurosBodyFont, 31));

  const privadosWidths = [104, 248, 150, 105, 108];
  const privadosHeaderHeight = 20;
  const privadosBodyFont = 6.9;
  const privadosLineWidth = 0.55;
  const privadosRowHeights = showPrivateTable
    ? privateRows.map((row) => estimateRowHeight(row, privadosWidths, privadosBodyFont, 19))
    : [];

  const maxContentHeight = PAGE_HEIGHT - 130;
  const segurosPages = paginateRows(segurosRows, segurosRowHeights, maxContentHeight, segurosHeaderHeight + 40);
  const privatePages = showPrivateTable
    ? paginateRows(privateRows, privadosRowHeights, maxContentHeight, privadosHeaderHeight + 40)
    : [{ rows: [], rowHeights: [] }];

  const totalPages = Math.max(segurosPages.length, privatePages.length, 1);
  const svgPaths = [];

  for (let pageIdx = 0; pageIdx < totalPages; pageIdx += 1) {
    const sPage = segurosPages[pageIdx] || { rows: [], rowHeights: [] };
    const pPage = privatePages[pageIdx] || { rows: [], rowHeights: [] };

    let bodyContent = `
      ${svgText({ text: "CONSULTA DE COBERTURA DE SALUD", x: PAGE_WIDTH / 2, y: 72, size: 14, bold: true, anchor: "middle" })}
      ${svgText({ text: `Cédula: ${cedula}    Fecha: ${formatCoverageDate(fecha)}`, x: PAGE_WIDTH / 2, y: 88, size: 9, anchor: "middle" })}
      ${svgText({ text: `Generado: ${new Date().toISOString()}`, x: PAGE_WIDTH - 34, y: 88, size: 7, anchor: "end" })}
    `;

    if (nombre) {
      bodyContent += `${svgText({ text: `Titular: ${nombre}`, x: 34, y: 108, size: 9 })}`;
    }

    bodyContent += `${svgText({ text: "COBERTURA SALUD", x: 34, y: 128, size: 10, bold: true })}`;

    if (seguros.length === 0) {
      bodyContent += `${svgText({ text: "No se encontró cobertura de salud.", x: 34, y: 145, size: 9 })}`;
    } else {
      bodyContent += `
        <rect x="30" y="130" width="${PAGE_WIDTH - 60}" height="${segurosHeaderHeight}" fill="#e8e8e8" stroke="#000" stroke-width="0.5"/>
        ${svgText({ text: "Institución", x: 34, y: 143, size: 7.5, bold: true })}
        ${svgText({ text: "Tipo de Seguro", x: 126, y: 143, size: 7.5, bold: true })}
        ${svgText({ text: "Mensaje", x: 314, y: 143, size: 7.5, bold: true })}
        ${svgText({ text: "Estado", x: 649, y: 143, size: 7.5, bold: true })}
      `;

      let yOffset = 130 + segurosHeaderHeight;
      for (let ri = 0; ri < sPage.rows.length; ri += 1) {
        const row = sPage.rows[ri];
        const rowH = sPage.rowHeights[ri];
        if (ri % 2 === 0) {
          bodyContent += `<rect x="30" y="${yOffset}" width="${PAGE_WIDTH - 60}" height="${rowH}" fill="#f8f8f8" stroke="#000" stroke-width="0.3"/>`;
        }
        bodyContent += svgText({ text: String(row[0] || "-"), x: 34, y: yOffset + 10, size: segurosBodyFont, width: segurosWidths[0] - 4 });
        bodyContent += svgText({ text: String(row[1] || "-"), x: 126, y: yOffset + 10, size: segurosBodyFont, width: segurosWidths[1] - 4 });
        bodyContent += svgText({ text: String(row[2] || "-"), x: 314, y: yOffset + 10, size: segurosBodyFont, width: segurosWidths[2] - 4 });
        bodyContent += svgText({ text: String(row[3] || "-"), x: 649, y: yOffset + 10, size: segurosBodyFont, width: segurosWidths[3] - 4 });
        yOffset += rowH;
      }
    }

    if (showPrivateTable) {
      const privateTableY = yOffset + 20;
      bodyContent += `${svgText({ text: "COBERTURA PRIVADA", x: 34, y: privateTableY, size: 10, bold: true })}`;

      bodyContent += `
        <rect x="30" y="${privateTableY + 14}" width="${PAGE_WIDTH - 60}" height="${privadosHeaderHeight}" fill="#e8e8e8" stroke="#000" stroke-width="0.5"/>
        ${svgText({ text: "RUC", x: 34, y: privateTableY + 27, size: 7.5, bold: true })}
        ${svgText({ text: "Financiador", x: 138, y: privateTableY + 27, size: 7.5, bold: true })}
        ${svgText({ text: "Identificación", x: 386, y: privateTableY + 27, size: 7.5, bold: true })}
        ${svgText({ text: "Nombres", x: 536, y: privateTableY + 27, size: 7.5, bold: true })}
        ${svgText({ text: "Apellidos", x: 641, y: privateTableY + 27, size: 7.5, bold: true })}
      `;

      let pyOffset = privateTableY + 14 + privadosHeaderHeight;
      for (let ri = 0; ri < pPage.rows.length; ri += 1) {
        const row = pPage.rows[ri];
        const rowH = pPage.rowHeights[ri];
        if (ri % 2 === 0) {
          bodyContent += `<rect x="30" y="${pyOffset}" width="${PAGE_WIDTH - 60}" height="${rowH}" fill="#f8f8f8" stroke="#000" stroke-width="0.3"/>`;
        }
        bodyContent += svgText({ text: String(row[0] || "-"), x: 34, y: pyOffset + 10, size: privadosBodyFont, width: privadosWidths[0] - 4 });
        bodyContent += svgText({ text: String(row[1] || "-"), x: 138, y: pyOffset + 10, size: privadosBodyFont, width: privadosWidths[1] - 4 });
        bodyContent += svgText({ text: String(row[2] || "-"), x: 386, y: pyOffset + 10, size: privadosBodyFont, width: privadosWidths[2] - 4 });
        bodyContent += svgText({ text: String(row[3] || "-"), x: 536, y: pyOffset + 10, size: privadosBodyFont, width: privadosWidths[3] - 4 });
        bodyContent += svgText({ text: String(row[4] || "-"), x: 641, y: pyOffset + 10, size: privadosBodyFont, width: privadosWidths[4] - 4 });
        pyOffset += rowH;
      }
    }

    const svg = buildSvgPage({
      body: bodyContent,
      pageNumber: pageIdx + 1,
      totalPages,
      layout,
      outDir,
    });

    const svgPath = path.join(outDir, `${baseName}_page${pageIdx + 1}.svg`);
    fs.writeFileSync(svgPath, svg, "utf8");
    svgPaths.push(svgPath);
  }

  return { svgPath: svgPaths[0], svgPaths };
}

async function renderPdfFromSvg({ svgPath, svgPaths, pdfPath }) {
  const pages = Array.isArray(svgPaths) && svgPaths.length ? svgPaths : [svgPath];
  const doc = new PDFDocument({
    size: "A4",
    layout: "landscape",
    margin: 0,
  });
  const stream = fs.createWriteStream(pdfPath);
  doc.pipe(stream);

  for (let index = 0; index < pages.length; index += 1) {
    if (index > 0) {
      doc.addPage({ size: "A4", layout: "landscape", margin: 0 });
    }
    const currentSvgPath = pages[index];
    const svgSource = fs.readFileSync(currentSvgPath, "utf8");
    SVGtoPDF(doc, svgSource, 0, 0, {
      assumePt: true,
      width: PAGE_WIDTH,
      height: PAGE_HEIGHT,
      imageCallback: (href) => path.resolve(path.dirname(currentSvgPath), String(href || "")),
    });
  }

  doc.end();
  await new Promise((resolve, reject) => {
    stream.on("finish", resolve);
    stream.on("error", reject);
  });
}

async function main() {
  const args = parseArgs(process.argv);
  if (!args.cedula || !args.fecha) {
    throw new Error("Usa --cedula y --fecha.");
  }

  const { runSingle } = require("./query_live");

  let result;
  if (args.input_json) {
    const sourcePath = path.resolve(args.input_json);
    if (!fs.existsSync(sourcePath)) {
      throw new Error(`No existe input_json: ${sourcePath}`);
    }
    result = JSON.parse(fs.readFileSync(sourcePath, "utf8"));
  } else {
    result = await runSingle(args.cedula, args.fecha);
  }

  const artifacts = await generatePdfFromResult({
    result,
    cedula: args.cedula,
    fecha: args.fecha,
    outputName: args.output_name || "",
  });
  console.log(JSON.stringify(artifacts, null, 2));
}

async function generatePdfFromResult({ result, cedula, fecha, outputName = "", outputDir = "output" }) {
  if (!result || !result.response || !result.response.data) {
    throw new Error("Resultado invalido para generar PDF.");
  }
  if (!cedula || !fecha) {
    throw new Error("Se requiere cedula y fecha para generar PDF.");
  }

  const data = result.response.data;
  const seguros =
    data && data.coberturaSalud && data.coberturaSalud.CoberturaSeguros
      ? data.coberturaSalud.CoberturaSeguros.aseguradora || []
      : [];
  const privados = parsePrivados(data);

  const outDir = path.resolve(outputDir);
  ensureDir(outDir);
  const baseName = resolveBaseName(cedula, fecha, outputName);
  const pdfPath = path.join(outDir, `${baseName}.pdf`);
  const jsonPath = path.join(outDir, `${baseName}.json`);
  const { svgPath, svgPaths } = generateSvgFromResult({ result, cedula, fecha, outputName, outputDir });
  await renderPdfFromSvg({ svgPath, svgPaths, pdfPath });

  fs.writeFileSync(jsonPath, JSON.stringify(result, null, 2), "utf8");
  return { pdfPath, jsonPath, svgPath, svgPaths };
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}

module.exports = {
  safeFilename,
  generatePdfFromResult,
};