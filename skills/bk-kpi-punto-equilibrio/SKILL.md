---
name: bk-kpi-punto-equilibrio
description: Calcula el punto de equilibrio de la hora-hombre adicional (CVP) en tiendas Burger King: cuántas ventas incrementales necesita una hora extra o un turno adicional para pagarse sola, y qué franjas horarias de Reloj CR no alcanzan a cubrir su propio costo laboral. Úsela cuando pregunten si vale la pena abrir una hora más, agregar una persona en un turno, punto de equilibrio laboral o rentabilidad por franja.
---

# KPI: Equilibrio de la hora adicional · CVP (Burger King + Reloj CR)

Valida con análisis Costo-Volumen-Utilidad (CVP) cuánto debe vender una tienda para que una hora-hombre adicional se pague sola, y audita en qué franjas horarias de Reloj CR la productividad no cubrió el costo de la hora:

$$\text{Margen de contribución \%} = 1 - \text{Costos variables \%}$$
$$\text{Venta equilibrio por hora-hombre} = \frac{\text{Costo hora-hombre cargado}}{\text{Margen de contribución \%}}$$

> Basada en *cvp-breakeven*, conectada al perfil horario real de Reloj CR.

## 1. Datos que descarga automáticamente de Reloj CR (MCP)

Use el conector **Reloj CR**:
- `horas_semanales` con `detalle_por_dia: true` (para obtener el mix real de cargos en la tienda y reconstruir las horas-hombre por franja horaria).

## 2. Variables faltantes que debe solicitar al usuario

Reloj CR no tiene costos ni márgenes de venta. Solicite al usuario:

- **Obligatoria 1:** `costo_hora` — Costo de la hora ordinaria por tipo de jornada o `default` (y `factor_prestacional` si aplica).
- **Obligatoria 2:** `margen_variable_pct` (proporción total de costos variables distintos a la nómina sobre ventas, ej. `0.425` = 42,5 %) **o** `food_cost_pct` + `otros_variables_pct` (regalías BK, fondo de publicidad, empaques, comisiones de domicilios).
- **Opcionales (amplían el análisis):**
  - `ventas_hora`: reporte horario del POS para identificar exactamente qué franjas horarias no cubrieron el costo de la hora-hombre (`franjas_que_no_cubren`).
  - `meta_labor_pct`: para calcular el `splh_para_meta_labor` (cuánto debe vender cada hora-hombre para cumplir el presupuesto de Labor %).
  - `costos_fijos_mes`: arriendo, servicios, administración, etc., para calcular el `punto_equilibrio_mes` total de la tienda.

## 3. Flujo de ejecución

1. Descargue `horas_semanales` (`detalle_por_dia: true`) desde Reloj CR y guárdelo en `reloj.json`.
2. Solicite las variables faltantes y arme `externos.json`:
   ```json
   {
     "moneda": "COP",
     "costo_hora": { "Gerente Junior": 14300, "default": 8340 },
     "factor_prestacional": 0.52,
     "food_cost_pct": 0.31,
     "otros_variables_pct": 0.115,
     "meta_labor_pct": 0.14
   }
   ```
3. Verifique faltantes:
   ```bash
   python3 scripts/bk_kpi.py faltantes equilibrio --reloj reloj.json --externos externos.json
   ```
4. Ejecute el cálculo:
   ```bash
   python3 scripts/bk_kpi.py equilibrio --reloj reloj.json --externos externos.json --json --csv equilibrio_franjas.csv
   ```

## 4. Formato de salida ejecutiva

1. **Umbral de decisión (1 hora más):**
   - Costo real cargado de 1 hora-hombre promedio (`costo_hora_cargado`).
   - Margen de contribución % (`margen_contribucion_pct`).
   - **Ventas mínimas para que 1 hora se pague sola** (`ventas_equilibrio_por_hh`).
   - **Ventas mínimas para respetar la meta de Labor %** (`splh_para_meta_labor`), si se informó `meta_labor_pct`.
2. **Auditoría de franjas (si se entregó `ventas_hora`):**
   - `% de franjas que cubren su costo` (`pct_franjas_que_cubren`).
   - Franjas donde la contribución por hora-hombre quedó por debajo del costo de la hora (especialmente aperturas tempranas o cierres tardíos).
3. **Punto de equilibrio mensual** (si se informó `costos_fijos_mes`).
4. **Decisión práctica:** responder directamente si extender horario o agregar una persona en una franja es rentable con la venta incremental esperada.

## Reglas estrictas
- Nunca use `food_cost_pct` solo si existen regalías, empaques o comisiones de apps: pida `otros_variables_pct` o advierta que el margen de contribución está bruto antes de regalías/empaques.
- Recuerde que pagar la hora (punto de equilibrio = 0 utilidad) es distinto a cumplir el `Labor %` objetivo.
