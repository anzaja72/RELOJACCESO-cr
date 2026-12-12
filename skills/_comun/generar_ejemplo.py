#!/usr/bin/env python3
"""Genera datos de ejemplo con la MISMA forma que devuelve el conector Reloj CR.

    python3 generar_ejemplo.py <carpeta>

Escribe reloj.json (horas_semanales con detalle_por_dia + horas_nomina) y externos.json
(ventas, transacciones y parámetros que pediría la skill). Datos ficticios.
"""
import json
import random
import sys
from datetime import date, timedelta

random.seed(7)
TIENDA = "Buenavista"
LUNES = date(2026, 11, 16)
# (nombre, tipo_jornada, turno, almuerzo)
PLANTILLA = [
    ("LAURA PEREZ", "Gerente Junior", ("07:00", "15:00")),
    ("JORGE DIAZ", "Coordinador de Turno", ("14:00", "22:00")),
    ("CAMILO RUIZ", "Empleado General Tiempo Completo", ("10:00", "18:00")),
    ("SOFIA MORA", "Empleado General Tiempo Completo", ("11:00", "19:00")),
    ("ANA GOMEZ", "AMIGO BK", ("16:00", "23:30")),
    ("LUIS TORRES", "AMIGO BK", ("12:00", "20:00")),
    ("MARTA ROJAS", "Medio Tiempo Jornada Variable", ("11:30", "15:30")),
    ("PEDRO SILVA", "Medio Tiempo Jornada Variable", ("18:00", "22:00")),
]
# ventas por hora (COP) de un día típico; viernes y sábado +35 %
CURVA = {7: 120_000, 8: 180_000, 9: 150_000, 10: 220_000, 11: 520_000, 12: 980_000, 13: 900_000, 14: 480_000, 15: 300_000, 16: 320_000, 17: 450_000, 18: 720_000, 19: 840_000, 20: 600_000, 21: 380_000, 22: 200_000, 23: 90_000}


def hm(m):
    m %= 1440
    return f"{m // 60:02d}:{m % 60:02d}"


def mins(s):
    h, m = s.split(":")
    return int(h) * 60 + int(m)


def fmt(m):
    return f"{'-' if m < 0 else ''}{abs(m) // 60}:{abs(m) % 60:02d}"


