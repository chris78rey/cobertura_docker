const fs = require("fs");
const oracledb = require("oracledb");
const { runSingle } = require("./query_live");
const { generatePdfFromResult } = require("./generate_pdf");

const DELAY_MS = 2000;
const MAX_RETRIES = 3;
const SHOULD_MARK_PROCESSED = /^true$/i.test(
  String(process.env.ORACLE_MARK_PROCESSED || "false")
);

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function getArg(name, fallback = "") {
  const prefix = `--${name}=`;
  const raw = process.argv.slice(2).find((item) => item.startsWith(prefix));
  return raw ? raw.slice(prefix.length) : fallback;
}

function requiredEnv(name) {
  const value = (process.env[name] || "").trim();
  if (!value) {
    throw new Error(`Falta la variable de entorno ${name}`);
  }
  return value;
}

function buildConnectString() {
  const full = (process.env.ORACLE_CONNECT_STRING || "").trim();
  if (full) {
    return full;
  }

  const host = (process.env.ORACLE_HOST || "").trim();
  const port = (process.env.ORACLE_PORT || "1521").trim();
  const sid = (process.env.ORACLE_SID || "").trim();
  const service = (process.env.ORACLE_SERVICE || "").trim();

  if (!host) {
    throw new Error(
      "Falta ORACLE_CONNECT_STRING o bien ORACLE_HOST junto con ORACLE_SID/ORACLE_SERVICE"
    );
  }

  if (sid) {
    return `(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=${host})(PORT=${port}))(CONNECT_DATA=(SID=${sid})))`;
  }

  if (service) {
    return `${host}:${port}/${service}`;
  }

  throw new Error(
    "Falta ORACLE_SID u ORACLE_SERVICE para construir la conexión Oracle"
  );
}

function initOracleClient() {
  const libDir = (
    process.env.ORACLE_CLIENT_LIB_DIR || "/opt/oracle/instantclient"
  ).trim();

  if (!fs.existsSync(libDir)) {
    throw new Error(`No existe ORACLE_CLIENT_LIB_DIR: ${libDir}`);
  }

  oracledb.initOracleClient({ libDir });
}

async function getOracleConnection() {
  initOracleClient();

  return oracledb.getConnection({
    connectString: buildConnectString(),
    user: requiredEnv("ORACLE_USER"),
    password: requiredEnv("ORACLE_PASSWORD"),
  });
}

async function queryRecords(conn, startDate, endDate, modo, limit = 50) {
  let query = "";
  const binds = {
    startDate,
    endDate,
    limit,
  };

  if (modo === "DIG_COBERTURA") {
    query = `
      SELECT DIG_ID,
             DIG_TRAMITE,
             DIG_CEDULA,
             DIG_MENOR_EDAD,
             DIG_DEPENDIENTE_01,
             DIG_DEPENDIENTE_02,
             TO_CHAR(DIG_FECHA_HASTA, 'YYYY-MM-DD') AS FECHA
        FROM DIGITALIZACION
       WHERE DIG_COBERTURA = 'N'
         AND DIG_FECHA_HASTA BETWEEN TO_DATE(:startDate, 'YYYY-MM-DD') AND TO_DATE(:endDate, 'YYYY-MM-DD')
         AND ROWNUM <= :limit
    `;
  } else {
    query = `
      SELECT DIG_ID,
             DIG_TRAMITE,
             DIG_CEDULA,
             DIG_MENOR_EDAD,
             DIG_DEPENDIENTE_01,
             DIG_DEPENDIENTE_02,
             TO_CHAR(DIG_FECHA_HASTA, 'YYYY-MM-DD') AS FECHA
        FROM DIGITALIZACION
       WHERE DIG_FECHA_HASTA BETWEEN TO_DATE(:startDate, 'YYYY-MM-DD') AND TO_DATE(:endDate, 'YYYY-MM-DD')
         AND ROWNUM <= :limit
    `;
  }

  const result = await conn.execute(query, binds);
  return result.rows;
}

async function markAsProcessed(conn, digId) {
  if (!SHOULD_MARK_PROCESSED) {
    return;
  }

  await conn.execute(
    `UPDATE DIGITALIZACION SET DIG_COBERTURA = 'S' WHERE DIG_ID = :digId`,
    { digId },
    { autoCommit: false }
  );
  await conn.commit();
}

async function queryWithRetry(cedula, fecha, retries = MAX_RETRIES) {
  for (let i = 0; i < retries; i += 1) {
    try {
      const result = await runSingle(cedula, fecha);
      if (result.response?.success === "success") {
        return result;
      }
      if (i < retries - 1) {
        await delay(DELAY_MS * Math.pow(2, i));
      }
    } catch (error) {
      if (
        (error.message.includes("503") || error.message.includes("RSC")) &&
        i < retries - 1
      ) {
        await delay(DELAY_MS * Math.pow(2, i));
      } else {
        throw error;
      }
    }
  }

  return null;
}

async function main() {
  const cedulaArg = getArg("cedula");
  const fechaArg = getArg("fecha");
  const startDate = getArg("start-date", "2026-04-01");
  const endDate = getArg("end-date", "2026-04-01");
  const modo = getArg("modo", "DIG_COBERTURA");
  const limit = Number(getArg("limit", "50"));
  const outputDir =
    getArg("output-dir") ||
    process.env.COBERTURA_OUTPUT_DIR ||
    "output";

  if (cedulaArg && fechaArg) {
    console.log(
      `Single query: cedula=${cedulaArg}, fecha=${fechaArg}, output=${outputDir}`
    );

    try {
      const result = await queryWithRetry(cedulaArg, fechaArg);
      if (result?.response?.success === "success") {
        await generatePdfFromResult({
          result,
          cedula: cedulaArg,
          fecha: fechaArg,
          outputDir,
        });
        console.log("OK");
        process.exit(0);
      } else {
        console.log("Sin cobertura o fallido");
        process.exit(1);
      }
    } catch (error) {
      console.log(`Error: ${error.message}`);
      process.exit(1);
    }

    return;
  }

  console.log(
    `Batch Oracle → Portal MSP (limit=${limit}, start=${startDate}, end=${endDate}, modo=${modo}, output=${outputDir}, markProcessed=${SHOULD_MARK_PROCESSED})`
  );

  let conn;

  try {
    conn = await getOracleConnection();
    const records = await queryRecords(conn, startDate, endDate, modo, limit);

    console.log(`Registros a procesar: ${records.length}`);

    let success = 0;
    let fail = 0;

    for (let i = 0; i < records.length; i += 1) {
      const [digId, tramite, cedula, _esMenor, _d1, _d2, fecha] = records[i];

      process.stdout.write(`[${i + 1}/${records.length}] ${tramite} (${cedula})... `);

      try {
        const result = await queryWithRetry(cedula, fecha);

        if (result?.response?.success === "success") {
          await generatePdfFromResult({
            result,
            cedula,
            fecha,
            outputDir,
          });

          await markAsProcessed(conn, digId);

          success += 1;
          console.log("OK");
        } else {
          fail += 1;
          console.log("Sin cobertura o fallido");
        }
      } catch (error) {
        fail += 1;
        console.log(`Error: ${String(error.message || error).slice(0, 120)}`);
      }

      if (i < records.length - 1) {
        await delay(DELAY_MS);
      }
    }

    console.log("--- Resumen ---");
    console.log(`Exitosos: ${success}`);
    console.log(`Fallidos: ${fail}`);
    console.log(`Total: ${records.length}`);
  } finally {
    if (conn) {
      await conn.close();
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});