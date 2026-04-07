const fs = require("fs");
const oracledb = require("oracledb");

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

async function main() {
  const startDate = getArg("start-date");
  const endDate = getArg("end-date");
  const modo = getArg("modo", "DIG_COBERTURA");
  const limit = Number(getArg("limit", "100"));

  if (!startDate || !endDate) {
    throw new Error("Se requieren --start-date y --end-date");
  }

  initOracleClient();

  const conn = await oracledb.getConnection({
    connectString: buildConnectString(),
    user: requiredEnv("ORACLE_USER"),
    password: requiredEnv("ORACLE_PASSWORD"),
  });

  try {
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

    const records = result.rows.map((row) => ({
      dig_id: row[0],
      tramite: row[1],
      cedula: row[2],
      es_menor: row[3],
      d1: row[4],
      d2: row[5],
      fecha: row[6],
    }));

    console.log(JSON.stringify(records));
  } finally {
    await conn.close();
  }
}

main().catch((error) => {
  console.error(`Error: ${error.message}`);
  process.exit(1);
});