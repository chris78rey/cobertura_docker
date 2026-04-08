const fs = require("fs");
const path = require("path");
const express = require("express");
const { spawn } = require("child_process");

const app = express();
const PORT = Number(process.env.PORT || 3000);

const REPO_DIR = path.resolve(__dirname, "..");
const WEB_DIR = path.join(REPO_DIR, "web", "batch", "public");
const OUTPUT_DIR = path.resolve(
  process.env.COBERTURA_OUTPUT_DIR || path.join(REPO_DIR, "output")
);
const UPLOAD_DIR = path.resolve(
  process.env.COBERTURA_UPLOAD_DIR || path.join(REPO_DIR, "uploads")
);
const HOST_OUTPUT_DIR = process.env.HOST_OUTPUT_DIR || "";

fs.mkdirSync(OUTPUT_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

app.use(express.json({ limit: "2mb" }));
app.use("/output", express.static(OUTPUT_DIR));
app.use(express.static(WEB_DIR));

let clients = [];
let runningBatch = null;

function broadcast(data) {
  const payload = `data: ${JSON.stringify(data)}\n\n`;
  clients.forEach((client) => client.res.write(payload));
}

function childEnv() {
  return {
    ...process.env,
    COBERTURA_OUTPUT_DIR: OUTPUT_DIR,
    COBERTURA_UPLOAD_DIR: UPLOAD_DIR,
  };
}

function spawnNodeScript(relativeScriptPath, args = []) {
  const scriptPath = path.join(REPO_DIR, relativeScriptPath);
  return spawn("node", [scriptPath, ...args], {
    cwd: REPO_DIR,
    env: childEnv(),
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function listOutputFiles() {
  if (!fs.existsSync(OUTPUT_DIR)) {
    return [];
  }

  const allowedExtensions = new Set([".pdf", ".json", ".svg"]);

  return fs
    .readdirSync(OUTPUT_DIR, { withFileTypes: true })
    .filter((item) => item.isFile())
    .map((item) => {
      const absolutePath = path.join(OUTPUT_DIR, item.name);
      const stat = fs.statSync(absolutePath);
      return {
        name: item.name,
        ext: path.extname(item.name).toLowerCase(),
        size: stat.size,
        updated_at: stat.mtime.toISOString(),
        url: `/output/${encodeURIComponent(item.name)}`,
      };
    })
    .filter((item) => allowedExtensions.has(item.ext))
    .sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));
}

app.get("/health", (_req, res) => {
  res.json({
    ok: true,
    port: PORT,
    output_dir: OUTPUT_DIR,
    upload_dir: UPLOAD_DIR,
    running_batch: Boolean(runningBatch),
  });
});

app.get("/api/config", (_req, res) => {
  res.json({
    success: true,
    output_dir_container: OUTPUT_DIR,
    output_dir_host_hint: HOST_OUTPUT_DIR,
    running_batch: Boolean(runningBatch),
  });
});

app.get("/api/output-files", (_req, res) => {
  res.json({
    success: true,
    files: listOutputFiles(),
  });
});

app.post("/api/query-records", (req, res) => {
  const {
    start_date,
    end_date,
    modo = "DIG_COBERTURA",
    limit = 20,
  } = req.body || {};

  const proc = spawnNodeScript("scripts/query_records.js", [
    `--start-date=${start_date}`,
    `--end-date=${end_date}`,
    `--modo=${modo}`,
    `--limit=${limit}`,
  ]);

  let stdout = "";
  let stderr = "";

  proc.stdout.on("data", (chunk) => {
    stdout += chunk.toString();
  });

  proc.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });

  proc.on("close", (code) => {
    try {
      if (code !== 0) {
        return res.status(500).json({
          success: false,
          error: stderr.trim() || `El proceso terminó con código ${code}`,
        });
      }

      const records = JSON.parse(stdout.trim() || "[]");
      return res.json({
        success: true,
        records,
      });
    } catch (error) {
      return res.status(500).json({
        success: false,
        error: `${error.message} | stdout=${stdout.slice(0, 500)} | stderr=${stderr.slice(0, 500)}`,
      });
    }
  });

  proc.on("error", (error) => {
    return res.status(500).json({
      success: false,
      error: error.message,
    });
  });
});

