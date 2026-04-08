---
name: estado-y-proximos
description: Estado actual y próximos pasos del proyecto Cobertura Docker. Use para verificar qué está implementado, qué falta, qué está bloqueado, y cuál debe ser el siguiente paso exacto.
---

# Estado Actual y Próximos Pasos

## Implementado

| Componente | Estado |
|------------|--------|
| Dockerfile + docker-compose | ✅ |
| server/app.js (API + UI) | ✅ |
| batch_fetch_json.js | ✅ |
| batch_render_pdf.js | ✅ |
| Oracle connection (query_records.js) | ✅ |
| Portal MSP query (query_live.js) | ✅ |
| PDF generation (generate_pdf.js) | ✅ |
| Límites de recursos Docker | ✅ |
| Logs rotation | ✅ |

## Pendiente

1. **UI web** - Actualizar para dos fases (fetch JSON + render PDF)
2. **Documentación** - Crear 00_RESUMEN_EJECUTIVO.md, 04_ESTADO_ACTUAL.md, etc.
3. **Assets** - Carpeta `assets/` con logos para PDFs completos
4. **Testing** - Prueba completa end-to-end en Docker

## Siguiente paso lógico

Probar el batch two-phase en Docker:
1. `docker compose up -d`
2. `curl http://localhost:3000/api/query-records` con fecha range pequeño
3. `curl -X POST http://localhost:3000/api/fetch-json` con limit=3
4. Verificar JSONs en `docker-data/output/`
5. `curl -X POST http://localhost:3000/api/render-pdf`
6. Verificar PDFs generados