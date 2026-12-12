---
name: bk-kpi-horas-ideales
description: Compara las horas reales trabajadas y las horas programadas de Reloj CR (MCP) contra las horas ideales que justifica la venta del día en Burger King. Úsela cuando pregunten cuántas horas de más o de menos se trabajaron frente a las ventas, cumplimiento del cronograma vs. ideal, o dónde recortar o reforzar horas esta semana.
---

# KPI: Horas reales vs. ideales (Burger King + Reloj CR)

Responde la pregunta operativa clave de un gerente de distrito o tienda: **«Con lo que vendimos, ¿cuántas horas-hombre debimos haber trabajado?»** Compara tres curvas:
1. **Programadas** (cronograma aprobado en Reloj CR).
2. **Reales netas** (marcaciones del kiosco en Reloj CR).
3. **Ideales** (calculadas según las ventas y la guía de despliegue o meta de SPLH).

> Basada en *staff-scheduler* y *shift-schedule-builder*, conectada al cronograma y marcaciones de Reloj CR.

## 1. Datos que descarga automáticamente de Reloj CR (MCP)

Use el conector **Reloj CR**:
- `horas_semanales` con `detalle_por_dia: true` para cada semana del período (trae tanto `programado` como `neto` por empleado y día).

## 2. Variables faltantes que debe solicitar al usuario

Reloj CR no conoce ventas ni la matriz de despliegue de la marca. Solicite al usuario:

- **Obligatoria 1:** `ventas_dia` (ventas netas por día del POS) — o `ventas_hora` si desea cálculo exacto hora por hora contra la guía de despliegue.
- **Obligatoria 2 (una de las dos):**
  - `guia_despliegue`: tabla de cuántas personas requiere la tienda según el tramo de venta por hora (`[{"ventas_hasta": 200000, "personas": 2}, ...]`), **o**
  - `meta_splh`: meta de SPLH de la tienda (entonces `horas_ideales = ventas_dia ÷ meta_splh`).
- **Opcionales:**
  - `horas_fijas_dia`: piso mínimo operativo diario (ej. apertura + cierre con gerente).
  - `costo_hora` y `factor_prestacional`: para valorizar en dinero el desvío (`costo_desvio`).

## 3. Flujo de ejecución

1. Descargue `horas_semanales` (`detalle_por_dia: true`) desde Reloj CR y guárdelo en `reloj.json`.
2. Solicite las variables faltantes y arme `externos.json`:
   ```json
   {
     "moneda": "COP",
     "tiendas": {
       "Buenavista": {
         "ventas_dia": { "2026-11-16": 7800000, "2026-11-17": 7250000 }
       }
     },
     "meta_splh": 110000,
     "costo_hora": { "Gerente Junior": 14300, "default": 8340 },
     "factor_prestacional": 0.52
   }
   ```
3. Verifique faltantes:
   ```bash
   python3 scripts/bk_kpi.py faltantes ideal --reloj reloj.json --externos externos.json
   ```
4. Ejecute el cálculo:
   ```bash
   python3 scripts/bk_kpi.py ideal --reloj reloj.json --externos externos.json --json --csv ideal_diario.csv
   ```

## 4. Formato de salida ejecutiva

1. **Resumen del período:** Horas reales vs. programadas vs. ideales, desvío neto (`real_vs_ideal` en horas) y su valor en dinero (`costo_desvio`).
2. **Diagnóstico de causa:**
   - **Sobreprogramación:** si `programadas > ideales`, el cronograma se armó por encima de la venta esperada.
   - **Desviación en ejecución:** si `reales > programadas`, el piso se pasó del cronograma aprobado (revise `bk-kpi-fuga-horas`).
   - **Subcobertura:** si `reales < ideales`, faltaron manos (riesgo de tiempos lentos o pérdida de ventas).
3. **Tabla diaria** destacando los 2–3 días con mayor desvío positivo o negativo.

## Reglas estrictas
- Indique el método usado (`guía por hora` o `ventas ÷ meta SPLH`).
- Si hay días sin ventas informadas (`dias_sin_ideal`), exclúyalos del total comparado y lístelos.