app.post("/api/process-batch", (req, res) => {
  if (runningBatch) {
    return res.status(409).json({
      success: false,
      error: "Ya existe un batch en ejecución.",
    });
  }

  const {
    start_date,
    end_date,
    modo = "DIG_COBERTURA",
    limit = 20,
  } = req.body || {};

  const proc = spawnNodeScript("scripts/batch_oracle.js", [
    `--start-date=${start_date}`,
    `--end-date=${end_date}`,
    `--modo=${modo}`,
    `--limit=${limit}`,
    `--output-dir=${OUTPUT_DIR}`,
  ]);

  runningBatch = {
    proc,
    killedByUser: false,
  };

  broadcast({
    type: "status",
    message: "Batch iniciado.",
  });

  proc.stdout.on("data", (chunk) => {
    const lines = chunk
      .toString()
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);

    lines.forEach((line) => {
      broadcast({ type: "log", message: line });
    });
  });

  proc.stderr.on("data", (chunk) => {
    const lines = chunk
      .toString()
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);

    lines.forEach((line) => {
      broadcast({ type: "error", message: line });
    });
  });

  proc.on("close", (code, signal) => {
    const killedByUser = runningBatch?.killedByUser || false;
    runningBatch = null;

    broadcast({
      type: "done",
      code,
      signal,
      killedByUser,
      files: listOutputFiles(),
    });
  });

  proc.on("error", (error) => {
    runningBatch = null;
    broadcast({
      type: "error",
      message: error.message,
    });
  });

  return res.json({
    success: true,
    output_dir: OUTPUT_DIR,
  });
});

app.post("/api/stop-batch", (_req, res) => {
  if (!runningBatch) {
    return res.status(404).json({
      success: false,
      error: "No hay batch en ejecución.",
    });
  }

  runningBatch.killedByUser = true;
  runningBatch.proc.kill("SIGTERM");

  setTimeout(() => {
    if (runningBatch) {
      runningBatch.proc.kill("SIGKILL");
    }
  }, 5000);

  return res.json({
    success: true,
    message: "Se solicitó detener el batch.",
  });
});

app.post("/api/fetch-json", (req, res) => {
  if (runningBatch) {
    return res.status(409).json({
      success: false,
      error: "Ya existe un batch en ejecución.",
    });
  }

  const {
    start_date,
    end_date,
    modo = "DIG_COBERTURA",
    limit = 20,
  } = req.body || {};

  const proc = spawnNodeScript("scripts/batch_fetch_json.js", [
    `--start-date=${start_date}`,
    `--end-date=${end_date}`,
    `--modo=${modo}`,
    `--limit=${limit}`,
    `--output-dir=${OUTPUT_DIR}`,
  ]);

  runningBatch = {
    proc,
    killedByUser: false,
  };

  broadcast({ type: "status", message: "Fetch JSON iniciado." });

  proc.stdout.on("data", (chunk) => {
    const lines = chunk
      .toString()
      .split("\n")
      .filter(Boolean);
    lines.forEach((line) => broadcast({ type: "log", message: line }));
  });

  proc.stderr.on("data", (chunk) => {
    const lines = chunk.toString().split("\n").filter(Boolean);
    lines.forEach((line) => broadcast({ type: "error", message: line }));
  });

  proc.on("close", (code, signal) => {
    runningBatch = null;
    broadcast({ type: "done", code, signal, killedByUser: runningBatch?.killedByUser || false });
  });

  proc.on("error", (error) => {
    runningBatch = null;
    broadcast({ type: "error", message: error.message });
  });

  return res.json({ success: true, output_dir: OUTPUT_DIR });
});

app.post("/api/render-pdf", (req, res) => {
  if (runningBatch) {
    return res.status(409).json({
      success: false,
      error: "Ya existe un batch en ejecución.",
    });
  }

  const { limit = 20 } = req.body || {};

  const proc = spawnNodeScript("scripts/batch_render_pdf.js", [
    `--input-dir=${OUTPUT_DIR}`,
    `--output-dir=${OUTPUT_DIR}`,
    `--limit=${limit}`,
  ]);

  runningBatch = {
    proc,
    killedByUser: false,
  };

  broadcast({ type: "status", message: "Render PDF iniciado." });

  proc.stdout.on("data", (chunk) => {
    const lines = chunk
      .toString()
      .split("\n")
      .filter(Boolean);
    lines.forEach((line) => broadcast({ type: "log", message: line }));
  });

  proc.stderr.on("data", (chunk) => {
    const lines = chunk.toString().split("\n").filter(Boolean);
    lines.forEach((line) => broadcast({ type: "error", message: line }));
  });

  proc.on("close", (code, signal) => {
    runningBatch = null;
    broadcast({ type: "done", code, signal, files: listOutputFiles() });
  });

  proc.on("error", (error) => {
    runningBatch = null;
    broadcast({ type: "error", message: error.message });
  });

  return res.json({ success: true, output_dir: OUTPUT_DIR });
});

app.get("/api/stream", (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();

  const client = {
    id: Date.now(),
    res,
  };

  clients.push(client);

  res.write(
    `data: ${JSON.stringify({
      type: "connected",
      running_batch: Boolean(runningBatch),
    })}\n\n`
  );

  req.on("close", () => {
    clients = clients.filter((item) => item.id !== client.id);
  });
});

app.get("/{*any}", (_req, res) => {
  res.sendFile(path.join(WEB_DIR, "index.html"));
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Servidor disponible en http://0.0.0.0:${PORT}`);
  console.log(`Output del contenedor: ${OUTPUT_DIR}`);
  if (HOST_OUTPUT_DIR) {
    console.log(`Output esperado en host: ${HOST_OUTPUT_DIR}`);
  }
});