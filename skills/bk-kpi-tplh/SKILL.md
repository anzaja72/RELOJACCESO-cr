---
name: bk-kpi-tplh
description: Calcula el TPLH (Transactions Per Labor Hour / transacciones por hora-hombre) y el ticket promedio de tiendas Burger King cruzando las horas netas trabajadas de Reloj CR (MCP) con los tickets diarios del POS. Úsela cuando pregunten por órdenes o transacciones por hora-hombre, ritmo de atención del equipo, TPLH o productividad por volumen de clientes.
---

# KPI: TPLH · Transacciones por hora-hombre (Burger King + Reloj CR)

Mide cuántos clientes/órdenes atiende la tienda por cada hora-hombre neta trabajada, aislando el efecto de inflación de precios o combos caros:

$$\text{TPLH} = \frac{\text{Transacciones (tickets)}}{\text{Horas-hombre netas trabajadas}}, \qquad \text{Ticket promedio} = \frac{\text{Ventas netas}}{\text{Transacciones}}$$

> Basada en *daily-pulse* y métricas operativas QSR, conectada a las marcaciones netas de Reloj CR.

## 1. Datos que descarga automáticamente de Reloj CR (MCP)

Use el conector **Reloj CR**:
- `listar_sedes` (si se analizan múltiples tiendas).
- `horas_semanales` con `detalle_por_dia: true` para las semanas del período.

## 2. Variables faltantes que debe solicitar al usuario

Reloj CR **no registra transacciones ni ventas del POS**. Antes de ejecutar, pida al usuario lo que falte:

- **Obligatoria:** `transacciones_dia` — Número de transacciones/tickets/órdenes diarias por tienda (`{"AAAA-MM-DD": cantidad}`).
- **Opcionales:**
  - `ventas_dia`: ventas netas diarias sin IVA (para calcular el **ticket promedio** junto al TPLH).
  - `meta_tplh`: meta de transacciones por hora-hombre de la tienda.
  - `incluir_responsables`: `true` o `false` (si excluye gerente/coordinador).

## 3. Flujo de ejecución

1. Descargue `horas_semanales` (`detalle_por_dia: true`) desde Reloj CR y guárdelo en `reloj.json`.
2. Recolecte `transacciones_dia` (y opcionales) del usuario y arme `externos.json`:
   ```json
   {
     "moneda": "COP",
     "tiendas": {
       "Buenavista": {
         "transacciones_dia": { "2026-11-16": 285, "2026-11-17": 264 },
         "ventas_dia": { "2026-11-16": 7800000, "2026-11-17": 7250000 }
       }
     },
     "meta_tplh": 4.0
   }
   ```
3. Valide variables faltantes:
   ```bash
   python3 scripts/bk_kpi.py faltantes tplh --reloj reloj.json --externos externos.json
   ```
4. Ejecute el cálculo:
   ```bash
   python3 scripts/bk_kpi.py tplh --reloj reloj.json --externos externos.json --json --csv tplh_detalle.csv
   ```

## 4. Formato de salida ejecutiva

1. **Resumen por tienda:** TPLH consolidado (tx/h), total de transacciones, total de horas netas, comparación vs. `meta_tplh` (si existe) y ticket promedio (si se dieron ventas).
2. **Lectura operativa:**
   - Si el TPLH cae mientras el SPLH sube, explique que el ticket promedio está sosteniendo la venta pero el tráfico por hora bajó (o sobran horas).
   - Si el TPLH es muy alto (> meta) en días específicos, advierta posible saturación de cocina/caja y riesgo en tiempos de servicio.
3. **Calidad de datos:** reporte cualquier día sin transacciones o con incidencias de marcación en Reloj CR.

## Reglas estrictas
- No estime transacciones a partir de ventas ni invente tickets promedio.
- Las horas son siempre las horas netas trabajadas registradas en Reloj CR.