def generar():
    empleados = []
    for i, (nombre, tipo, (ini, fin)) in enumerate(PLANTILLA):
        dias, tot_prog, tot_neto = [], 0, 0
        descanso = i % 7  # cada uno descansa un día distinto
        for k in range(7):
            f = (LUNES + timedelta(days=k)).isoformat()
            if k == descanso:
                dias.append({"fecha": f, "programado": "descanso"})
                continue
            a, b = mins(ini), mins(fin)
            dur = (b - a) % 1440
            lunch = 30 if dur >= 360 else 0
            prog = dur - lunch
            tot_prog += prog
            ent = a + random.choice([-25, -12, -3, 0, 2, 8, 15])
            sal = b + random.choice([-5, 0, 4, 10, 22, 35])
            d = {"fecha": f, "programado": fmt(prog), "turno": f"{ini}-{fin}", "almuerzo_programado_min": lunch, "entrada": hm(ent), "salida": hm(sal)}
            tomado = 0
            if lunch:
                so = a + dur // 2
                tomado = random.choice([30, 30, 35, 45])
                d.update({"sale_almuerzo": hm(so), "regresa": hm(so + tomado), "almuerzo_tomado_min": tomado})
                if tomado > lunch:
                    d["almuerzo_excedido_min"] = tomado - lunch
            if ent > a:
                d["llegada_tarde_min"] = ent - a
            neto = (sal - ent) - tomado
            d["neto"] = fmt(neto)
            d["incidencias"] = []
            tot_neto += neto
            dias.append(d)
        empleados.append({
            "empleado_id": f"e{i + 1}", "empleado": nombre, "tienda": TIENDA, "tipo_jornada": tipo,
            "referencia_h": "42:00", "programadas_h": fmt(tot_prog), "trabajadas_netas_h": fmt(tot_neto),
            "diferencia_h": fmt(tot_neto - tot_prog), "dias": dias,
        })
    # un día trabajado sin turno aprobado (en su descanso)
    empleados[3]["dias"][3] = {"fecha": (LUNES + timedelta(days=3)).isoformat(), "programado": "descanso", "entrada": "12:00", "salida": "16:00", "neto": "4:00", "incidencias": []}
    semanal = {"semana": LUNES.isoformat(), "corte": "2026-11-23T05:00:00Z", "empleados": empleados}

    nomina = {"periodo": {"desde": LUNES.isoformat(), "hasta": (LUNES + timedelta(days=6)).isoformat()}, "categorias": {}, "empleados": []}
    for e in empleados:
        h = sum(mins(d["neto"]) for d in e["dias"] if "neto" in d) / 60
        noche = sum(max(0, (mins(d["salida"]) if mins(d["salida"]) > mins(d["entrada"]) else mins(d["salida"]) + 1440) - 19 * 60) for d in e["dias"] if "salida" in d) / 60
        dom = sum(mins(d["neto"]) for d in e["dias"] if d["fecha"] == (LUNES + timedelta(days=6)).isoformat() and "neto" in d) / 60
        extra = max(0.0, h - 42)
        ord_dia = max(0.0, h - noche - dom - extra)
        horas = {k: round(v, 2) for k, v in {"ord_dia": ord_dia, "ord_noche": noche, "ord_dom_dia": dom, "ext_dia": extra}.items() if v > 0}
        nomina["empleados"].append({"empleado_id": e["empleado_id"], "empleado": e["empleado"], "tienda": TIENDA, "tipo_jornada": e["tipo_jornada"], "horas_trabajadas": round(h, 2), "horas": horas})

    ventas_hora, ventas_dia, tx_dia = {}, {}, {}
    for k in range(7):
        f = (LUNES + timedelta(days=k)).isoformat()
        mult = 1.35 if k in (4, 5) else (1.15 if k == 6 else 1.0)
        vh = {str(h): round(v * mult * random.uniform(0.9, 1.1), -3) for h, v in CURVA.items()}
        ventas_hora[f] = vh
        ventas_dia[f] = sum(vh.values())
        tx_dia[f] = round(ventas_dia[f] / 27_500)

    externos = {
        "moneda": "COP",
        "tiendas": {
            TIENDA: {
                "ventas_dia": ventas_dia,
                "ventas_hora": ventas_hora,
                "transacciones_dia": tx_dia,
                "plan_ventas": 52_000_000,
            }
        },
        "costo_hora": {"Gerente Junior": 14_300, "Coordinador de Turno": 10_500, "default": 8_340},
        "factor_prestacional": 0.52,
        "meta_splh": 110_000,
        "meta_tplh": 4.0,
        "meta_labor_pct": 0.14,
        "costo_hora_plan": 13_200,
        "guia_despliegue": [
            {"ventas_hasta": 200_000, "personas": 2}, {"ventas_hasta": 400_000, "personas": 3},
            {"ventas_hasta": 600_000, "personas": 4}, {"ventas_hasta": 850_000, "personas": 5},
            {"ventas_hasta": 1_100_000, "personas": 6}, {"ventas_hasta": 99_000_000, "personas": 7},
        ],
        "minimo_personas": 2,
        "tolerancia_min": 5,
        "food_cost_pct": 0.31,
        "otros_variables_pct": 0.115,
        "domicilios": {"ventas": 9_500_000, "comision_pct": 0.25},
        "meta_costo_primo_pct": 0.48,
    }
    return {"horas_semanales": [semanal], "horas_nomina": nomina}, externos


if __name__ == "__main__":
    out = sys.argv[1] if len(sys.argv) > 1 else "."
    reloj, externos = generar()
    with open(f"{out}/reloj.json", "w", encoding="utf-8") as f:
        json.dump(reloj, f, ensure_ascii=False, indent=1)
    with open(f"{out}/externos.json", "w", encoding="utf-8") as f:
        json.dump(externos, f, ensure_ascii=False, indent=1)
    print(f"Escribí {out}/reloj.json y {out}/externos.json")
