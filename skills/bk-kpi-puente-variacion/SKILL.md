---
name: bk-kpi-puente-variacion
description: Descompone la variación del costo laboral y del Labor % frente al presupuesto en tiendas Burger King en tres efectos exactos (ventas/volumen, horas/eficiencia y tarifa/mix) usando Reloj CR (MCP) y los datos de plan/POS. Úsela cuando pregunten por qué subió o bajó el Labor % frente al presupuesto, qué parte fue caída de ventas vs. exceso de horas, o para explicar desviaciones semanales/mensuales de P&L.
---

# KPI: Puente de variación del costo laboral (Burger King + Reloj CR)

Separa con reconciliación matemática exacta (**cuadra al 100 %**) por qué cambió el costo laboral y el `Labor %` entre el plan (AOP/presupuesto) y el resultado real:

$$\Delta\text{Costo} = \underbrace{\text{Efecto Ventas (volumen)}}_{\text{horas permitidas por venta real}} + \underbrace{\text{Efecto Horas (eficiencia)}}_{\text{horas reales vs. permitidas}} + \underbrace{\text{Efecto Tarifa (mix/extras)}}_{\text{costo/h real vs. plan}}$$

> Basada en *qsr-weekly-pl-storyteller* y *variance-bridge-analyzer*, usando las horas reales y programadas de Reloj CR.

## 1. Datos que descarga automáticamente de Reloj CR (MCP)

Use el conector **Reloj CR**:
- `horas_semanales` con `detalle_por_dia: true` para todas las semanas del período (entrega `trabajadas_netas_h` reales y `programadas_h`, además de distinguir responsables fijos vs. equipo variable).

## 2. Variables faltantes que debe solicitar al usuario

Reloj CR no tiene presupuesto ni ventas. Solicite al usuario:

- **Obligatoria 1:** `ventas_dia` — Ventas netas reales del período (o total numérico).
- **Obligatoria 2:** `plan_ventas` — Ventas presupuestadas (plan / AOP) del mismo período.
- **Obligatoria 3:** `costo_hora` (con `factor_prestacional`) **o** `costo_laboral` real total del período.
- **Obligatoria 4:** `costo_hora_plan` — Costo por hora-hombre cargado presupuestado en el plan.
- **Opcionales (si difieren del cronograma en Reloj CR):**
  - `plan_horas`: horas totales del presupuesto (si se omite, toma las horas `programadas` en Reloj CR).
  - `plan_horas_fijas`: horas fijas (ej. gerencia) que no escalan linealmente con la venta (si se omite, toma las horas programadas de responsables de turno en Reloj CR).

## 3. Flujo de ejecución

1. Descargue `horas_semanales` (`detalle_por_dia: true`) desde Reloj CR y guárdelo en `reloj.json`.
2. Solicite las variables faltantes y arme `externos.json`:
   ```json
   {
     "moneda": "COP",
     "tiendas": {
       "Buenavista": {
         "ventas_dia": { "2026-11-16": 7800000, "2026-11-17": 7250000 },
         "plan_ventas": 52000000
       }
     },
     "costo_hora": { "Gerente Junior": 14300, "default": 8340 },
     "factor_prestacional": 0.52,
     "costo_hora_plan": 13200
   }
   ```
3. Verifique faltantes:
   ```bash
   python3 scripts/bk_kpi.py faltantes puente --reloj reloj.json --externos externos.json
   ```
4. Ejecute el puente:
   ```bash
   python3 scripts/bk_kpi.py puente --reloj reloj.json --externos externos.json --json --csv puente_resumen.csv
   ```

## 4. Formato de salida ejecutiva

1. **Veredicto narrativo (`historia`):** indique en la primera línea cuál palanca dominó (≥ 1,5× las otras):
   - *Efecto ventas:* el `Labor %` subió por caída de ventas frente al plan (las horas fijas pesaron más), no necesariamente por mal manejo de turnos.
   - *Efecto horas:* se trabajaron más horas de las que justificaba la venta real (`horas_permitidas_a_ventas_reales`).
   - *Efecto tarifa:* subió el costo promedio por hora (más horas extra, recargos nocturnos/dominicales o mezcla de cargos más costosa).
2. **Tabla Puente (en dinero y puntos porcentuales `pp`):**
   - Plan → Real (Ventas, Horas, Costo/h, Costo total, Labor %).
   - Efecto Ventas (`efecto_ventas`, `pp_por_ventas`).
   - Efecto Horas (`efecto_horas`, `pp_por_horas`).
   - Efecto Tarifa (`efecto_tarifa`, `pp_por_tarifa`).
   - Verificación `cuadra: true`.
3. **Acción recomendada** según el efecto dominante (impulsar tráfico/ticket si fue ventas; ajustar turnos si fue horas; revisar extras/recargos si fue tarifa).

## Reglas estrictas
- Nunca entregue un puente que no reconcilie (`cuadra: false`). Si no cuadra, revise las fechas o los totales ingresados.
- Distinga siempre entre horas fijas y horas variables al explicar el efecto ventas.
